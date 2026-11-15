# Spec 06: User accounts and chat history

> Sixth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 05](05-ui-improvements.md). The brief lists "user accounts and persisted chat history" as
> out of scope for the MVP. This spec brings both in.
> Goal: a user can create an account, log in, and come back later to their previous chats. Each
> saved chat keeps its answers, its sources lines and its map. Logged-out use works exactly as
> it does today.

## 1. Goal

Oliver opens Sookurg and clicks "Loo konto". He registers with his email and a password and is
logged in. He asks about 21401:001:0123 and its stands. A left sidebar shows the chat as
"Räägi katastriüksusest 21401:001:0123", and the URL becomes `/c/<id>`. He starts a new chat
about another parcel. The next day he opens the app on the same server, and his session is
still valid. In the sidebar he clicks yesterday's first chat:
- the full conversation is back, with tables, stand links and the "Allikad: …" lines;
- "Näita kaardil" opens the map with the parcel, its coloured stands and the last highlighted
  stand, without asking the registries again;
- he can keep asking in that chat, and the bot sees the earlier turns as context.

He renames a chat, deletes another, searches for "boniteet" to find an old chat, and finally
clears all his history. Someone who never logs in uses the chat as before: in memory only, lost
on reload.

## 2. Scope

### In
- Postgres in Docker Compose for local development (§3).
- Database layer: SQLAlchemy 2 (async) + asyncpg, Alembic migrations (§4).
- Accounts: register, log in and log out with email and password, kept in a session cookie (§5).
- Conversations API: list, search, open, rename, delete one, delete all (§6).
- `POST /api/chat` in saved mode: the server keeps the history and stores every turn, including
  its sources and map events. A new `conversation` SSE event is added (§7).
- Frontend: auth pages, the history sidebar (a drawer on narrow screens), routes `/` and
  `/c/[id]`, opening a saved chat and restoring its map (§8–§10).
- Docs: the README, backend README and CLAUDE.md (§12).

### Out
- Password reset, email verification, OAuth / social login, changing the email or password,
  deleting the account.
- Brute-force protection and rate limiting on login (the app runs locally).
- Saving an anonymous chat when the user logs in mid-chat. That chat stays in memory only.
- Sharing chats, exporting chats, editing or branching earlier messages.
- Containerising the backend and frontend. Docker runs only Postgres here.
- Pagination of the chat list beyond the newest 200 (§6).
- Restoring a highlight the user made by clicking a stand (see §7.4).

## 3. Postgres in Docker

`docker-compose.yml` in the repo root has one service, `db`:
- image `postgres:18` (pin the major version);
- `POSTGRES_USER=sookurg`, `POSTGRES_PASSWORD=sookurg`, `POSTGRES_DB=sookurg` (local dev only,
  and say so in a comment);
- port `5432:5432`, a named volume `pgdata`, and a `pg_isready` healthcheck;
- an init script `docker/postgres/init/01-test-db.sql`, mounted into
  `/docker-entrypoint-initdb.d/`, that creates a second database `sookurg_test` for the DB
  tests (§11).

Start it with `docker compose up -d db`.

New settings in `config.py` and `.env.example`:

| Setting | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg` | |
| `SESSION_TTL_DAYS` | `30` | fixed lifetime, not sliding |
| `SESSION_COOKIE_SECURE` | `false` | set to `true` behind HTTPS |
| `CONVERSATION_LIST_LIMIT` | `200` | the newest N conversations in the list |

**Startup without a database.** The app must still start if Postgres is down, like the code
lists do today. The engine is created at startup, but nothing connects until a request needs
it. Anonymous chat and the map endpoints keep working. Endpoints that need the database answer
`503 {"detail": "Andmebaas pole kättesaadav."}`. Log one `db_unavailable` warning per failed
request, not a stack trace.

**Migrations are not run automatically.** The README step is
`uv run alembic upgrade head`, run from `backend/`.

## 4. Database

### Layout
- `backend/app/db/engine.py`: creates the async engine and session factory from settings. It is
  stored on `app.state` in `lifespan` and disposed on shutdown.
- `backend/app/db/models.py`: the SQLAlchemy models below.
- `backend/app/db/repo.py`: two small repository protocols, `UserRepo` and `ConversationRepo`,
  with Postgres implementations. Routers depend on the protocols through FastAPI dependencies
  in `api/deps.py`, so tests can swap in in-memory fakes (§11). No SQL outside `app/db/`.
- `backend/alembic/` + `alembic.ini`: uses the async template and reads `DATABASE_URL` from
  `Settings`. One migration for this spec creates all tables.

### Tables

`users`
| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | generated in Python (`uuid.uuid4`) |
| `email` | `text` unique, not null | stored trimmed and lower-cased |
| `password_hash` | `text` not null | argon2id |
| `created_at` | `timestamptz` not null | default now |

`sessions`
| Column | Type | Notes |
| --- | --- | --- |
| `token_hash` | `bytea` PK | SHA-256 of the cookie token; the token itself is never stored |
| `user_id` | `uuid` FK → users, `ON DELETE CASCADE` | indexed |
| `created_at`, `expires_at` | `timestamptz` not null | |

`conversations`
| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `user_id` | `uuid` FK → users, `ON DELETE CASCADE` | |
| `title` | `text` not null | 1–100 chars |
| `created_at`, `updated_at` | `timestamptz` not null | `updated_at` changes on every turn and on rename |

Index: `(user_id, updated_at DESC)`.

`messages`
| Column | Type | Notes |
| --- | --- | --- |
| `id` | `bigint` identity PK | |
| `conversation_id` | `uuid` FK → conversations, `ON DELETE CASCADE` | |
| `position` | `int` not null | 0, 1, 2, … within the conversation; `UNIQUE (conversation_id, position)` |
| `role` | `text` not null | `'user'` or `'assistant'` (check constraint) |
| `content` | `text` not null | may be `''` for a failed answer |
| `error` | `text` null | Estonian error shown under the answer |
| `stopped` | `boolean` not null default false | the user pressed "Peata" |
| `sources` | `jsonb` not null default `'[]'` | `[{"source": str, "details": [str]}]`, the same grouping as the frontend's `addSource` |
| `stands_parcel` | `text` null | as `DisplayMessage.standsParcel` |
| `map_events` | `jsonb` not null default `'[]'` | the `map` events of this answer, in order, as sent (`layer`, `cadastral_id`, `geojson`, `highlight`) |
| `created_at` | `timestamptz` not null | |

The roles alternate by position: even positions are `user` and odd positions are `assistant`.
The repository enforces this; there is no DB constraint for it.

Size note: a `stands` map event for the 255-stand sample parcel is about 350 KB. Storing it in
`jsonb` is fine. **Never select `map_events` in the list or search queries**, only when
opening one conversation.

## 5. Accounts

### Passwords and sessions
- Hash passwords with `argon2-cffi` (`PasswordHasher` defaults, argon2id). Call
  `check_needs_rehash` on login and update the hash if needed.
- Passwords must be 8–128 characters. There are no other rules.
- Emails are validated with pydantic `EmailStr` (add `email-validator`), then trimmed and
  lower-cased.
- On login or register, create a token with `secrets.token_urlsafe(32)` and store its SHA-256
  in `sessions` with `expires_at = now + SESSION_TTL_DAYS`.
- Set the cookie `sookurg_session=<token>` with `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Max-Age` equal to the TTL, and `Secure` from settings.
- Session lookup: hash the cookie value and look up a row that has not expired. An expired row
  is deleted when it is found. There is no background cleanup job.
- Login with an unknown email still runs one argon2 verify against a fixed dummy hash, so the
  response time doesn't reveal which emails exist.
- CSRF: `SameSite=Lax` stops cross-site `POST`/`PATCH`/`DELETE` from sending the cookie, and
  every request goes through the same-origin dev proxy. As a second guard, mutating endpoints
  that use the session reject a request whose `Origin` header is present and is not the
  request's own origin (`403`). Write this as one small dependency.

### Dependencies (`api/deps.py`)
- `get_current_user_optional` → `User | None` (no cookie, or an unknown or expired session →
  `None`; database down → `503`).
- `get_current_user` → `User`, or `401 {"detail": "Palun logi sisse."}`.

### Endpoints (`api/auth.py`)
| Method + path | Body | Success | Errors |
| --- | --- | --- | --- |
| `POST /api/auth/register` | `{email, password}` | `201 {id, email}` + cookie | `422` invalid email or password length (Estonian `detail`); `409 "Selle e-postiga konto on juba olemas."` |
| `POST /api/auth/login` | `{email, password}` | `200 {id, email}` + cookie | `401 "Vale e-post või parool."` (the same text for an unknown email and a wrong password) |
| `POST /api/auth/logout` | none | `204`, deletes the session row, clears the cookie | always `204`, even without a session |
| `GET /api/auth/me` | none | `200 {id, email}` | `401` |

All of them can return `503` when the database is down. Log `auth_register`, `auth_login` and
`auth_logout` lines with `user_id` and the status. Never log the email or the password.

## 6. Conversations API (`api/conversations.py`)

Every endpoint needs `get_current_user`. A conversation owned by another user is treated
exactly like a missing one (`404 "Vestlust ei leitud."`), so IDs can't be probed.

| Method + path | Body / query | Success |
| --- | --- | --- |
| `GET /api/conversations` | `?q=` optional | `200 [{id, title, created_at, updated_at}]`, newest `updated_at` first, at most `CONVERSATION_LIST_LIMIT` |
| `GET /api/conversations/{id}` | none | `200 {id, title, created_at, updated_at, messages: [...], map_events: [...]}` (below) |
| `PATCH /api/conversations/{id}` | `{title}` | `200 {id, title, created_at, updated_at}`; the title is trimmed, whitespace collapsed, 1–100 chars, otherwise `422` |
| `DELETE /api/conversations/{id}` | none | `204` |
| `DELETE /api/conversations` | none | `204`, deletes all of the user's conversations |
| `DELETE /api/conversations/{id}/last-turn` | none | `204`; only when the last assistant message has an `error` and is not `stopped`, otherwise `409 "Viimast vastust ei saa uuesti küsida."` (used by "Proovi uuesti", §9.4) |

**Search (`q`).** Trim the value; an empty `q` is the same as no `q`. Match
case-insensitively (`ILIKE`, with `%`, `_` and `\` escaped) on the title **or** on any message's
`content` in the conversation (`EXISTS` subquery). Max 200 chars, otherwise `422`. Search runs
on the server, not in the browser, because the client only has titles.

**Opening a conversation.** `messages` lists every row in `position` order:
`{role, content, error, stopped, sources, stands_parcel}`. Leave out the row `id`, and never
include `map_events` per message. The top-level `map_events` is the **map state at the end of
the conversation**, computed on the server:
1. Flatten all assistant messages' `map_events` in order.
2. Take the `cadastral_id` of the last event. Keep only the events after the last event with a
   different `cadastral_id`. This mirrors `MapState.apply`, which drops everything when the
   parcel changes.
3. Of those, keep the last event per `layer`, in their original order.

The result has at most 3 events (parcel, stands, stand), and the frontend replays it with
`MapState.apply` (§10). Put this in a pure function `final_map_events(messages)` with unit
tests: a parcel switch drops the old parcel's events, a second `stand` event replaces the first,
and no events gives `[]`.

## 7. `POST /api/chat` in saved mode

### 7.1 Request shapes
`ChatRequest` accepts exactly one of two shapes. A pydantic validator rejects anything else
with `422`:

```jsonc
// Anonymous (unchanged): the browser sends the whole text-only history.
{ "messages": [ { "role": "user", "content": "Mis on eraldis?" } ] }

// Saved: the server loads the history from the database.
{ "conversation_id": "3f0c…" | null, "message": "Aga kvartal?" }
```

- **Anonymous shape:** works with or without a session and stores nothing. It behaves exactly
  as today, and all existing tests keep passing.
- **Saved shape:** needs a session (`401` otherwise). `message` has the same limits as a user
  message today (`CHAT_MAX_MESSAGE_CHARS`, non-empty after trimming).
  - `conversation_id: null` creates a new conversation.
  - An ID that is not the user's → `404` before any streaming.
- **Errors before streaming:** 401, 404, 409, 422 and 503 are normal HTTP responses, not SSE.
  The frontend already turns non-2xx responses into `ChatRequestError` (keep its message
  generic, as today).

### 7.2 What happens in a saved turn
Put the logic in a new module, `app/history/turn.py`. The agent stays HTTP- and DB-free, and
`run_turn` does not change.

1. **New conversation:** if `conversation_id` is `null`, create the conversation. Its title is
   the message with whitespace collapsed, cut to at most 60 chars at the last word boundary,
   plus `…` if it was cut. Put this in a pure function with tests.
2. **Build the model history** from the stored messages with the same rules as the frontend's
   `toHistory`:
   - user/assistant pairs only;
   - skip pairs whose answer `content` is empty after trimming;
   - append the new user message;
   - keep the last `CHAT_MAX_MESSAGES - 1` messages (an odd number, so the history starts with
     `user`).

   Pure function `build_history(rows, message, max_messages)` with tests. It is checked against
   the same validator as `ChatRequest` (roles alternate, ends with `user`).
3. **Store both rows up front**, in one transaction, before calling the model:
   - the user message;
   - an assistant placeholder with `content=''` and `error='Vastus jäi pooleli.'`.

   The two new positions come after the current maximum. A unique-constraint conflict (two tabs
   sending at once) → `409 "Selles vestluses on vastus juba pooleli."`. Touch
   `conversations.updated_at`.

   *Why the placeholder:* if the server dies mid-answer, the chat later shows the question with
   "Vastus jäi pooleli." instead of an unanswered question that breaks the role order.
4. **Stream:** first yield a new event `conversation` `{id, title}`, always in saved mode, even
   for an existing conversation. Then pass through every `run_turn` event unchanged, while
   collecting from them:
   - the text (concatenated deltas);
   - sources (grouped as in §4);
   - the `stands_parcel` (from a `map` event with `layer == "stands"`);
   - the `map` events;
   - the last `error` message.
5. **Finish:** when `run_turn` ends (`done`), update the placeholder with the collected values.
   `error` is set to the collected error, or `NULL` if there was none.
6. **Stop / disconnect:** when the client aborts ("Peata"), Starlette cancels the response
   generator. In a `finally`, save what was collected with `stopped=true` and `error=NULL`. The
   DB write must survive the cancellation: run it as `asyncio.shield(...)` of a task, or an
   equivalent. **Write a test for this case.** It is easy to get wrong and fail silently.
7. If the database fails mid-stream: log it, yield `error` "Vastust ei õnnestunud salvestada.",
   then `done`.

`ConversationEvent` goes in `agent/events.py` with the other events, so `to_sse` handles it. Its
docstring says the history layer yields it, not the agent. The backend README documents it.

### 7.3 Logging
Add `conversation_id` and `saved: true|false` to the existing chat request log fields. Never log
message content beyond what `LOG_MESSAGE_CONTENT` already allows.

### 7.4 Accepted limitation
A highlight the user creates by clicking a stand link or a stand on the map is a frontend-only
action and is not stored. A reopened chat shows the last highlight **the bot** sent.

## 8. Frontend: auth

### State
- `lib/auth/api.ts`: `me()`, `login(email, password)`, `register(email, password)`, `logout()`.
  Each one throws an error carrying the backend's Estonian `detail` (or a generic Estonian
  fallback). `fetch` is injectable, as in `streamChat`.
- `lib/auth/store.svelte.ts`: `AuthStore` with `user = $state<User | null>(null)` and
  `status: 'unknown' | 'ready' | 'unavailable'` (`unavailable` = `me()` returned 503 or a
  network error).
  - `init()` calls `me()` once when the app starts. A `401` means logged out (`ready`, no user).
  - It also has `login`, `register` and `logout` methods.

### Routes
- `src/routes/+layout.ts`: `export const ssr = false`. The app is a client-side app behind the
  API proxy, and turning SSR off avoids a logged-out flash and server-side cookie forwarding.
  Note the reason in a comment.
- `/login` and `/register`: centred cards in the app's style (spruce header colour, lichen
  accent). Fields "E-post" and "Parool" (`autocomplete` `email` and
  `current-password`/`new-password`). Buttons "Logi sisse" and "Loo konto". A link to the other
  page. "Tagasi vestlusesse" goes to `/`.
  - Client-side checks before sending: an email is required, and the password is 8+ chars on
    register.
  - Show server errors inline under the form (`role="alert"`).
  - The submit button is disabled while sending.
  - On success, go to `/`.
  - Visiting either page while logged in redirects to `/`.

## 9. Frontend: history

### 9.1 State
- `lib/history/api.ts`: `listConversations(q?, signal?)`, `getConversation(id)`,
  `renameConversation(id, title)`, `deleteConversation(id)`, `deleteAllConversations()`,
  `deleteLastTurn(id)`. The same error convention as `auth/api.ts`, and `fetch` is injectable.
- `lib/history/store.svelte.ts`: `HistoryStore`:
  - `items = $state<ConversationSummary[]>([])`, `query = $state('')`,
    `status: 'idle' | 'loading' | 'error'`;
  - `refresh()`: re-lists with the current query, aborting a running request;
  - `setQuery(q)`: debounced 250 ms, then `refresh()`;
  - `upsert(summary)`: puts the item first, replacing one with the same ID. Called on a
    `conversation` event, so the sidebar updates without a refetch;
  - `rename(id, title)`, `remove(id)` and `clear()`: optimistic, they roll back and set an error
    message if the request fails;
  - `reset()`: empties everything (on logout).
- Pure function `groupByDate(items, now)`, returning groups in this order: "Täna", "Eile",
  "Viimased 7 päeva", "Varem". It uses `updated_at` in local time and leaves out empty groups.
  Unit tests cover the day boundaries.

### 9.2 Shared state through context
`ChatStore` moves out of `ChatPanel.svelte`. The root `+layout.svelte` creates one `AuthStore`,
one `HistoryStore` and one `ChatStore` and provides them with Svelte's `createContext` (in
`lib/context.ts`). They then survive navigation between `/` and `/c/[id]`. Components still
only render, and the stores stay testable without components.

### 9.3 `ChatStore` changes
- New fields: `conversationId = $state<string | null>(null)` and
  `loading = $state(false)` (opening a saved chat).
- Constructor options object: `{ streamChat?, history?, saving?: () => boolean,
  onConversation?: (summary) => void }`. `saving` returns `true` when a user is logged in (the
  layout passes `() => auth.user !== null`). Keep the defaults so `new ChatStore()` still works
  in the existing tests.
- `streamChat(request, signal)` now takes the request body (`{messages}` or
  `{conversation_id, message}`) instead of the message array. `api.ts` and its tests are
  updated to match.
- `send(text)`:
  - **Saving:** send `{conversation_id: this.conversationId, message}`.
  - **Not saving:** send `{messages}` as today.
  - On a `conversation` event, set `conversationId` (if it was `null`) and call
    `onConversation({id, title, updated_at: now})`. Parse the event in `api.ts`: `{type:
    'conversation', id, title}`, with both fields required strings.
- `open(id)`:
  - stop a running stream;
  - set `loading`;
  - `getConversation(id)`;
  - map the rows to `DisplayMessage`s with fresh local IDs. `stands_parcel` becomes
    `standsParcel`, and an `error` of `null` becomes `undefined`;
  - set `conversationId`;
  - restore the map (§10).

  It throws a `ChatRequestError` that the caller shows (404 → "Vestlust ei leitud."). It must
  ignore a stale result if `open` or `reset` was called again in the meantime (keep a request
  token, as `MapState.#loadStands` does).
- `reset()`: as today, and also sets `conversationId = null`.
- `retry()` in saving mode: call `deleteLastTurn(conversationId)` first, then do the same
  splice and send as today. If the delete fails, show its error on the answer and don't send.
- `MAX_HISTORY_MESSAGES` applies only to the anonymous request (the server trims saved chats
  itself).

### 9.4 Routes and navigation
- `/` (`routes/+page.svelte`): a new or anonymous chat. If `chat.conversationId` is set when
  this page mounts (the user clicked "Uus vestlus" or navigated back to `/`), call
  `chat.reset()`.
- `/c/[id]` (`routes/c/[id]/+page.svelte`): in an effect on `params.id`, call
  `chat.open(id)` **unless** `chat.conversationId === id` already (the chat was just created,
  see below). Logged out → redirect to `/login`. Not found → `goto('/')` and show a short
  notice in the chat area, "Vestlust ei leitud.".
- When a new chat gets its ID (`onConversation`), the layout calls
  `goto('/c/' + id, { replaceState: true, keepFocus: true, noScroll: true })`, so streaming and
  the focus in the input are not disturbed. The `/c/[id]` effect sees a matching ID and does
  nothing.
- "Uus vestlus" (header and sidebar) → `goto('/')`.
- The browser back and forward buttons move between chats, because each one has a URL.

### 9.5 Sidebar (`HistorySidebar.svelte`)
**Placement**
- **`lg` and up:** a fixed-width (`w-72`) column to the left of the chat section, the full
  height. It can be collapsed with a button in the header (an icon button with an `aria-label`,
  "Peida vestlused" / "Näita vestlusi"). The collapsed state is remembered in `localStorage`,
  wrapped in try/catch.
- **Below `lg`:** hidden by default. A header button opens it as a slide-over drawer from the
  left with a dimmed backdrop. Escape, a backdrop click or choosing a chat closes it. Focus
  moves into the drawer on open and back to the button on close. It respects
  `prefers-reduced-motion`, as the map slide does.
- The map panel keeps working on the right. On `lg` the layout is sidebar | chat | map.

**Logged in**
- At the top: the "Uus vestlus" button and a search field ("Otsi vestlustest…", `type="search"`,
  bound to `history.setQuery`).
- The list, grouped by `groupByDate`. Each row:
  - the title, on one line with an ellipsis;
  - the current chat (`chat.conversationId`) is marked with a background and
    `aria-current="page"`;
  - the row is a link to `/c/<id>`;
  - hover or focus shows two icon buttons: "Nimeta ümber" and "Kustuta".
- **Rename:** the row turns into an input with the current title. Enter or blur saves, Escape
  cancels, and an empty value cancels.
- **Delete:** the row shows inline "Kustuta?" with "Jah" and "Ei". Deleting the open chat calls
  `chat.reset()` and `goto('/')`.
- **Empty states:** "Salvestatud vestlusi veel pole." when there are none, and "Ühtegi vestlust
  ei leitud." when a search finds nothing. Loading shows a small skeleton or spinner, and an
  error shows a one-line message with "Proovi uuesti".
- **At the bottom:**
  - the user's email;
  - "Kustuta kõik vestlused", which opens a confirm dialog (`<dialog>`): "Kas kustutada kõik
    vestlused? Seda ei saa tagasi võtta." with "Kustuta kõik" (red) and "Loobu";
  - "Logi välja".

**Logged out**
- The sidebar shows a short text, "Logi sisse, et vestlused salvestuksid ja saaksid nende juurde
  hiljem tagasi tulla.", and two buttons, "Logi sisse" and "Loo konto". It does not show the
  "Kustuta kõik vestlused" button.

**Database unavailable** (`auth.status === 'unavailable'`)
- The sidebar shows "Vestluste ajalugu pole hetkel saadaval." and the chat works anonymously.

**Events**
- Logging in or registering → `history.refresh()`.
- Logging out → `auth.logout()`, `history.reset()`, `chat.reset()`, `goto('/')`.
- After each finished saved turn, `upsert` updates the row's `updated_at`, so the chat moves to
  the top of the list.

### 9.6 Header
- Add the sidebar toggle button on the left of the title.
- On narrow screens, show a small account entry on the right of "Uus vestlus": a "Logi sisse"
  link when logged out. When logged in, nothing extra (the drawer has the account actions).

## 10. Restoring the map

In `ChatStore.open()`, after setting the messages:
1. `this.map.clear()`.
2. `for (const event of conversation.map_events) this.map.apply(event)`. Validate each event
   with the same `toMapEvent` logic `api.ts` uses for SSE (export it), and skip invalid ones.
3. The panel stays closed. Because `apply` sets `unseen`, the "Näita kaardil" button shows its
   "new" state. Opening the panel zooms to the last `fitTarget`, as it does after a live answer.

Stand links in restored answers then work through the existing rule
(`chat.map.cadastralId === message.standsParcel` and the stands are loaded). This needs no
change to `enhanceTables`.

Test (store, node): open a fake conversation with parcel + stands + stand events →
`map.cadastralId`, `map.stands`, `map.highlight` and `map.standsVisible` are set, and the panel
is not open.

## 11. Tests

### Backend
- **Fakes:** `tests/fakes.py` with in-memory `UserRepo` and `ConversationRepo` that follow the
  protocols. `conftest.py` gives an app client with them injected through
  `app.dependency_overrides`. Most API tests use these, so `uv run pytest` still needs no
  services.
- **Contract tests** (`tests/test_repo_contract.py`): one parametrised set of repository tests:
  - users: create, find by email, duplicate email;
  - sessions: expiry;
  - conversations: list order, limit, search on title and content with `%` and `_` escaped,
    ownership, cascade delete, positions, the placeholder update, delete-last-turn rules.

  They always run against the fakes. They run against Postgres too when `TEST_DATABASE_URL` is
  set: each test runs in a transaction that is rolled back, and the schema comes from
  `alembic upgrade head` once per session. Without the variable, the Postgres variants are
  skipped with the reason "TEST_DATABASE_URL not set". A migration smoke test (upgrade head,
  downgrade base, upgrade head) is part of the same Postgres-only set.
- **Auth API:**
  - register (201, cookie flags, 409 duplicate, 422 short password or bad email);
  - login (200, the same 401 text for an unknown email and a wrong password);
  - logout clears the cookie and the session;
  - `me` (200 / 401, an expired session → 401);
  - the `Origin` check (403);
  - a DB-down fake → 503.
- **Conversations API:**
  - each endpoint's success case;
  - another user's ID → 404 on every endpoint;
  - rename validation;
  - search;
  - `final_map_events` cases (§6);
  - `last-turn` 204 / 409.
- **Chat, saved mode** (fake Anthropic client and fake WFS as today):
  - the first event is `conversation`;
  - a new conversation gets its title;
  - the rows stored after `done` hold the content, sources, `stands_parcel` and `map_events`;
  - the history sent to the model is built from the stored rows (assert on the fake client's
    recorded request);
  - an error answer is stored with `error`;
  - a cancelled stream is stored with `stopped=true` and the partial text;
  - concurrent send → 409;
  - saved shape without a session → 401;
  - both shapes at once → 422.
- **Chat, anonymous mode:** the existing tests are unchanged, and a logged-in user using the
  anonymous shape stores nothing.
- **Pure functions:** `build_history`, `make_title` and `final_map_events`.

### Frontend
- `auth/api.ts`, `history/api.ts`: request shapes and error mapping with a fake `fetch`.
- `api.ts`: `streamChat` sends both body shapes, and parses `conversation` events.
- `ChatStore` (fake `streamChat` and fake history API):
  - saving mode sends `{conversation_id: null, message}`, then the received ID on the next
    send;
  - `onConversation` is called once;
  - `open()` restores the messages, sources and `standsParcel`, plus the map (§10);
  - a stale `open()` result is ignored;
  - `retry()` in saving mode calls `deleteLastTurn` first, and doesn't send if it fails;
  - `reset()` clears `conversationId`.
- `HistoryStore`:
  - `upsert` order;
  - optimistic rename and delete with rollback on error;
  - `setQuery` debounce (fake timers);
  - `groupByDate` boundaries.
- `HistorySidebar.svelte.spec.ts` (browser):
  - renders the groups;
  - the current chat has `aria-current`;
  - rename with Enter / Escape;
  - the delete confirm;
  - the logged-out state shows the login buttons and no list.

## 12. Docs

- **`README.md`:**
  - the "Run locally" section gets `docker compose up -d db` and
    `uv run alembic upgrade head`;
  - the "Current state" paragraph mentions accounts and history;
  - the "Checks" section explains `TEST_DATABASE_URL`
    (`postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg_test`) for the DB tests.
- **`backend/README.md`:**
  - the auth and conversations endpoints, with curl examples (use `-c`/`-b` cookie jars);
  - the two `POST /api/chat` shapes;
  - the `conversation` SSE event;
  - how to add a migration (`uv run alembic revision --autogenerate -m "…"`).
- **`.env.example`:** the new settings (§3).
- **`CLAUDE.md`:**
  - the architecture adds the DB layer (`app/db/`, repos behind dependencies), auth (session
    cookie) and `app/history/turn.py` wrapping `run_turn`;
  - the frontend state section adds `AuthStore`, `HistoryStore` and the context;
  - the commands get `docker compose up -d db` and alembic;
  - the testing section adds the fakes and `TEST_DATABASE_URL`.

## 13. Implementation steps

1. **Docker + settings + DB layer** (§3, §4): compose file, init script, settings, engine,
   models, Alembic and the first migration, the repos and their fakes, and the contract tests.
   *Check:* `docker compose up -d db`, `alembic upgrade head`, and the contract tests pass
   against both the fakes and Postgres.
2. **Auth backend** (§5) with tests.
3. **Conversations API** (§6) with `final_map_events`, with tests.
4. **Saved-mode chat** (§7): request shapes, `build_history`, `make_title`, `history/turn.py`,
   `ConversationEvent`, with tests, including the cancelled-stream test.
5. **Frontend plumbing:** `ssr = false`, context, stores moved into the layout, `auth/` and
   `history/` APIs and stores, the `streamChat` request change, the `conversation` event, and
   `ChatStore.open()` with map restore (§8 state, §9.1–9.3, §10), with tests.
6. **Frontend routes and UI:** `/login`, `/register`, `/c/[id]`, the sidebar and drawer, and the
   header changes (§8 routes, §9.4–9.6). Use the Svelte MCP (`svelte-autofixer`) on every
   changed `.svelte` / `.svelte.ts` file.
7. **Docs** (§12).
8. **Checks:** both blocks of the README "Checks" section, with `TEST_DATABASE_URL` set and
   without it.
9. **Manual end-to-end** in a browser (Playwright screenshots if there is no browser):
   - logged out: ask a question → it works as before; reload → gone; the sidebar shows the
     login prompt;
   - register → logged in, empty list ("Salvestatud vestlusi veel pole.");
   - "Räägi katastriüksusest 21401:001:0123", then "Millised eraldised seal on?" → the URL
     becomes `/c/<id>` without a reload, and the chat appears under "Täna" with the first
     question as title;
   - "Uus vestlus", ask about 10501:001:0003 → a second entry at the top;
   - click the first chat → the messages, collapsed table, stand links and sources line are
     back; "Näita kaardil" → the parcel with coloured stands and the legend; click a stand link
     → the highlight;
   - ask a follow-up there ("Mis on eraldise SJ286-14 koosseis?") → the answer uses the earlier
     context, and the chat moves to the top;
   - press "Peata" mid-answer, then reload → the partial answer is kept and marked stopped;
   - browser back / forward → switch between the two chats;
   - rename (Enter saves, Escape cancels); search "10501" → only the second chat;
   - delete the open chat → back at `/`, the entry is gone;
   - stop the backend, ask → error + "Proovi uuesti"; start it again, retry → one question, one
     answer, and after a reload still only one pair;
   - narrow window: the drawer opens and closes, Escape works, choosing a chat closes it;
   - "Kustuta kõik vestlused" → confirm → empty list; "Logi välja" → the logged-out state;
     `/c/<old id>` → redirects to the login page;
   - stop Postgres (`docker compose stop db`) → anonymous chat still works and the sidebar says
     the history is unavailable.

## 14. Definition of done

- Postgres runs with `docker compose up -d db`, and the schema is created by
  `alembic upgrade head`.
- A user can register, log in and log out. Passwords are argon2-hashed, and sessions are
  HttpOnly cookies backed by the database.
- Every logged-in chat is saved, turn by turn, including stopped and failed answers. It can be
  reopened from the sidebar or by its URL, with its messages, sources lines, stand links and map
  restored, and it can be continued with the earlier context.
- Chats can be renamed, deleted one by one or all at once, and searched by title and content.
- No user can see or change another user's chats.
- Logged-out use and the app without a database work as before spec 06.
- All checks pass. `uv run pytest` still passes without any running services, and no test calls
  the real Anthropic API or the live WFS services.

## 15. Decisions to make during implementation

> If something here or elsewhere in the spec is unclear, or conflicts with the code, ask Oliver
> before guessing.

- Whether 60 chars is the right auto-title length for the sidebar width (§7.2).
- Whether the sidebar should start collapsed on `lg` for first-time users.
- Whether to keep "Uus vestlus" in both the header and the sidebar, or only in the sidebar on
  `lg`.
