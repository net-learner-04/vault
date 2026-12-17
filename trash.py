"""Recycle complete subtrees, keeping independently deleted items separate."""
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from auth import get_current_user
from db import get_db
from models import Files, Preferences, SharedLinks, Users
from schemas import BatchDeleteBody, FileOut
from storage import (check_limit, home, move, owned_path, remove_new, transaction,
                     trash_dir, unique, within)

router = APIRouter()


def retention(db):
    prefs = db.get(Preferences, 1)
    return prefs.trash_days if prefs else 30


def groups(db, owner, deleted):
    rows = db.query(Files).filter_by(file_owner=owner, is_deleted=deleted).all()
    items = {row.id: row for row in rows}
    children = defaultdict(list)
    for row in rows:
        parent = items.get(row.parent_id)
        if parent and parent.is_folder and Path(row.file_path).parent == Path(parent.file_path):
            children[parent.id].append(row)
        else:
            children[None].append(row)
    return items, children


def subtree(root, children):
    rows = []
    seen = set()
    pending = [root]
    while pending:
        row = pending.pop()
        if row.id in seen:
            raise HTTPException(409, "Invalid folder structure.")
        rows.append(row)
        seen.add(row.id)
        pending.extend(children[row.id])
    return rows


def relocate(user, rows, target, undo, deleted):
    source = owned_path(user, rows[0])
    timestamp = datetime.now() if deleted else None
    for item in rows:
        old = owned_path(user, item)
        if not old.exists() or old.is_dir() != item.is_folder:
            raise HTTPException(409, "A file is missing. Check storage before continuing.")
        item.file_path = str(target / old.relative_to(source))
        item.is_deleted = deleted
        item.deleted_at = timestamp
    move(source, target, undo)


def recycle(db, user, ids):
    with transaction(db) as undo:
        items, children = groups(db, user.id, False)
        if not ids or not ids <= items.keys():
            raise HTTPException(404, "Selection changed. Refresh and try again.")
        nested = {row.id for key in ids for row in subtree(items[key], children)[1:]}
        for key in ids - nested:
            rows = subtree(items[key], children)
            target = trash_dir(user) / uuid4().hex
            relocate(user, rows, target, undo, True)
            db.query(SharedLinks).filter(SharedLinks.owner_id == user.id,
                                        SharedLinks.file_id.in_([row.id for row in rows])).delete(
                                            synchronize_session=False)


@router.delete("/delete/{file_id}", status_code=204)
def delete_file(file_id: int, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    recycle(db, current_user, {file_id})


@router.delete("/batch-delete", status_code=204)
def batch_delete(body: BatchDeleteBody, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    recycle(db, current_user, set(body.file_ids))


@router.get("/trash", response_model=list[FileOut])
def get_trash(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    return groups(db, current_user.id, True)[1][None]


@router.patch("/trash/restore/{file_id}")
def restore_file(file_id: int, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    with transaction(db) as undo:
        _, children = groups(db, current_user.id, True)
        root = next((row for row in children[None] if row.id == file_id), None)
        if not root:
            raise HTTPException(404, "Item unavailable in trash.")
        rows = subtree(root, children)
        check_limit(db, current_user, sum(row.file_size for row in rows))
        parent = db.query(Files).filter_by(id=root.parent_id, file_owner=current_user.id,
                                           is_folder=True, is_deleted=False).first()
        base = owned_path(current_user, parent) if parent else home(current_user)
        source = owned_path(current_user, root)
        target = within(base / root.file_name, base)
        if source != target:
            target = unique(target)
        relocate(current_user, rows, target, undo, False)
        root.parent_id = parent.id if parent else None
        root.file_name = target.name
    return {"message": "Restored."}


def purge(db, user, file_id=None, cutoff=None):
    staged = []
    with transaction(db) as undo:
        _, children = groups(db, user.id, True)
        roots = [row for row in children[None] if file_id is None or row.id == file_id]
        if file_id is not None and not roots:
            raise HTTPException(404, "Item unavailable in trash.")
        for root in roots:
            rows = subtree(root, children)
            if cutoff and any(not row.deleted_at or row.deleted_at >= cutoff for row in rows):
                continue
            source = owned_path(user, root)
            if source.exists():
                # Never recursively erase unknown contents in legacy trash folders.
                known = {owned_path(user, row) for row in rows}
                if source.is_dir() and any(p.is_symlink() or p not in known for p in source.rglob("*")):
                    if cutoff:
                        continue
                    raise HTTPException(409, "Folder contains untracked items. Review it before deleting.")
                dest = trash_dir(user) / uuid4().hex
                move(source, dest, undo)
                staged.append(dest)
            ids = [row.id for row in rows]
            db.query(SharedLinks).filter(SharedLinks.owner_id == user.id, SharedLinks.file_id.in_(ids)).delete(
                synchronize_session=False)
            for row in reversed(rows):
                db.delete(row)
    for path in staged:
        remove_new(path)


@router.delete("/trash/permanent/{file_id}", status_code=204)
def permanent_delete(file_id: int, db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    purge(db, current_user, file_id)


@router.delete("/trash/empty", status_code=204)
def empty_trash(db: Session = Depends(get_db), current_user: Users = Depends(get_current_user)):
    purge(db, current_user)


def clean_old_trash(db):
    cutoff = datetime.now() - timedelta(days=retention(db))
    owners = db.query(Users).join(Files, Files.file_owner == Users.id).filter(
        Files.is_deleted.is_(True), Files.deleted_at < cutoff).distinct().all()
    for user in owners:
        purge(db, user, cutoff=cutoff)
