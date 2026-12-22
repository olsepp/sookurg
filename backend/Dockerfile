# The backend service (FastAPI). Build from backend/: docker build -t sookurg-backend .
# The only service that reaches Postgres. It needs no public address: the frontend service
# forwards /api to it over the host's private network.
FROM python:3.14-slim
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1
WORKDIR /app
# Dependencies first, so a code change doesn't reinstall them.
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY . ./
RUN uv sync --locked --no-dev

RUN useradd --system --no-create-home sookurg
USER sookurg

ENV PATH="/app/.venv/bin:$PATH" \
    SESSION_COOKIE_SECURE=true
EXPOSE 8000
# Requests come only through the frontend's proxy, which passes on the browser's Host and
# X-Forwarded-Proto: trusting them from any address lets check_origin see https and the
# frontend's domain. IPv4 on all interfaces ("::" would be IPv6 only: asyncio sets
# IPV6_V6ONLY). Migrations are not run here: `alembic upgrade head` is the pre-deploy step.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips '*'"]
