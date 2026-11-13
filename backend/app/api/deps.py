"""FastAPI dependencies shared by the routers. Tests override these."""

from typing import Annotated

from anthropic import AsyncAnthropic
from fastapi import Depends, Request

from app.config import Settings, get_settings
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
