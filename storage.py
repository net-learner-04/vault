"""File transaction helpers shared by drive, trash and maintenance."""
import os
import shutil
from contextlib import contextmanager
from pathlib import Path
from threading import RLock

from fastapi import HTTPException
from sqlalchemy import func

from config import UPLOAD_DIR
from models import Files, Users

# One application process owns this local filesystem and SQLite database.
writes = RLock()
ROOT = Path(UPLOAD_DIR).resolve()


def within(path, base):
    resolved = Path(path).resolve()
    if resolved == base or base not in resolved.parents or Path(path).is_symlink():
        raise HTTPException(409, "Unexpected storage location.")
    return resolved


def home(user):
    directory = within(user.storage_path, ROOT)
    if directory.parent != ROOT or not directory.name.startswith(f"{user.id}_"):
        raise HTTPException(409, "Check the account storage directory.")
    return directory


def trash_dir(user):
    directory = within(ROOT / "_trash" / str(user.id), ROOT)
    if directory.parent != ROOT / "_trash":
        raise HTTPException(409, "Unexpected trash location.")
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def owned_path(user, item):
    if item.file_owner != user.id:
        raise HTTPException(404, "Item unavailable.")
    base = home(user)
    if item.is_deleted and base not in Path(item.file_path).resolve().parents:
        base = trash_dir(user)
    return within(item.file_path, base)


def usage(db, user_id):
    return db.query(func.count(Files.id), func.coalesce(func.sum(Files.file_size), 0)).filter_by(
        file_owner=user_id, is_deleted=False, is_folder=False
    ).one()


def check_limit(db, user, extra, upload=False):
    limit, per_file = db.query(Users.storage_limit, Users.upload_limit).filter_by(id=user.id).one()
    if upload and per_file is not None and extra > per_file:
        raise HTTPException(413, "File exceeds your upload limit.")
    if limit is not None and extra > 0 and usage(db, user.id)[1] + extra > limit:
        raise HTTPException(413, "Not enough storage space.")


def unique(path):
    base, ext = os.path.splitext(str(path))
    candidate = str(path)
    i = 0
    while os.path.lexists(candidate):
        i += 1
        candidate = f"{base} ({i}){ext}"
    return Path(candidate)


@contextmanager
def transaction(db):
    """Undo filesystem changes in reverse order if the SQL transaction fails."""
    undo = []
    with writes:
        try:
            yield undo
            db.commit()
        except Exception:
            db.rollback()
            for fn, args in reversed(undo):
                fn(*args)
            raise


def move(source, dest, undo):
    if source == dest:
        return
    if not source.exists() or os.path.lexists(dest):
        raise HTTPException(409, "Item unavailable or destination occupied.")
    source.rename(dest)
    undo.append((dest.rename, (source,)))


def remove_new(path):
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink(missing_ok=True)
