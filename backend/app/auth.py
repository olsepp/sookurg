"""Passwords, session tokens and the session cookie (spec 06 §5). No HTTP routing here; the
endpoints are in ``api/auth.py`` and the request dependencies in ``api/deps.py``."""

import hashlib
import secrets
from functools import cache

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Response

from app.config import Settings

SESSION_COOKIE = "sookurg_session"

PASSWORD_MIN_CHARS = 8
PASSWORD_MAX_CHARS = 128

# argon2id with the library defaults
_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except VerificationError, InvalidHashError:
        return False


def needs_rehash(password_hash: str) -> bool:
    """True when the hash was made with older parameters than the current defaults."""
    return _hasher.check_needs_rehash(password_hash)


@cache
def _dummy_hash() -> str:
    return _hasher.hash("sookurg-dummy-password")


def verify_dummy(password: str) -> None:
    """Spend the same time as a real verify, for a login with an unknown email, so the
    response time doesn't reveal which emails have an account."""
    verify_password(_dummy_hash(), password)


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> bytes:
    """What the sessions table stores: the SHA-256 of the cookie value, never the value."""
    return hashlib.sha256(token.encode()).digest()


def set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=settings.session_ttl_days * 24 * 60 * 60,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.session_cookie_secure,
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.session_cookie_secure,
    )
