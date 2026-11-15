"""App-wide exception handlers."""

import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.db.repo import DatabaseUnavailable

log = logging.getLogger("app.db")

DB_UNAVAILABLE_DETAIL = "Andmebaas pole kättesaadav."


async def database_unavailable(request: Request, exc: Exception) -> JSONResponse:
    """503 for any endpoint whose repository call could not reach Postgres. One warning line
    per failed request, without a stack trace."""
    cause = exc.__cause__
    log.warning(
        "db_unavailable",
        extra={
            "fields": {
                "path": request.url.path,
                "error": type(cause).__name__ if cause else type(exc).__name__,
            }
        },
    )
    return JSONResponse(status_code=503, content={"detail": DB_UNAVAILABLE_DETAIL})


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(DatabaseUnavailable, database_unavailable)
