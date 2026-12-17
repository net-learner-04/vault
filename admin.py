import shutil
from sqlalchemy import func
from config import UPLOAD_DIR
from trash import retention
from fastapi import Query, APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from starlette import status

from auth import require_admin
from config import MAX_ACCOUNT
from db import get_db
from models import Users, AccountRequests, Files, Activity, SharedLinks, Preferences
from schemas import UserResponse, AccountRequestResponse
from users import (
    get_user_by_id, get_all_users, create_user_record, delete_user,
    lock_user, unlock_user, activate_dormant, set_storage_limit,
)

router = APIRouter(prefix="/api/admin")


@router.get("/users", response_model=list[UserResponse])
def admin_get_users(
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    users = get_all_users(db)
    totals = dict(db.query(Files.file_owner, func.sum(Files.file_size)).filter_by(
        is_deleted=False, is_folder=False).group_by(Files.file_owner).all())
    for user in users:
        user.used_bytes = totals.get(user.id, 0)
    return users


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def admin_delete_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    user = get_user_by_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cannot delete admin account.")
    delete_user(db, user)


@router.patch("/users/{user_id}/lock", status_code=status.HTTP_204_NO_CONTENT)
def admin_lock_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    user = get_user_by_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cannot lock admin account.")
    lock_user(db, user)


@router.patch("/users/{user_id}/unlock", status_code=status.HTTP_204_NO_CONTENT)
def admin_unlock_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    user = get_user_by_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    unlock_user(db, user)


@router.patch("/users/{user_id}/dormant-unlock", status_code=status.HTTP_204_NO_CONTENT)
def admin_dormant_unlock(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    user = get_user_by_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    activate_dormant(db, user)


@router.patch("/users/{user_id}/storage-limit")
def admin_set_storage_limit(
    user_id: int,
    limit_gb: float | None = Query(None, gt=0, le=1000000, allow_inf_nan=False),
    upload_gb: float | None = Query(None, gt=0, le=1000000, allow_inf_nan=False),
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    user = get_user_by_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    limit_bytes = int(limit_gb * 1073741824) if limit_gb is not None else None
    user.upload_limit = int(upload_gb * 1073741824) if upload_gb is not None else None
    set_storage_limit(db, user, limit_bytes)
    return {"message": "Storage limit updated."}


@router.get("/config")
def get_config(current_user: Users = Depends(require_admin), db: Session = Depends(get_db)):
    disk = shutil.disk_usage(UPLOAD_DIR)
    return {"max_account": MAX_ACCOUNT, "capacity": disk.total, "free": disk.free,
            "trash_days": retention(db)}


@router.patch("/retention")
def update_retention(days: int = Query(..., ge=1, le=3650), db: Session = Depends(get_db),
                     admin: Users = Depends(require_admin)):
    db.merge(Preferences(id=1, trash_days=days))
    db.commit()
    return {"days": days}


@router.get("/activity")
def activity(db: Session = Depends(get_db), admin: Users = Depends(require_admin)):
    return db.query(Activity).order_by(Activity.id.desc()).limit(100).all()


@router.get("/links")
def links(db: Session = Depends(get_db), admin: Users = Depends(require_admin)):
    return [dict(row._mapping) for row in db.query(
        SharedLinks.id, Users.name, SharedLinks.expire_at
    ).join(Users, Users.id == SharedLinks.owner_id).all()]


@router.delete("/links/{link_id}", status_code=204)
def remove_link(link_id: int, db: Session = Depends(get_db), admin: Users = Depends(require_admin)):
    db.query(SharedLinks).filter_by(id=link_id).delete()
    db.commit()


@router.get("/requests", response_model=list[AccountRequestResponse])
def admin_get_requests(
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    return db.query(AccountRequests).filter(
        AccountRequests.status == "pending"
    ).order_by(AccountRequests.created_at.desc()).all()


@router.post("/requests/{req_id}/approve", status_code=status.HTTP_204_NO_CONTENT)
def admin_approve_request(
    req_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    req = db.query(AccountRequests).filter(AccountRequests.id == req_id).first()
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found.")

    if db.query(Users).filter(Users.name == req.name).first():
        req.status = "rejected"
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken. Request rejected.")
    if db.query(Users).filter(Users.email == req.email).first():
        req.status = "rejected"
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already in use. Request rejected.")

    user_count = db.query(Users).filter(Users.is_admin == False).count()
    if user_count >= MAX_ACCOUNT:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Max account limit ({MAX_ACCOUNT}) reached.")

    create_user_record(db, req.name, req.passwd, req.email, is_admin=False)
    db.delete(req)
    db.commit()


@router.delete("/requests/{req_id}/reject", status_code=status.HTTP_204_NO_CONTENT)
def admin_reject_request(
    req_id: int,
    db: Session = Depends(get_db),
    current_user: Users = Depends(require_admin)
):
    req = db.query(AccountRequests).filter(AccountRequests.id == req_id).first()
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found.")
    db.delete(req)
    db.commit()
