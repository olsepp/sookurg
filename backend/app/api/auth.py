"""Accounts: register, log in, log out and "who am I" (spec 06 §5).

Only the emails in ``ALLOWED_EMAILS`` may register or log in (``Settings.email_allowed``).

Every endpoint can answer 503 when Postgres is down (see ``api/errors.py``). Log lines carry
the user ID and the status, never the email or the password.
"""

import logging
import uuid
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, EmailStr, TypeAdapter, ValidationError

from app.api.deps import check_origin, get_current_user, get_user_repo
from app.auth import (
    PASSWORD_MAX_CHARS,
    PASSWORD_MIN_CHARS,
    SESSION_COOKIE,
    clear_session_cookie,
    hash_password,
    hash_token,
    needs_rehash,
    new_session_token,
    set_session_cookie,
    verify_dummy,
    verify_password,
)
from app.config import Settings, get_settings
from app.db.repo import DuplicateEmail, User, UserRepo

router = APIRouter(prefix="/api/auth")
log = logging.getLogger("app.auth")

_email = TypeAdapter(EmailStr)

INVALID_EMAIL = "Sisesta korrektne e-posti aadress."
INVALID_PASSWORD = f"Parool peab olema {PASSWORD_MIN_CHARS}–{PASSWORD_MAX_CHARS} märki pikk."
EMAIL_TAKEN = "Selle e-postiga konto on juba olemas."
REGISTRATION_CLOSED = "Selle e-postiga ei saa kontot luua."
WRONG_CREDENTIALS = "Vale e-post või parool."


class Credentials(BaseModel):
    # Plain strings with defaults, so a bad value gets our Estonian 422 detail instead of
    # pydantic's English error list.
    email: str = ""
    password: str = ""


class UserOut(BaseModel):
    id: uuid.UUID
    email: str


def normalize_email(email: str) -> str:
    return email.strip().lower()


def _log(event: str, status: int, user_id: uuid.UUID | None = None) -> None:
    fields = {"user_id": str(user_id) if user_id else None, "status": status}
    log.info(event, extra={"fields": fields})


async def _start_session(
    users: UserRepo, user: User, response: Response, settings: Settings
) -> UserOut:
    token = new_session_token()
    await users.create_session(
        hash_token(token), user.id, timedelta(days=settings.session_ttl_days)
    )
    set_session_cookie(response, token, settings)
    return UserOut(id=user.id, email=user.email)


Users = Annotated[UserRepo, Depends(get_user_repo)]
AppSettings = Annotated[Settings, Depends(get_settings)]


@router.post("/register", status_code=201, dependencies=[Depends(check_origin)])
async def register(
    body: Credentials, response: Response, users: Users, settings: AppSettings
) -> UserOut:
    try:
        email = normalize_email(_email.validate_python(body.email.strip()))
    except ValidationError:
        _log("auth_register", 422)
        raise HTTPException(status_code=422, detail=INVALID_EMAIL) from None
    if not settings.email_allowed(email):
        _log("auth_register", 403)
        raise HTTPException(status_code=403, detail=REGISTRATION_CLOSED)
    if not PASSWORD_MIN_CHARS <= len(body.password) <= PASSWORD_MAX_CHARS:
        _log("auth_register", 422)
        raise HTTPException(status_code=422, detail=INVALID_PASSWORD)

    password_hash = await run_in_threadpool(hash_password, body.password)
    try:
        user = await users.create_user(email, password_hash)
    except DuplicateEmail:
        _log("auth_register", 409)
        raise HTTPException(status_code=409, detail=EMAIL_TAKEN) from None
    out = await _start_session(users, user, response, settings)
    _log("auth_register", 201, user.id)
    return out


@router.post("/login", dependencies=[Depends(check_origin)])
async def login(
    body: Credentials, response: Response, users: Users, settings: AppSettings
) -> UserOut:
    email = normalize_email(body.email)
    # Someone not in ALLOWED_EMAILS gets the same answer as an unknown email.
    user = await users.get_user_by_email(email) if settings.email_allowed(email) else None
    password = body.password
    if user is None or len(password) > PASSWORD_MAX_CHARS:
        # Same work as a real verify, so the timing doesn't reveal which emails exist. An
        # over-long password can't match (no one registered with one); don't hash all of it.
        await run_in_threadpool(verify_dummy, password[:PASSWORD_MAX_CHARS])
        ok = False
    else:
        ok = await run_in_threadpool(verify_password, user.password_hash, password)
    if user is None or not ok:
        _log("auth_login", 401, user.id if user else None)
        raise HTTPException(status_code=401, detail=WRONG_CREDENTIALS)

    if needs_rehash(user.password_hash):
        await users.update_password_hash(user.id, await run_in_threadpool(hash_password, password))
    out = await _start_session(users, user, response, settings)
    _log("auth_login", 200, user.id)
    return out


@router.post("/logout", status_code=204, dependencies=[Depends(check_origin)])
async def logout(request: Request, users: Users, settings: AppSettings) -> Response:
    """Always 204, with or without a session."""
    token = request.cookies.get(SESSION_COOKIE)
    user_id = None
    if token:
        token_hash = hash_token(token)
        user = await users.get_session_user(token_hash)
        user_id = user.id if user else None
        await users.delete_session(token_hash)
    response = Response(status_code=204)
    clear_session_cookie(response, settings)
    _log("auth_logout", 204, user_id)
    return response


@router.get("/me")
async def me(user: Annotated[User, Depends(get_current_user)]) -> UserOut:
    return UserOut(id=user.id, email=user.email)
