"""Bounded, encrypted upload parts and atomic final publication."""
import errno
import logging
import mimetypes
import os
import secrets
import tempfile
from dataclasses import dataclass, field
from functools import wraps
from pathlib import Path
from threading import RLock
from time import monotonic
from typing import BinaryIO

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

import crypto
from auth import get_current_dek, get_current_user
from db import get_db
from models import Files, SharedLinks, Users
from storage import ROOT, check_limit, home, move, owned_path, transaction, unique, within

router = APIRouter()
PART = 4 * 1024 * 1024


def storage_errors(handler):
    """Return actionable upload errors without disclosing server paths."""
    @wraps(handler)
    def wrapped(*args, **kwargs):
        try:
            return handler(*args, **kwargs)
        except OSError as exc:
            logging.exception("Upload storage error in %s", handler.__name__)
            if exc.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)):
                raise HTTPException(507, "Server storage is full. Free disk space and retry.") from exc
            if exc.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
                raise HTTPException(503, "Upload directory is not writable. Check server permissions.") from exc
            if exc.errno in (errno.ENOENT, errno.ENOTDIR):
                raise HTTPException(503, "Upload folder unavailable. Check the storage mount.") from exc
            raise HTTPException(503, "Storage error. Check the Vault server logs.") from exc
    return wrapped


def validate_name(name):
    if (not name.strip() or name in {".", ".."} or len(name.encode()) > 240
            or any(ord(c) < 32 or c in "/\\:" for c in name)):
        raise HTTPException(400, "Enter a valid file or folder name.")
    return name


def folder_path(db, user, parent_id, *, create_home=True):
    if parent_id is None:
        directory = home(user)
        if not directory.is_dir():
            # An empty bind mount can hide an existing account's original files.
            if directory.exists() or db.query(Files.id).filter_by(file_owner=user.id).first():
                raise HTTPException(503, "Account files unavailable. Check the upload mount and restore the original files.")
            if create_home:
                directory.mkdir(mode=0o700, exist_ok=True)
        return directory
    folder = db.query(Files).filter_by(id=parent_id, file_owner=user.id, is_deleted=False, is_folder=True).first()
    if not folder:
        raise HTTPException(404, "Folder not found.")
    directory = owned_path(user, folder)
    if not directory.is_dir():
        raise HTTPException(503, "Upload folder unavailable. Check the storage mount.")
    return directory


def existing_file(db, user, path):
    item = db.query(Files).filter_by(file_owner=user.id, file_path=str(path), is_deleted=False,
                                     is_folder=False).first()
    if item and not path.is_file():
        raise HTTPException(503, "Original file unavailable. Check the upload mount before retrying.")
    return item


@router.get("/upload-check")
@storage_errors
def upload_check(filename: str, parent_id: int | None = None, db: Session = Depends(get_db),
                 user: Users = Depends(get_current_user)):
    parts = [validate_name(part) for part in filename.split("/")]
    base = folder_path(db, user, parent_id, create_home=False)
    for name in parts:
        base = within(base / name, base)
    item = existing_file(db, user, base)
    return {"id": item.id if item else None}


def publish(db, user, dek, stream, size, filename, mime, parent_id, conflict, expected):
    parts = [validate_name(part) for part in filename.split("/")]
    if len(parts) > 64:
        raise HTTPException(400, "Folder hierarchy is too deep.")
    name = parts.pop()
    check_limit(db, user, size if conflict != "replace" else 0)
    if user.upload_limit is not None and size > user.upload_limit:
        raise HTTPException(413, "File exceeds your upload limit.")
    iv = crypto.new_file_iv()
    backup = None
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as tmp:
        temp = Path(tmp.name)
    try:
        with temp.open("wb") as out:
            if crypto.encrypt_stream(stream, out, dek, iv) != size:
                raise HTTPException(400, "Incomplete transfer.")
        with transaction(db) as undo:
            base = folder_path(db, user, parent_id)
            for folder in parts:
                child = db.query(Files).filter_by(file_owner=user.id, parent_id=parent_id,
                                                   file_name=folder, is_deleted=False, is_folder=True).first()
                if not child:
                    path = within(base / folder, base)
                    if path.exists():
                        raise HTTPException(409, "A file is blocking this folder.")
                    path.mkdir()
                    undo.append((path.rmdir, ()))
                    child = Files(file_name=folder, file_path=str(path), file_size=0, file_owner=user.id,
                                  is_folder=True, file_type="folder", parent_id=parent_id)
                    db.add(child)
                    db.flush()
                parent_id = child.id
                base = owned_path(user, child)
            target = within(base / name, base)
            item = existing_file(db, user, target)
            if expected is not None and (not item or item.id != expected):
                raise HTTPException(409, "The original file changed. Retry to check the name again.")
            if target.exists():
                if conflict == "ask":
                    raise HTTPException(409, "Name already exists.")
                if conflict == "replace":
                    if not item:
                        raise HTTPException(409, "Cannot replace this item.")
                    backup = ROOT / secrets.token_hex(24)
                    move(target, backup, undo)
                    db.query(SharedLinks).filter_by(owner_id=user.id, file_id=item.id).delete()
                else:
                    target = unique(target)
                    # A missing numbered file may still have a database record.
                    existing_file(db, user, target)
                    item = None
            check_limit(db, user, size - (item.file_size if item else 0))
            move(temp, target, undo)
            if not item:
                item = Files(file_name=target.name, file_path=str(target), file_owner=user.id,
                             is_folder=False, parent_id=parent_id)
                db.add(item)
            item.file_size = size
            item.file_type = mime or mimetypes.guess_type(name)[0] or "application/octet-stream"
            item.enc_iv = "v2:" + crypto.b64e(iv)
        if backup:
            backup.unlink(missing_ok=True)
        return {"id": item.id, "filename": target.name, "size": size}
    finally:
        temp.unlink(missing_ok=True)


@router.post("/upload", status_code=201)
@storage_errors
def upload_file(file: UploadFile = File(...), parent_id: int | None = None,
                db: Session = Depends(get_db), current_user: Users = Depends(get_current_user),
                dek: bytes = Depends(get_current_dek), conflict: str = "rename", relative: str = "",
                expected: int | None = None):
    name = relative or validate_name(file.filename or "untitled")
    size = file.file.seek(0, os.SEEK_END)
    file.file.seek(0)
    return publish(db, current_user, dek, file.file, size, name, file.content_type, parent_id, conflict, expected)


@dataclass
class Transfer:
    owner: int
    size: int
    offset: int = 0
    touched: float = field(default_factory=monotonic)
    stream: BinaryIO = field(default_factory=lambda: tempfile.TemporaryFile(dir=ROOT))

    def close(self):
        self.stream.close()


pending = {}
lock = RLock()


def expire_transfers():
    with lock:
        for key, transfer in list(pending.items()):
            if monotonic() - transfer.touched > 3600:
                pending.pop(key).close()


def lookup(key, user):
    transfer = pending.get(key)
    if not transfer or transfer.owner != user.id:
        raise HTTPException(404, "Upload expired. Try again.")
    return transfer


@router.post("/transfers")
@storage_errors
def begin(size: int, db: Session = Depends(get_db), user: Users = Depends(get_current_user),
          replacing: int | None = None, discard: bool = False):
    if size <= 0:
        raise HTTPException(400, "Invalid size.")
    with lock:
        expire_transfers()
        # Bound disk usage and avoid interrupting another active tab.
        for old, transfer in list(pending.items()):
            if transfer.owner == user.id:
                if not discard:
                    raise HTTPException(409, "An upload is still open. Resume it or cancel it first.")
                pending.pop(old).close()
        credit = 0
        if replacing is not None:
            old = db.query(Files).filter_by(file_owner=user.id, id=replacing, is_deleted=False, is_folder=False).first()
            credit = old.file_size if old else 0
        if user.upload_limit is not None and size > user.upload_limit:
            raise HTTPException(413, "File exceeds your upload limit.")
        check_limit(db, user, size - credit)
        key = secrets.token_hex(24)
        pending[key] = Transfer(user.id, size)
        return {"key": key, "part": PART}


@router.put("/transfers/{key}")
@storage_errors
def append_part(key: str, offset: int, file: UploadFile, user: Users = Depends(get_current_user),
                dek: bytes = Depends(get_current_dek)):
    data = file.file.read(PART + 1)
    with lock:
        transfer = lookup(key, user)
        if offset != transfer.offset or len(data) != min(PART, transfer.size - offset) or not data:
            raise HTTPException(409, "Invalid part offset or length.")
        nonce = os.urandom(12)
        transfer.stream.write(nonce + AESGCM(dek[32:]).encrypt(nonce, data, key.encode()))
        transfer.offset += len(data)
        transfer.touched = monotonic()
        return {"offset": transfer.offset}


@router.delete("/transfers/{key}", status_code=204)
def cancel(key: str, user: Users = Depends(get_current_user)):
    with lock:
        lookup(key, user)
        pending.pop(key).close()


@router.post("/transfers/{key}/finish")
@storage_errors
def finish(key: str, filename: str, mime: str = "", conflict: str = "rename", parent_id: int | None = None,
           expected: int | None = None,
           db: Session = Depends(get_db), user: Users = Depends(get_current_user),
           dek: bytes = Depends(get_current_dek)):
    with lock:
        transfer = lookup(key, user)
        if transfer.offset != transfer.size:
            raise HTTPException(409, "Upload incomplete.")
        pending.pop(key)

    transfer.stream.seek(0)

    class Reader:
        buffer = b""

        def read(self, count):
            if not self.buffer:
                record = transfer.stream.read(PART + 28)
                if record:
                    self.buffer = AESGCM(dek[32:]).decrypt(record[:12], record[12:], key.encode())
            data, self.buffer = self.buffer[:count], self.buffer[count:]
            return data

    try:
        return publish(db, user, dek, Reader(), transfer.size, filename, mime, parent_id, conflict, expected)
    finally:
        transfer.close()
