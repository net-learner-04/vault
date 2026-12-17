import os
import re
import shutil
import uuid
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta
from functools import wraps
from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request, Form
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from starlette import status

import crypto
from auth import get_current_user, get_current_dek
import trash
import uploads
from storage import within, check_limit, home, owned_path, remove_new, transaction, usage, writes, unique
from uploads import validate_name as _validate_item_name
from config import UPLOAD_DIR, SECRET_KEY
from db import get_db
from models import Users, Files, SharedLinks
from schemas import (
    FolderCreate, FileRename, FileMoveBody, FileCopyBody, ShareCreate,
    BatchDownloadBody, BatchMoveBody, FileOut, SharedLinkOut,
)

os.makedirs(UPLOAD_DIR, exist_ok=True)

PREVIEWABLE = {
    "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4", "audio/webm", "audio/flac",
    "application/pdf", "text/plain",
    "video/mp4", "video/webm", "video/ogg", "video/quicktime"
}

router = APIRouter(prefix="/api/file")


router.include_router(trash.router)
router.include_router(uploads.router)


def _get_owned_file(db: Session, file_id: int, user: Users):
    query = db.query(Files).filter(
        Files.id == file_id,
        Files.file_owner == user.id,
    )
    query = query.filter(Files.is_deleted == False)
    f = query.first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    owned_path(user, f)
    return f


def _get_owned_folder(db: Session, folder_id: int, user: Users):
    folder = db.query(Files).filter(
        Files.id == folder_id,
        Files.file_owner == user.id,
        Files.is_folder == True,
        Files.is_deleted == False
    ).first()
    if not folder:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")
    owned_path(user, folder)
    return folder


def _unique_path(path):
    return str(unique(path))


def serialized(fn):
    @wraps(fn)
    def invoke(*args, **kwargs):
        with writes:
            return fn(*args, **kwargs)
    return invoke


def _ancestor_ids(db: Session, item: Files) -> set[int]:
    ancestors = set()
    parent_id = item.parent_id
    while parent_id is not None:
        if parent_id == item.id or parent_id in ancestors:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Invalid folder structure.")
        parent = db.get(Files, parent_id)
        if not parent or parent.file_owner != item.file_owner or not parent.is_folder:
            break
        ancestors.add(parent_id)
        parent_id = parent.parent_id
    return ancestors


def _destination(db: Session, items: list[Files], parent_id: Optional[int], user: Users) -> str:
    if parent_id is None:
        return str(home(user))
    parent = _get_owned_folder(db, parent_id, user)
    destination_tree = _ancestor_ids(db, parent) | {parent.id}
    if any(item.id in destination_tree for item in items):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="A folder cannot be placed inside itself.")
    return parent.file_path


def _relocated_children(children, folder: Files, source: str, destination: str):
    pending = [(folder.id, "")]
    visited = {folder.id}
    while pending:
        parent_id, prefix = pending.pop()
        for child in children[parent_id]:
            if child.id in visited:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Invalid folder structure.")
            visited.add(child.id)
            relative_path = os.path.join(prefix, child.file_name)
            expected_source = os.path.join(source, relative_path)
            # Individually trashed files live outside their original folder.
            if child.is_deleted and not _same_path(child.file_path, expected_source):
                continue
            if not os.path.lexists(expected_source):
                continue
            yield child, os.path.join(destination, relative_path)
            if child.is_folder:
                pending.append((child.id, relative_path))


def _same_path(first: str, second: str) -> bool:
    return os.path.normcase(os.path.abspath(first)) == os.path.normcase(os.path.abspath(second))


def _relocate_files(
    db: Session, items: list[Files], directory: str, parent_id: Optional[int], new_name: Optional[str] = None
):
    children = defaultdict(list)
    if any(item.is_folder for item in items):
        for child in db.query(Files).filter(
            Files.file_owner == items[0].file_owner, Files.parent_id.is_not(None)
        ):
            children[child.parent_id].append(child)
    moved = []
    try:
        for item in items:
            source = os.path.abspath(item.file_path)
            requested = os.path.abspath(os.path.join(directory, new_name or item.file_name))
            destination = requested if _same_path(source, requested) else _unique_path(requested)
            descendants = list(_relocated_children(children, item, source, destination)) if item.is_folder else []
            if not os.path.lexists(source):
                raise FileNotFoundError(source)
            if source != destination:
                os.rename(source, destination)
                moved.append((source, destination))
            item.file_path = destination
            item.file_name = os.path.basename(destination)
            item.parent_id = parent_id
            for child, new_path in descendants:
                child.file_path = new_path
        db.commit()
    except Exception as error:
        db.rollback()
        for source, destination in reversed(moved):
            os.rename(destination, source)
        if isinstance(error, OSError):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Could not move or rename the item.") from error
        raise


def _content_disposition(filename: str, attachment: bool = False) -> str:
    disposition = "attachment" if attachment else "inline"
    return f"{disposition}; filename*=UTF-8''{quote(filename)}"


def _iter_range(file_path: str, dek: bytes, iv_b64: str, start: int, length: int):
    produced = 0
    for chunk in crypto.iter_decrypted(file_path, dek, iv_b64, offset=start):
        if produced >= length:
            break
        take = min(len(chunk), length - produced)
        if take:
            yield chunk[:take]
            produced += take


def _serve_file(file, dek: bytes, media_type: str, filename=None, as_attachment=False, range_header=None):
    total = file.file_size or 0
    start, end = 0, max(total - 1, 0)
    code = 200
    headers = {"Accept-Ranges": "bytes"}

    if range_header:
        match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", range_header.strip())
        if not match or not any(match.groups()) or total == 0:
            raise HTTPException(416, "Invalid range.", headers={"Content-Range": f"bytes */{total}"})
        first, last = match.groups()
        if first:
            start = int(first)
            end = min(int(last), end) if last else end
        else:
            start = max(0, total - int(last))
        if start > end:
            raise HTTPException(416, "Invalid range.", headers={"Content-Range": f"bytes */{total}"})
        code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{total}"

    length = (end - start + 1) if total > 0 else 0
    headers["Content-Length"] = str(length)
    if filename:
        headers["Content-Disposition"] = _content_disposition(filename, as_attachment)

    gen = _iter_range(file.file_path, dek, file.enc_iv, start, length)
    return StreamingResponse(gen, status_code=code, media_type=media_type, headers=headers)


# ---- Routes ----------------------------------------------------------------

@router.get("/stats")
def get_stats(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    count, size = usage(db, current_user.id)
    return {"total_files": count, "total_size": size, "storage_limit": current_user.storage_limit,
            "trash_days": trash.retention(db), "trash_count": db.query(Files).filter_by(
                file_owner=current_user.id, is_deleted=True).count()}


@router.patch("/rename/{file_id}")
@serialized
def rename_file(
    file_id: int,
    body: FileRename,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    file = _get_owned_file(db, file_id, current_user)
    name = _validate_item_name(body.new_name.strip())
    _relocate_files(db, [file], os.path.dirname(file.file_path), file.parent_id, new_name=name)
    return {"message": "Renamed successfully."}


@router.post("/folder", status_code=status.HTTP_201_CREATED)
def create_folder(
    body: FolderCreate,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    name = _validate_item_name(body.folder_name.strip())
    with transaction(db) as undo:
        base = uploads.folder_path(db, current_user, body.parent_id)
        path = unique(base / name)
        path.mkdir()
        undo.append((path.rmdir, ()))
        folder = Files(file_name=path.name, file_path=str(path), file_size=0, file_owner=current_user.id,
                       file_type="folder", is_folder=True, parent_id=body.parent_id)
        db.add(folder)
    return {"folder_id": folder.id, "folder_name": path.name}


@router.get("/list", response_model=list[FileOut])
def get_file_list(
    parent_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    query = db.query(Files).filter(
        Files.file_owner == current_user.id,
        Files.parent_id == parent_id,
        Files.is_deleted == False
    )
    return query.all()


@router.get("/search", response_model=list[FileOut])
def search_files(
    q: str,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    query = db.query(Files).filter(
        Files.file_owner == current_user.id,
        Files.is_deleted == False,
        Files.file_name.ilike(f"%{q}%")
    )
    return query.all()


@router.get("/folders", response_model=list[FileOut])
def list_folders(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    """All folders owned by the user, used to build move/copy target pickers."""
    query = db.query(Files).filter(
        Files.file_owner == current_user.id,
        Files.is_folder == True,
        Files.is_deleted == False
    )
    return query.all()


@router.get("/download/{file_id}")
def download_file(
    file_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: Users = Depends(get_current_user),
    dek: bytes = Depends(get_current_dek)
):
    file = _get_owned_file(db, file_id, user)
    if file.is_folder:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot download a folder.")
    return _serve_file(
        file, dek, file.file_type or "application/octet-stream",
        filename=file.file_name, as_attachment=True,
        range_header=request.headers.get("Range")
    )


@router.get("/preview/{file_id}")
def preview_file(
    file_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: Users = Depends(get_current_user),
    dek: bytes = Depends(get_current_dek)
):
    file = _get_owned_file(db, file_id, user)
    if file.is_folder:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot preview a folder.")
    if file.file_type not in PREVIEWABLE:
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="This file type cannot be previewed.")
    return _serve_file(
        file, dek, file.file_type or "application/octet-stream",
        filename=file.file_name, range_header=request.headers.get("Range")
    )


@router.patch("/move")
@serialized
def move_file(
    body: FileMoveBody,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    file = _get_owned_file(db, body.file_id, current_user)
    destination = _destination(db, [file], body.new_parent_id, current_user)
    _relocate_files(db, [file], destination, body.new_parent_id)
    return {"message": "Moved successfully."}


@router.patch("/batch-move")
@serialized
def batch_move(
    body: BatchMoveBody,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user)
):
    items = [_get_owned_file(db, file_id, current_user) for file_id in dict.fromkeys(body.file_ids)]
    if items:
        destination = _destination(db, items, body.new_parent_id, current_user)
        selected_ids = {item.id for item in items}
        roots = [item for item in items if not (_ancestor_ids(db, item) & selected_ids)]
        _relocate_files(db, roots, destination, body.new_parent_id)
    return {"message": "Moved successfully."}


def _copy_tree(db: Session, file: Files, target_dir: str, new_parent_id: Optional[int], user: Users, children):
    """Copy a file (or folder tree) to a new parent and return the new row."""
    owned_path(user, file)
    new_path = _unique_path(os.path.join(target_dir, _validate_item_name(file.file_name)))

    if file.is_folder:
        os.makedirs(new_path, exist_ok=True)
        new_row = Files(
            file_name=os.path.basename(new_path), file_path=new_path, file_size=0,
            file_owner=user.id, file_type="folder", is_folder=True,
            parent_id=new_parent_id, create_date=datetime.now()
        )
        db.add(new_row)
        db.flush()
        for child in children[file.id]:
            _copy_tree(db, child, new_path, new_row.id, user, children)
        return new_row

    shutil.copy2(file.file_path, new_path)
    new_row = Files(
        file_name=os.path.basename(new_path), file_path=new_path, file_size=file.file_size,
        file_owner=user.id, file_type=file.file_type, is_folder=False,
        parent_id=new_parent_id, create_date=datetime.now(), enc_iv=file.enc_iv
    )
    db.add(new_row)
    db.flush()
    return new_row


def copy_items(db, user, ids, parent_id):
    with transaction(db) as undo:
        items = [_get_owned_file(db, key, user) for key in ids]
        if not items:
            raise HTTPException(400, "Select at least one item.")
        destination = _destination(db, items, parent_id, user)
        roots = [row for row in items if not (_ancestor_ids(db, row) & ids)]
        children = trash.groups(db, user.id, False)[1] if any(row.is_folder for row in roots) else defaultdict(list)
        check_limit(db, user, sum(row.file_size for root in roots for row in trash.subtree(root, children)))
        results = []
        for item in roots:
            target = unique(Path(destination) / _validate_item_name(item.file_name))
            undo.append((remove_new, (target,)))
            results.append(_copy_tree(db, item, destination, parent_id, user, children))
    return {"message": "Copied successfully.", "file_id": results[0].id}


@router.post("/copy", status_code=201)
def copy_file(body: FileCopyBody, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    return copy_items(db, current_user, {body.file_id}, body.new_parent_id)


@router.post("/batch-copy", status_code=201)
def batch_copy(body: BatchMoveBody, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    return copy_items(db, current_user, set(body.file_ids), body.new_parent_id)


@router.post("/share")
@serialized
def create_share_link(
    body: ShareCreate,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user),
    dek: bytes = Depends(get_current_dek)
):
    file = _get_owned_file(db, body.file_id, current_user)
    if file.is_folder:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot share a folder.")

    token = str(uuid.uuid4()).replace("-", "")
    key = crypto.key_from_token(SECRET_KEY + ":" + token)
    material = crypto.wrap_with_key(dek, key)

    link = SharedLinks(
        token=token,
        file_id=file.id,
        owner_id=current_user.id,
        expire_at=datetime.now() + timedelta(hours=body.expire_hours),
        dek_wrapped="v2:" + material["dek_wrapped"],
        dek_nonce=material["dek_nonce"],
        dek_tag=material["dek_tag"],
    )
    db.add(link)
    db.commit()
    return {"token": token, "expire_at": link.expire_at.isoformat(), "url": f"/api/file/shared/{token}"}


@router.get("/shared/{token}")
def download_shared_file(token: str, request: Request, db: Session = Depends(get_db)):
    link = db.query(SharedLinks).filter(SharedLinks.token == token).first()
    if not link:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not found.")
    if datetime.now() > link.expire_at:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="This link has expired.")

    file = db.query(Files).filter(
        Files.id == link.file_id,
        Files.file_owner == link.owner_id,
        Files.is_deleted == False
    ).first()
    if not file:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")

    owner = db.get(Users, link.owner_id)
    if not owner or owner.is_dormant or (owner.locked_until and owner.locked_until > datetime.now()):
        raise HTTPException(404, "Link unavailable.")
    owned_path(owner, file)
    secret = SECRET_KEY + ":" + token if link.dek_wrapped.startswith("v2:") else token
    dek = crypto.unwrap_with_key(
        link.dek_wrapped.removeprefix("v2:"), link.dek_nonce, link.dek_tag, crypto.key_from_token(secret)
    )
    return _serve_file(
        file, dek, file.file_type or "application/octet-stream",
        filename=file.file_name, as_attachment=True,
        range_header=request.headers.get("Range")
    )


@router.get("/shares", response_model=list[SharedLinkOut])
def list_shared_links(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    return db.query(SharedLinks).filter(SharedLinks.owner_id == current_user.id).all()


@router.delete("/share/{token}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_shared_link(token: str, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    link = db.query(SharedLinks).filter(
        SharedLinks.token == token,
        SharedLinks.owner_id == current_user.id
    ).first()
    if not link:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link not found.")
    db.delete(link)
    db.commit()


@router.patch("/star/{file_id}")
def toggle_star(file_id: int, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    file = _get_owned_file(db, file_id, current_user)
    file.is_starred = not file.is_starred
    db.commit()
    return {"is_starred": file.is_starred}


@router.get("/starred", response_model=list[FileOut])
def get_starred(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    query = db.query(Files).filter(
        Files.file_owner == current_user.id,
        Files.is_starred == True,
        Files.is_deleted == False
    )
    return query.all()


@router.get("/storage-breakdown", response_model=list[FileOut])
def get_storage_breakdown(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    return db.query(Files).filter(
        Files.file_owner == current_user.id,
        Files.is_deleted == False,
        Files.is_folder == False
    ).order_by(Files.file_size.desc()).limit(100).all()


def _zip_entries(db: Session, files, prefix: str = "", ancestors=frozenset()):
    used_names = set()
    for file in files:
        name = re.sub(r"[/\\:]", "_", file.file_name).rstrip(" .") or "untitled"
        stem, ext = (name, "") if file.is_folder else os.path.splitext(name)
        suffix = 2
        while name.casefold() in used_names:
            name = f"{stem} ({suffix}){ext}"
            suffix += 1
        used_names.add(name.casefold())

        entry = f"{prefix}{name}"
        if not file.is_folder:
            yield entry, file.file_path, file.enc_iv, file.file_size
            continue
        if file.id in ancestors:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Invalid folder structure.")
        folder_prefix = entry + "/"
        yield folder_prefix, None, None, 0
        children = db.query(Files).filter(
            Files.parent_id == file.id,
            Files.file_owner == file.file_owner,
            Files.is_deleted == False,
        ).order_by(Files.id).all()
        yield from _zip_entries(db, children, folder_prefix, ancestors | {file.id})


class _ZipStreamBuffer:
    """A non-seekable ZIP output that releases chunks as they are sent."""

    def __init__(self):
        self.data = bytearray()

    def write(self, data):
        self.data.extend(data)
        return len(data)

    def flush(self):
        pass

    def take(self):
        data = bytes(self.data)
        self.data.clear()
        return data


def _stream_zip(entries, dek: bytes):
    buffer = _ZipStreamBuffer()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, path, iv, size in entries:
            if path is None:
                archive.writestr(name, b"")
            else:
                with archive.open(name, "w", force_zip64=size * 1.05 > zipfile.ZIP64_LIMIT) as entry:
                    for chunk in crypto.iter_decrypted(path, dek, iv):
                        entry.write(chunk)
                        data = buffer.take()
                        if data:
                            yield data
            yield buffer.take()
    yield buffer.take()


def _zip_response(db: Session, files, dek: bytes, name: str):
    owner = db.get(Users, files[0].file_owner)
    entries = list(_zip_entries(db, files))
    for _, path, _, _ in entries:
        if path:
            within(path, home(owner))
    headers = {
        "Content-Disposition": _content_disposition(name, attachment=True),
        "Cache-Control": "no-store",
    }
    return StreamingResponse(_stream_zip(entries, dek), media_type="application/zip", headers=headers)


@router.post("/batch-download")
def download_selected(
    body: BatchDownloadBody,
    db: Session = Depends(get_db),
    current_user: Users = Depends(get_current_user),
    dek: bytes = Depends(get_current_dek),
):
    files = [_get_owned_file(db, file_id, current_user) for file_id in dict.fromkeys(body.file_ids)]
    ids = {f.id for f in files}
    roots = [f for f in files if not (_ancestor_ids(db, f) & ids)]
    return _zip_response(db, roots, dek, "Vault selection.zip")


@router.post("/selection.zip")
def selection_zip(file_ids: list[int] = Form(...), db: Session = Depends(get_db),
                  user: Users = Depends(get_current_user), dek: bytes = Depends(get_current_dek)):
    return download_selected(BatchDownloadBody(file_ids=file_ids), db, user, dek)


@router.get("/download-folder/{file_id}")
def download_folder(
    file_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: Users = Depends(get_current_user),
    dek: bytes = Depends(get_current_dek)
):
    folder = _get_owned_file(db, file_id, user)
    if not folder.is_folder:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Not a folder.")

    return _zip_response(db, [folder], dek, f"{folder.file_name}.zip")

