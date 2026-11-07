# Backend

FastAPI backend for the Estonian forest data chatbot. Managed with [uv](https://docs.astral.sh/uv/).

```sh
uv sync                     # install dependencies into .venv
cp .env.example .env        # then set ANTHROPIC_API_KEY
uv run fastapi dev app/main.py   # dev server with reload on http://localhost:8000
uv run pytest               # tests
uv run ruff check . && uv run ruff format .   # lint + format
```

API docs: http://localhost:8000/docs
