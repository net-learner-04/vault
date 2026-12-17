import asyncio
import logging
from collections import deque
from time import monotonic
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from db import Base, engine, SessionLocal, run_migrations
from users import router as user_router, create_admin_if_not_exists, check_dormant_accounts
from files import router as file_router
from admin import router as admin_router
from models import Activity, LoginSession
from trash import clean_old_trash
from uploads import expire_transfers


def maintenance():
    expire_transfers()
    with SessionLocal() as db:
        db.query(LoginSession).filter(LoginSession.expires < datetime.now(UTC).replace(tzinfo=None)).delete()
        db.query(Activity).filter(Activity.created < datetime.now() - timedelta(days=90)).delete()
        db.commit()
        check_dormant_accounts(db)
        clean_old_trash(db)


async def scheduled_maintenance():
    while True:
        try:
            await asyncio.to_thread(maintenance)
        except Exception:
            logging.exception("Scheduled maintenance failed")
        await asyncio.sleep(3600)


@asynccontextmanager
async def lifespan(app):
    Base.metadata.create_all(bind=engine)
    run_migrations()
    with SessionLocal() as db:
        create_admin_if_not_exists(db)
    task = asyncio.create_task(scheduled_maintenance())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="Vault", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    # Do not echo form inputs (including passwords) in validation errors.
    return JSONResponse({"detail": exc.errors()[0]["msg"]}, status_code=422)


def log_action(actor, action):
    try:
        with SessionLocal() as db:
            db.add(Activity(actor=actor, action=action))
            db.commit()
    except Exception:
        logging.exception("Activity log unavailable")


# Bound expensive account operations before parsing forms or hashing passwords.
attempts = {}
limits = {"/api/user/login": 30, "/api/user/request": 6,
          "/api/user/password/reset": 15, "/api/user/password/reset-request": 6}


def throttled(request):
    path = request.url.path.rstrip("/")
    if path not in limits:
        return False
    now = monotonic()
    if len(attempts) >= 4096:
        for key in list(attempts):
            if attempts[key][-1] < now - 60:
                del attempts[key]
    key = (request.client.host if request.client else "", path)
    if key not in attempts and len(attempts) >= 4096:
        return True
    history = attempts.setdefault(key, deque())
    while history and history[0] < now - 60:
        history.popleft()
    if len(history) >= limits[path]:
        return True
    history.append(now)
    return False


@app.middleware("http")
async def response_policy(request: Request, call_next):
    path = request.url.path
    changing = request.method not in ("GET", "HEAD", "OPTIONS")
    if changing and path.startswith("/api/"):
        if path.startswith("/api/file/transfers/") and request.method == "PUT":
            size = request.headers.get("content-length", "")
            if not size.isdigit() or len(size) > 8 or int(size) > 5 * 1024 * 1024:
                return JSONResponse({"detail": "Invalid part size."}, status_code=413)
        if throttled(request):
            return JSONResponse({"detail": "Please wait a minute and try again."}, status_code=429,
                                headers={"Retry-After": "60"})
        origin = request.headers.get("origin")
        if (request.headers.get("sec-fetch-site") in ("cross-site", "same-site") or
                (origin and origin not in ("https://" + request.headers["host"], "http://" + request.headers["host"]))):
            return JSONResponse({"detail": "Invalid origin."}, status_code=403)
        if "vault_session" in request.cookies and request.headers.get("x-vault") != "browser":
            if path != "/api/file/selection.zip" or request.headers.get("sec-fetch-site") != "same-origin":
                return JSONResponse({"detail": "Invalid request."}, status_code=403)
    response = await call_next(request)
    if path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
        if changing and request.method != "PUT" and request.scope.get("route"):
            action = f"{request.method} {request.scope['route'].path} ({response.status_code})"
            actor = getattr(request.state, "actor", None)
            if actor or path == "/api/user/login":
                await asyncio.to_thread(log_action, actor or "Guest", action)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin" if path.endswith(".html") else "no-referrer"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; "
        "form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' blob: data:; media-src 'self' blob:"
    )
    return response


app.include_router(user_router)
app.include_router(file_router)
app.include_router(admin_router)
app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
