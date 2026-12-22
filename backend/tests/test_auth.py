"""Passwords, session tokens, the cookie and the auth dependencies (spec 06 §5)."""

import hashlib
from datetime import timedelta

import pytest
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from starlette.requests import Request

from app import auth
from app.api.deps import check_origin, get_current_user, get_current_user_optional
from app.config import Settings
from tests.fakes import FakeDb, FakeUserRepo


def test_hash_and_verify_round_trip() -> None:
    password_hash = auth.hash_password("salajane parool")
    assert password_hash.startswith("$argon2id$")
    assert auth.verify_password(password_hash, "salajane parool") is True
    assert auth.verify_password(password_hash, "vale parool") is False
    assert auth.verify_password("not-a-hash", "salajane parool") is False
    assert auth.needs_rehash(password_hash) is False


def test_dummy_verify_runs_a_real_argon2_verify(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, str]] = []
    real = auth.verify_password

    def spy(password_hash: str, password: str) -> bool:
        calls.append((password_hash, password))
        return real(password_hash, password)

    monkeypatch.setattr(auth, "verify_password", spy)
    auth.verify_dummy("mingi parool")
    assert len(calls) == 1
    assert calls[0][0].startswith("$argon2id$")


def test_session_token_and_hash() -> None:
    token = auth.new_session_token()
    assert len(token) >= 43 and token != auth.new_session_token()
    assert auth.hash_token(token) == hashlib.sha256(token.encode()).digest()


@pytest.mark.parametrize("secure", [False, True])
def test_session_cookie_flags(secure: bool) -> None:
    settings = Settings(_env_file=None, session_ttl_days=30, session_cookie_secure=secure)
    response = Response()
    auth.set_session_cookie(response, "tok", settings)
    cookie = response.headers["set-cookie"]
    assert cookie.startswith("sookurg_session=tok;")
    assert "HttpOnly" in cookie
    assert "Max-Age=2592000" in cookie
    assert "Path=/" in cookie
    assert "SameSite=lax" in cookie
    assert ("Secure" in cookie) is secure

    cleared = Response()
    auth.clear_session_cookie(cleared, settings)
    assert cleared.headers["set-cookie"].startswith('sookurg_session="";')
    assert "Max-Age=0" in cleared.headers["set-cookie"]


ALLOWED = Settings(_env_file=None, allowed_emails="oliver@example.ee")


def request_with_cookie(token: str | None) -> Request:
    headers = [(b"cookie", f"sookurg_session={token}".encode())] if token else []
    return Request({"type": "http", "headers": headers})


async def test_current_user_from_session() -> None:
    db = FakeDb()
    users = FakeUserRepo(db)
    user = await users.create_user("oliver@example.ee", "hash")
    await users.create_session(auth.hash_token("tok"), user.id, timedelta(days=30))

    assert await get_current_user_optional(request_with_cookie("tok"), users, ALLOWED) == user
    assert await get_current_user_optional(request_with_cookie("other"), users, ALLOWED) is None
    assert await get_current_user_optional(request_with_cookie(None), users, ALLOWED) is None
    assert await get_current_user(user) == user
    with pytest.raises(HTTPException) as error:
        await get_current_user(None)
    assert (error.value.status_code, error.value.detail) == (401, "Palun logi sisse.")


async def test_expired_session_is_no_user() -> None:
    db = FakeDb()
    users = FakeUserRepo(db)
    user = await users.create_user("oliver@example.ee", "hash")
    await users.create_session(auth.hash_token("tok"), user.id, timedelta(days=30))
    db.clock.advance(days=30)
    assert await get_current_user_optional(request_with_cookie("tok"), users, ALLOWED) is None
    assert db.sessions == {}  # deleted when found


async def test_session_of_a_user_not_allowed_is_no_user() -> None:
    db = FakeDb()
    users = FakeUserRepo(db)
    user = await users.create_user("teine@example.ee", "hash")
    await users.create_session(auth.hash_token("tok"), user.id, timedelta(days=30))
    assert await get_current_user_optional(request_with_cookie("tok"), users, ALLOWED) is None


def test_email_allowed() -> None:
    settings = Settings(_env_file=None, allowed_emails=" Oliver@Example.ee , teine@example.ee,")
    assert settings.email_allowed("oliver@example.ee")
    assert settings.email_allowed(" TEINE@example.ee")
    assert not settings.email_allowed("keegi@example.ee")
    assert not settings.email_allowed("")
    assert not Settings(_env_file=None).email_allowed("oliver@example.ee")  # empty: no one


async def test_no_cookie_does_not_touch_the_database() -> None:
    db = FakeDb(down=True)
    assert (
        await get_current_user_optional(request_with_cookie(None), FakeUserRepo(db), ALLOWED)
        is None
    )


@pytest.fixture
def origin_client() -> TestClient:
    app = FastAPI()

    @app.post("/mutate", dependencies=[Depends(check_origin)])
    def mutate() -> dict:
        return {"ok": True}

    return TestClient(app)  # base URL http://testserver


@pytest.mark.parametrize(
    ("headers", "status"),
    [
        ({}, 200),
        ({"Origin": "http://testserver"}, 200),
        ({"Origin": "http://TestServer/"}, 200),
        ({"Origin": "http://evil.example"}, 403),
        ({"Origin": "https://testserver"}, 403),
        ({"Origin": "http://testserver:8080"}, 403),
        ({"Origin": "null"}, 403),
    ],
)
def test_origin_check(origin_client: TestClient, headers: dict, status: int) -> None:
    assert origin_client.post("/mutate", headers=headers).status_code == status
