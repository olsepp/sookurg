"""FastAPI dependencies shared by the routers. Tests override these."""

from typing import Annotated

from anthropic import AsyncAnthropic
from fastapi import Depends, HTTPException, Request

from app.auth import SESSION_COOKIE, hash_token
from app.config import Settings, get_settings
from app.db.repo import ConversationRepo, PgConversationRepo, PgUserRepo, User, UserRepo
from app.tools.base import ToolDeps


def get_anthropic_client(request: Request) -> AsyncAnthropic | None:
    """The shared client created at startup, or None when no API key is configured."""
    return request.app.state.anthropic


def get_tool_deps(
    request: Request, settings: Annotated[Settings, Depends(get_settings)]
) -> ToolDeps:
    """Shared resources for tools: the WFS client and code lists created at startup, and the
    settings."""
    return ToolDeps(wfs=request.app.state.wfs, settings=settings, codes=request.app.state.codes)


def get_user_repo(request: Request) -> UserRepo:
    """Users and sessions in Postgres. Tests override this with ``tests/fakes.py``."""
    return PgUserRepo(request.app.state.db_sessions)


def get_conversation_repo(request: Request) -> ConversationRepo:
    """Conversations and their messages in Postgres. Tests override this too."""
    return PgConversationRepo(request.app.state.db_sessions)


async def get_current_user_optional(
    request: Request,
    users: Annotated[UserRepo, Depends(get_user_repo)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> User | None:
    """The logged-in user, or None (no cookie, an unknown or expired session, or a user no
    longer in ``ALLOWED_EMAILS``). Raises ``DatabaseUnavailable`` (→ 503) only when there is a
    cookie to check."""
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    user = await users.get_session_user(hash_token(token))
    if user is None or not settings.email_allowed(user.email):
        return None
    return user


async def get_current_user(
    user: Annotated[User | None, Depends(get_current_user_optional)],
) -> User:
    if user is None:
        raise HTTPException(status_code=401, detail="Palun logi sisse.")
    return user


def check_origin(request: Request) -> None:
    """CSRF guard for mutating endpoints, on top of the cookie's SameSite=Lax: an ``Origin``
    header, when present, must be the request's own origin. The dev proxy keeps the
    browser's ``Host``, so same-origin requests through it pass."""
    origin = request.headers.get("origin")
    if origin is None:
        return
    own = f"{request.url.scheme}://{request.url.netloc}"
    if origin.rstrip("/").lower() != own.lower():
        raise HTTPException(status_code=403, detail="Päring tuli võõralt lehelt.")
