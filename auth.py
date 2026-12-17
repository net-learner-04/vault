"""Opaque sessions. Only a digest and a wrapped file key are persisted."""
import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session
from starlette import status

import crypto
from config import ACCESS_TOKEN_EXPIRE_MINUTES
from db import get_db
from models import LoginSession, Users

COOKIE = "vault_session"


def denied():
    return HTTPException(401, "Sign in again.", headers={"WWW-Authenticate": "Bearer"})


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def issue_session(db, user, dek, request: Request, response: Response):
    token = secrets.token_urlsafe(32)
    material = crypto.wrap_with_key(dek, crypto.key_from_token(token))
    now = datetime.now(UTC).replace(tzinfo=None)
    db.query(LoginSession).filter(LoginSession.expires <= now).delete()
    previous = request.cookies.get(COOKIE)
    if previous:
        db.query(LoginSession).filter_by(digest=digest(previous)).delete()
    db.add(LoginSession(digest=digest(token), user_id=user.id,
                        expires=now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
                        wrapped=material["dek_wrapped"], nonce=material["dek_nonce"],
                        tag=material["dek_tag"]))
    db.commit()
    if request.headers.get("x-vault") == "browser":
        local = request.url.hostname in ("localhost", "127.0.0.1", "::1", "testserver")
        response.set_cookie(COOKIE, token, httponly=True, samesite="strict",
                            secure=not local or request.url.scheme == "https", path="/api")
        return "cookie"
    return token


def revoke_sessions(db, user):
    db.query(LoginSession).filter_by(user_id=user.id).delete()


def credentials(request: Request):
    header = request.headers.get("authorization", "")
    if header.startswith("Bearer "):
        return header[7:]
    return request.cookies.get(COOKIE, "")


def resolve_session(request: Request, db: Session = Depends(get_db)):
    token = credentials(request)
    entry = db.get(LoginSession, digest(token)) if token else None
    if not entry or entry.expires <= datetime.now(UTC).replace(tzinfo=None):
        raise denied()
    user = db.get(Users, entry.user_id)
    if not user or user.is_dormant or (user.locked_until and user.locked_until > datetime.now()):
        raise denied()
    request.state.actor = user.name
    return user, entry, token


def get_current_user(session=Depends(resolve_session)):
    return session[0]


def get_current_dek(session=Depends(resolve_session)):
    _, entry, token = session
    return crypto.unwrap_with_key(entry.wrapped, entry.nonce, entry.tag, crypto.key_from_token(token))


def require_admin(current_user: Users = Depends(get_current_user)):
    if not current_user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required.")
    return current_user
