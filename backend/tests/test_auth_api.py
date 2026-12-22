"""The /api/auth endpoints, over the in-memory repositories (spec 06 §5)."""

from collections.abc import Callable

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient

from app import auth
from app.api import auth as auth_api
from app.config import get_settings
from tests.fakes import FakeDb

EMAIL = "oliver@example.ee"
PASSWORD = "kuusk-ja-mänd"


def register(api: TestClient, email: str = EMAIL, password: str = PASSWORD, **kwargs: object):
    return api.post("/api/auth/register", json={"email": email, "password": password}, **kwargs)


def login(api: TestClient, email: str = EMAIL, password: str = PASSWORD, **kwargs: object):
    return api.post("/api/auth/login", json={"email": email, "password": password}, **kwargs)


# --- Register -------------------------------------------------------------------------------


def test_register_creates_user_and_logs_in(api: TestClient, fake_db: FakeDb) -> None:
    response = register(api, email="  Oliver@Example.EE ")
    assert response.status_code == 201
    body = response.json()
    assert body["email"] == EMAIL  # trimmed and lower-cased
    [user] = fake_db.users.values()
    assert str(user.id) == body["id"] and user.email == EMAIL
    assert user.password_hash.startswith("$argon2id$")

    cookie = response.headers["set-cookie"]
    assert cookie.startswith("sookurg_session=")
    for flag in ("HttpOnly", "Max-Age=2592000", "Path=/", "SameSite=lax"):
        assert flag in cookie
    assert "Secure" not in cookie
    # Only the token's hash is stored.
    token = api.cookies["sookurg_session"]
    assert list(fake_db.sessions) == [auth.hash_token(token)]

    assert api.get("/api/auth/me").json() == body


def test_register_duplicate_email_is_409(api: TestClient) -> None:
    assert register(api).status_code == 201
    response = register(api, email="OLIVER@example.ee", password="teine-parool")
    assert response.status_code == 409
    assert response.json() == {"detail": "Selle e-postiga konto on juba olemas."}


@pytest.mark.parametrize(
    ("email", "password", "detail"),
    [
        (EMAIL, "lühike", "Parool peab olema 8–128 märki pikk."),
        (EMAIL, "x" * 129, "Parool peab olema 8–128 märki pikk."),
        ("pole-e-post", PASSWORD, "Sisesta korrektne e-posti aadress."),
        ("", PASSWORD, "Sisesta korrektne e-posti aadress."),
    ],
)
def test_register_validation_is_422(
    api: TestClient, fake_db: FakeDb, email: str, password: str, detail: str
) -> None:
    response = register(api, email=email, password=password)
    assert response.status_code == 422
    assert response.json() == {"detail": detail}
    assert fake_db.users == {}


def test_register_password_length_bounds(api: TestClient) -> None:
    assert register(api, email="a@example.ee", password="x" * 8).status_code == 201
    assert register(api, email="b@example.ee", password="x" * 128).status_code == 201


# --- Login ----------------------------------------------------------------------------------


def test_login_with_any_case_email(api: TestClient) -> None:
    user_id = register(api).json()["id"]
    api.cookies.clear()
    response = login(api, email=" OLIVER@example.EE")
    assert response.status_code == 200
    assert response.json() == {"id": user_id, "email": EMAIL}
    assert "HttpOnly" in response.headers["set-cookie"]
    assert api.get("/api/auth/me").status_code == 200


def test_login_failures_look_the_same(api: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    register(api)
    api.cookies.clear()
    dummy_calls: list[str] = []
    real_dummy = auth.verify_dummy
    monkeypatch.setattr(
        auth_api, "verify_dummy", lambda p: (dummy_calls.append(p), real_dummy(p))[1]
    )

    wrong_password = login(api, password="vale-parool")
    unknown_email = login(api, email="keegi@example.ee")
    too_long = login(api, password="x" * 10_000)

    for response in (wrong_password, unknown_email, too_long):
        assert response.status_code == 401
        assert response.json() == {"detail": "Vale e-post või parool."}
        assert "set-cookie" not in response.headers
    # The unknown email and the over-long password still spend an argon2 verify.
    assert dummy_calls == [PASSWORD, "x" * 128]


def test_login_rehashes_an_outdated_hash(api: TestClient, fake_db: FakeDb) -> None:
    register(api)
    [user] = fake_db.users.values()
    weak = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1).hash(PASSWORD)
    fake_db.users[user.id] = type(user)(user.id, user.email, weak, user.created_at)

    assert login(api).status_code == 200
    rehashed = fake_db.users[user.id].password_hash
    assert rehashed != weak and not auth.needs_rehash(rehashed)
    assert auth.verify_password(rehashed, PASSWORD)


# --- Logout and me --------------------------------------------------------------------------


def test_logout_deletes_session_and_clears_cookie(api: TestClient, fake_db: FakeDb) -> None:
    register(api)
    response = api.post("/api/auth/logout")
    assert response.status_code == 204
    assert fake_db.sessions == {}
    assert 'sookurg_session=""' in response.headers["set-cookie"]
    assert "Max-Age=0" in response.headers["set-cookie"]
    assert "sookurg_session" not in api.cookies
    assert api.get("/api/auth/me").status_code == 401


def test_logout_without_session_is_204(api: TestClient) -> None:
    assert api.post("/api/auth/logout").status_code == 204
    api.cookies.set("sookurg_session", "unknown-token")
    assert api.post("/api/auth/logout").status_code == 204


def test_me_without_or_with_unknown_session_is_401(api: TestClient) -> None:
    response = api.get("/api/auth/me")
    assert response.status_code == 401
    assert response.json() == {"detail": "Palun logi sisse."}
    api.cookies.set("sookurg_session", "unknown-token")
    assert api.get("/api/auth/me").status_code == 401


def test_expired_session_is_401(api: TestClient, fake_db: FakeDb) -> None:
    register(api)
    fake_db.clock.advance(days=29)
    assert api.get("/api/auth/me").status_code == 200
    fake_db.clock.advance(days=1)
    assert api.get("/api/auth/me").status_code == 401
    assert fake_db.sessions == {}


# --- ALLOWED_EMAILS -------------------------------------------------------------------------

NOT_ALLOWED = "not.allowed@example.ee"


def test_register_with_an_email_not_allowed_is_403(api: TestClient, fake_db: FakeDb) -> None:
    response = register(api, email=NOT_ALLOWED)
    assert (response.status_code, response.json()) == (
        403,
        {"detail": "Selle e-postiga ei saa kontot luua."},
    )
    assert fake_db.users == {}
    assert "set-cookie" not in response.headers


def test_login_of_a_user_not_allowed_looks_like_wrong_credentials(
    api: TestClient, fake_db: FakeDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    register(api)
    api.cookies.clear()
    monkeypatch.setattr(get_settings(), "allowed_emails", "teine@example.ee")
    response = login(api)
    assert (response.status_code, response.json()) == (401, {"detail": "Vale e-post või parool."})


def test_session_of_a_user_no_longer_allowed_is_401(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    register(api)
    assert api.get("/api/auth/me").status_code == 200
    monkeypatch.setattr(get_settings(), "allowed_emails", "teine@example.ee")
    assert api.get("/api/auth/me").status_code == 401
    chat = api.post("/api/chat", json={"messages": [{"role": "user", "content": "Tere"}]})
    assert chat.status_code == 401


# --- Origin check, database down, logging ---------------------------------------------------


@pytest.mark.parametrize("path", ["register", "login", "logout"])
def test_foreign_origin_is_403(api: TestClient, fake_db: FakeDb, path: str) -> None:
    response = api.post(
        f"/api/auth/{path}",
        json={"email": EMAIL, "password": PASSWORD},
        headers={"Origin": "http://evil.example"},
    )
    assert response.status_code == 403
    assert fake_db.users == {}


def test_same_origin_is_allowed(api: TestClient) -> None:
    assert register(api, headers={"Origin": "http://testserver"}).status_code == 201


def test_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    register(api)
    fake_db.down = True
    for response in (
        register(api, email="teine@example.ee"),
        login(api),
        api.get("/api/auth/me"),
        api.post("/api/auth/logout"),
    ):
        assert response.status_code == 503
        assert response.json() == {"detail": "Andmebaas pole kättesaadav."}


def test_auth_logs_user_id_and_status_but_no_credentials(
    api: TestClient, app_logs: Callable[[str], list[dict]], caplog: pytest.LogCaptureFixture
) -> None:
    user_id = register(api).json()["id"]
    login(api, password="vale-parool")
    login(api)
    api.post("/api/auth/logout")

    assert app_logs("auth_register") == [{"user_id": user_id, "status": 201}]
    assert app_logs("auth_login") == [
        {"user_id": user_id, "status": 401},
        {"user_id": user_id, "status": 200},
    ]
    assert app_logs("auth_logout") == [{"user_id": user_id, "status": 204}]
    logged = " ".join(f"{r.getMessage()} {getattr(r, 'fields', '')}" for r in caplog.records)
    assert EMAIL not in logged and PASSWORD not in logged and "vale-parool" not in logged
