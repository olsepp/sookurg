# Sookurg

A chatbot that answers questions about Estonian forests, in Estonian. The goal is to answer
questions about a specific land parcel and its forest stands from live public registry data;
see [forest-chatbot-spec.md](forest-chatbot-spec.md). Implementation goes in small steps, each
described in [specs/](specs/).

Current state ([spec 06](specs/06-chat-history.md)): a streaming chat that answers general
forestry questions and, through tools, looks up a cadastral unit by its number in the live
cadastre (Maa- ja Ruumiamet) and its forest stands and their species composition in the forest
register (Keskkonnaagentuur). After a lookup, the "Näita kaardil" button opens a map panel next
to the chat with the parcel boundary, its stands (the "Eraldised" checkbox) and the stand being
discussed highlighted, on Maa- ja Ruumiamet basemaps. Geometry goes to the browser only, never to
the model.

Users can create an account (email and password) and log in. A logged-in user's chats are saved
in Postgres, turn by turn, with their sources lines and map: a sidebar lists them by date, and
they can be reopened at `/c/<id>`, continued, renamed, searched and deleted. Sending a
message and the map data need a login. If Postgres is down, the app still starts, but no one
can log in or use it until the database is back.

| Folder | What |
| --- | --- |
| [backend/](backend/) | FastAPI + Anthropic SDK. `POST /api/chat` streams the answer as Server-Sent Events; `GET /api/map/stands/{cadastral_id}` serves stand polygons to the map; `/api/auth/*` and `/api/conversations` handle accounts and saved chats (Postgres, SQLAlchemy, Alembic). |
| [frontend/](frontend/) | SvelteKit chat UI with an OpenLayers map panel and a chat history sidebar. The dev server proxies `/api` to the backend; the browser loads only the basemap tiles from outside. |
| [docker-compose.yml](docker-compose.yml) | Postgres for local development (only the database runs in Docker). |

## Run locally

Needs [uv](https://docs.astral.sh/uv/), Node.js and Docker.

```sh
# Postgres on localhost:5432 (databases `sookurg` and `sookurg_test`, user and password `sookurg`;
# local development only)
docker compose up -d db

# Terminal 1: backend on http://localhost:8000
cd backend
uv sync
cp .env.example .env        # set ANTHROPIC_API_KEY
uv run alembic upgrade head # create or update the tables; not run automatically
uv run fastapi dev app/main.py

# Terminal 2: frontend on http://localhost:5173
cd frontend
npm install
npm run dev
```

If the backend runs elsewhere, set `BACKEND_URL` for the frontend dev server
(default `http://localhost:8000`). The database URL is `DATABASE_URL` in `backend/.env`; the
default matches `docker-compose.yml`.

### Your account

The app needs a login, and there is no register page: only the emails in `ALLOWED_EMAILS` can
have an account. To create yours in dev:

1. In `backend/.env`, add your email (several: comma-separated):

   ```sh
   ALLOWED_EMAILS=you@example.com
   ```

2. Restart the backend so it reads the new value.
3. With the backend running, create the account (password 8–128 characters):

   ```sh
   curl -X POST http://localhost:8000/api/auth/register \
     -H "Content-Type: application/json" \
     -d '{"email":"you@example.com","password":"your-password"}'
   ```

   `201` with your `id` and `email` means it worked. `403`: the email isn't in
   `ALLOWED_EMAILS` (or the backend wasn't restarted). `409`: the account already exists.
4. Open http://localhost:5173 and log in.

The dev database and Railway's are separate: on Railway, set `ALLOWED_EMAILS` on the backend
service and run the same request against `https://<frontend domain>/api/auth/register`.

## Checks

```sh
cd backend  && uv run pytest && uv run ruff check . && uv run ruff format --check .
cd frontend && npm run check && npm run lint && npm test
```

`uv run pytest` needs no running services: the API tests use in-memory fakes for the database.
The repository contract tests and the migration smoke test also run against Postgres when
`TEST_DATABASE_URL` points to the test database (they are skipped otherwise):

```sh
cd backend
TEST_DATABASE_URL=postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg_test uv run pytest
```

## Deploy (Railway)

Three parts in one Railway project:

```
browser ──https──▶ frontend (Caddy) ──/api, private network──▶ backend (FastAPI) ──▶ Postgres
                    static app files
```

- **frontend** ([frontend/Dockerfile](frontend/Dockerfile)): the SvelteKit app built to static
  files (`adapter-static`; SSR is off), served by Caddy ([frontend/Caddyfile](frontend/Caddyfile)).
  Caddy also forwards `/api` to the backend, so the browser only ever talks to one address.
  That keeps the session cookie first-party: two public `*.up.railway.app` domains would be
  different sites, and Safari blocks such cookies. Caddy passes the browser's `Host` and the
  edge's `X-Forwarded-Proto` on, so the backend's origin check passes.
- **backend** ([backend/Dockerfile](backend/Dockerfile)): FastAPI on uvicorn, with no public
  domain. Only the frontend reaches it, at `<name>.railway.internal`, and it is the only
  service that connects to Postgres. It sets `SESSION_COOKIE_SECURE=true` and `ALLOWED_EMAILS`
  (who may register and log in; empty means no one).
- **Postgres**: a Railway database. Migrations are not run on start: `alembic upgrade head` is
  the backend's pre-deploy command.

Try it locally (with `docker compose up -d db`; any empty database works):

```sh
docker build -t sookurg-backend backend
docker build -t sookurg-frontend frontend
docker network create sookurg
DB=postgresql://sookurg:sookurg@host.docker.internal:5432/sookurg
docker run --rm -e DATABASE_URL=$DB sookurg-backend alembic upgrade head
docker run -d --name sookurg-backend --network sookurg -e DATABASE_URL=$DB -e ANTHROPIC_API_KEY=… sookurg-backend
docker run -d --name sookurg-frontend --network sookurg -p 8090:8080 -e BACKEND_URL=http://sookurg-backend:8000 sookurg-frontend
```

Then http://localhost:8090 (browsers accept the `Secure` cookie on `localhost`). Without a
TLS proxy in front, send `X-Forwarded-Proto: https` yourself when testing with curl, or every
login and chat gets 403.

Setting up Railway:

1. New project → **Deploy from GitHub repo** → this repository. Rename the service to
   `backend`, and in its **Settings**:
   - **Root Directory:** `/backend` (Railway builds `backend/Dockerfile`);
   - **Watch Paths:** `/backend/**` (a frontend change doesn't redeploy it);
   - **Pre-deploy command:** `alembic upgrade head`;
   - **Healthcheck path:** `/api/health`;
   - no public domain.
2. **+ New → Database → PostgreSQL**.
3. The backend → **Variables**:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}` (`postgresql://` is turned into
     `postgresql+asyncpg://` by the backend);
   - `ANTHROPIC_API_KEY` = your key;
   - `PORT` = `8000` (fixed, so the frontend knows where to call);
   - optional: `ANTHROPIC_MODEL`, `LOG_LEVEL` and the other settings of `backend/.env.example`.
4. **+ New → GitHub Repo** → this repository again. Rename it to `frontend`, and in its
   **Settings**:
   - **Root Directory:** `/frontend`;
   - **Watch Paths:** `/frontend/**`.
5. The frontend → **Variables**:
   - `BACKEND_URL` = `http://${{backend.RAILWAY_PRIVATE_DOMAIN}}:${{backend.PORT}}` (plain
     `http`: the private network is already encrypted). Without it Caddy still starts, but
     every `/api` call fails with 502;
   - `PORT` = `8080` (where Caddy listens).
6. The frontend → **Settings → Networking → Generate domain**, port `8080`.
7. Deploy both. Open `https://<frontend domain>/api/health` (that also proves the private
   network works), then the domain itself: create your account (as in
   [Your account](#your-account), against the domain), log in, ask a question, open the map. On
   a phone, "Kus ma olen?" works as the page is HTTPS.

Every push to `main` redeploys the services whose watch paths it touches (an answer streaming
during a backend deploy may be cut off). The registry WFS services are public, so nothing else
needs configuring.
