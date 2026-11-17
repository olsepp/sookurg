# Spec 06 tasks

> Work breakdown of [06-chat-history.md](06-chat-history.md). Each task is small enough to do,
> test and commit on its own. "§" refers to sections of the spec. Order follows the dependencies.
> Each task's tests must pass before it counts as done; the full check list runs in T19.
> `uv run pytest` must pass without Docker after every task.

## Decisions (agreed with Oliver)

- **Accounts are in scope:** email + password, argon2id hashes, an HttpOnly session cookie
  backed by Postgres. No password reset, email verification or OAuth.
- **Postgres runs in Docker, only Postgres.** Backend and frontend keep running with uv and
  npm; containerising them is a later spec.
- **Logged-out use stays as today:** chat in memory only, lost on reload. History is saved only
  when logged in. An anonymous chat is not saved when the user logs in mid-chat.
- **The server owns saved history:** in saved mode the browser sends only the new message, and
  the server loads the context from the database and stores every turn.
- **Left sidebar** for the chat list (a drawer on narrow screens), with search, rename, delete
  and "delete all".
- **The map is restored** from the stored `map` events, without asking the registries again.
- **§15, settled in T19:** auto titles stay at 60 chars (a sidebar row shows about 30; the full
  title is in the tooltip and the tab title). The sidebar starts open on `lg` for first-time
  users. "Uus vestlus" is in the sidebar; the header shows its own only while the sidebar doesn't
  (below `lg`, collapsed, or logged out).

---

## Backend: database

### T1: Postgres in Docker and settings (§3)
- `docker-compose.yml` in the repo root with the `db` service: `postgres:18`, the `sookurg`
  user, password and database, port 5432, a `pgdata` volume, and a `pg_isready` healthcheck.
- `docker/postgres/init/01-test-db.sql` creates `sookurg_test`.
- New settings in `config.py` and `.env.example`: `DATABASE_URL`, `SESSION_TTL_DAYS`,
  `SESSION_COOKIE_SECURE`, `CONVERSATION_LIST_LIMIT`.
- Add the dependencies: `sqlalchemy[asyncio]`, `asyncpg`, `alembic`, `argon2-cffi`,
  `email-validator`.
- **Purpose:** everything after this needs a database to run against locally.
- **Tests:** settings defaults in a settings test. Manual check: `docker compose up -d db`
  becomes healthy, and both databases exist.

### T2: Engine, models and the first migration (§4) · *needs T1*
- `app/db/engine.py`: the async engine and session factory, created in `lifespan`, stored on
  `app.state` and disposed on shutdown. It must not connect at startup, so the app starts with
  Postgres down.
- `app/db/models.py`: `users`, `sessions`, `conversations` and `messages`, exactly as in the
  §4 tables, including the unique `(conversation_id, position)`, the role check, cascades and
  the `(user_id, updated_at DESC)` index.
- Alembic (async template) in `backend/alembic/` with `alembic.ini`. `env.py` reads
  `DATABASE_URL` from `Settings`. One migration creates all tables.
- **Tests:** the app starts and `/api/health` answers with an unreachable `DATABASE_URL`. A
  migration smoke test (upgrade head, downgrade base, upgrade head) runs only when
  `TEST_DATABASE_URL` is set, and is skipped with the reason "TEST_DATABASE_URL not set"
  otherwise.

### T3: Repositories, fakes and contract tests (§4, §11) · *needs T2*
- `app/db/repo.py`: the `UserRepo` and `ConversationRepo` protocols and their Postgres
  implementations. No SQL outside `app/db/`.
  - users: create, find by email, find by ID, update the password hash;
  - sessions: create, look up a valid one (an expired one is deleted when found), delete;
  - conversations:
    - create, list (newest first, with a limit), search (§6 rules, with `%`, `_` and `\`
      escaped), get with messages, rename, delete one, delete all, touch `updated_at`;
    - list and search must never select `map_events`;
  - messages: append a user message + assistant placeholder in one transaction (next
    positions, raising a typed conflict error on a unique violation), update the placeholder,
    delete the last turn (only when its answer has an `error` and is not `stopped`).
- Every lookup is scoped by `user_id`, so another user's conversation looks missing.
- A typed "database unavailable" error that routers turn into a `503` with
  "Andmebaas pole kättesaadav." and one `db_unavailable` warning log line.
- `get_user_repo` / `get_conversation_repo` dependencies in `api/deps.py`.
- `tests/fakes.py`: in-memory implementations with the same behaviour, plus a switch that makes
  every call raise "database unavailable".
- `conftest.py`: an app client fixture with the fakes injected through
  `app.dependency_overrides`.
- **Purpose:** routers and the chat depend on the protocols, so almost every test runs without
  Postgres.
- **Tests:** `tests/test_repo_contract.py`, parametrised over the fake and (when
  `TEST_DATABASE_URL` is set) Postgres, covering the cases listed in §11 "Contract tests".
  Each Postgres test runs in a rolled-back transaction.

---

## Backend: accounts

### T4: Passwords, sessions and auth dependencies (§5) · *needs T3*
- Password hashing with argon2-cffi defaults, `check_needs_rehash` on login, and a fixed dummy
  hash that is verified when the email is unknown.
- Session tokens: `secrets.token_urlsafe(32)`, store only the SHA-256, with
  `expires_at = now + SESSION_TTL_DAYS`.
- Cookie helpers set and clear `sookurg_session` with `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Max-Age` and `Secure` from settings.
- `get_current_user_optional` and `get_current_user` (401 "Palun logi sisse.").
- The `Origin` check dependency: a present `Origin` that is not the request's own origin → 403.
- **Tests:** a hash and verify round trip; the dummy verify path; an expired session → `None`;
  the cookie flags; the `Origin` check allows a missing or same origin and rejects a foreign
  one.

### T5: Auth endpoints (§5) · *needs T4*
- `api/auth.py` with `POST /api/auth/register`, `POST /api/auth/login`,
  `POST /api/auth/logout` and `GET /api/auth/me`, with the status codes and Estonian `detail`
  texts from the §5 table.
- Emails go through `EmailStr` and are stored trimmed and lower-cased; passwords are 8–128
  characters.
- `auth_register`, `auth_login` and `auth_logout` log lines with `user_id` and the status,
  never the email or the password.
- **Tests:** register (201, cookie set, 409 duplicate, 422 short password or bad email); login
  (200, the same 401 text for an unknown email and a wrong password, an email in different
  case still logs in); logout (204 with and without a session, the session row gone, the
  cookie cleared); `me` (200, 401, an expired session → 401); a database-down fake → 503.

---

## Backend: history

### T6: Conversations API (§6) · *needs T4*
- `api/conversations.py` with list (with `q`), get, rename, delete one, delete all and
  `DELETE /api/conversations/{id}/last-turn`, all behind `get_current_user`. The mutating ones
  also use the `Origin` check.
- Another user's ID → 404 "Vestlust ei leitud." on every endpoint.
- Rename: trimmed, whitespace collapsed, 1–100 chars, otherwise 422. `q`: at most 200 chars.
- Get returns `messages` without row IDs or per-message `map_events`, and a top-level
  `map_events` from the pure function `final_map_events(messages)`.
- **Tests:** each endpoint's success case; another user's ID → 404 everywhere; rename
  validation; search on title and on content; `last-turn` 204 and 409; `final_map_events`
  (a parcel switch drops the old parcel's events, a second `stand` event replaces the first,
  no events → `[]`).

### T7: Chat request shapes and history helpers (§7.1, §7.2 steps 1–2)
- `ChatRequest` accepts exactly one of two shapes, `{messages}` or `{conversation_id, message}`;
  both at once or neither → 422. `message` has the same limits as a user message today.
- Pure `make_title(message)`: whitespace collapsed, at most 60 chars cut at the last word
  boundary, plus `…` if it was cut.
- Pure `build_history(rows, message, max_messages)`: the same rules as the frontend's
  `toHistory`, trimmed to an odd length so it starts with `user`, and valid under the
  `ChatRequest` history rules.
- The anonymous path in `api/chat.py` is unchanged.
- **Purpose:** the building blocks for T8, testable without streaming.
- **Tests:** shape validation; `make_title` (short text, a cut at a word boundary, one long
  word); `build_history` (skips empty answers, keeps stopped partial answers, trims to an odd
  length, appends the new message). All existing chat tests still pass.

### T8: Saved turn (§7.2–§7.3) · *needs T3, T4, T7*
- `ConversationEvent` (`conversation`, `{id, title}`) in `agent/events.py`, with a docstring
  saying the history layer yields it, not the agent.
- `app/history/turn.py` wraps `run_turn` for the saved shape:
  - checks the session (401) and the conversation (404) before streaming;
  - creates the conversation when the ID is `null`, titled with `make_title`;
  - stores the user message + placeholder up front, and turns a conflict into 409
    "Selles vestluses on vastus juba pooleli.";
  - yields `conversation` first, then passes every `run_turn` event through unchanged, while
    collecting the text, sources, `stands_parcel`, `map` events and the last error;
  - updates the placeholder on `done`;
  - on cancellation, saves the partial answer with `stopped=true` in a `finally`, shielded so
    the write survives;
  - on a database error mid-stream, logs it and yields `error`
    "Vastust ei õnnestunud salvestada." + `done`.
- `run_turn` stays unchanged.
- Add `conversation_id` and `saved` to the chat log fields.
- **Tests (fake Anthropic client, fake WFS, fake repos):**
  - the first event is `conversation`, and a new conversation gets its title;
  - after `done`, the stored rows hold the content, sources, `stands_parcel` and `map_events`;
  - the history the fake model client received was built from the stored rows;
  - an error answer is stored with its `error`;
  - **a cancelled stream is stored with `stopped=true` and the partial text;**
  - a concurrent send → 409;
  - the saved shape without a session → 401;
  - another user's conversation → 404;
  - a logged-in user sending the anonymous shape stores nothing.

---

## Frontend: plumbing

### T9: No SSR, context and shared stores (§8 routes, §9.2)
- `src/routes/+layout.ts` with `export const ssr = false` and a comment on why.
- `lib/context.ts` with Svelte's `createContext` for the chat, history and auth stores.
- `ChatStore` is created in the root `+layout.svelte` instead of `ChatPanel.svelte`, and
  `ChatPanel` reads it from the context. Nothing else changes yet.
- **Purpose:** the stores must survive navigation between `/` and `/c/[id]` (T15).
- **Tests:** the existing tests still pass; manual check that the app behaves as before.

### T10: Auth API and `AuthStore` (§8 state) · *needs T5, T9*
- `lib/auth/api.ts`: `me`, `login`, `register` and `logout`, with an injectable `fetch`. Errors
  carry the backend's Estonian `detail`, or a generic Estonian fallback.
- `lib/auth/store.svelte.ts`: `AuthStore` with `user` and `status`
  (`unknown`/`ready`/`unavailable`), `init()`, `login`, `register` and `logout`. 401 from `me`
  means logged out; 503 or a network error means `unavailable`.
- Created in the layout and provided through the context; `init()` runs once at startup.
- **Tests:** request shapes and error mapping with a fake `fetch`; the store status for 200,
  401, 503 and a network error.

### T11: Login and register pages (§8 routes) · *needs T10*
- `/login` and `/register` as centred cards in the app's style, with the fields, labels,
  `autocomplete` values, buttons and links from §8.
- Client-side checks (an email is required, the password is 8+ chars on register), inline
  server errors with `role="alert"`, and the submit button disabled while sending.
- On success go to `/`; visiting either page while logged in redirects to `/`.
- **Tests:** a browser test for the register page: a short password shows the client-side
  error without a request; a server 409 shows its text.

### T12: Saved-mode sending (§9.3 send) · *needs T8, T10*
- `streamChat(request, signal)` takes the request body (`{messages}` or
  `{conversation_id, message}`).
- `api.ts` parses `conversation` events (`id` and `title` must be strings).
- `ChatStore`:
  - takes a constructor options object (`streamChat`, `history`, `saving`,
    `onConversation`), keeping the defaults so `new ChatStore()` still works;
  - has `conversationId`;
  - `send()` sends the saved shape while `saving()` is true and the anonymous shape (trimmed
    to `MAX_HISTORY_MESSAGES`) otherwise;
  - on the first `conversation` event, sets `conversationId` and calls `onConversation`;
  - `reset()` also clears `conversationId`.
- The layout passes `saving: () => auth.user !== null`.
- **Tests:**
  - `api.ts` sends both body shapes and parses `conversation`, skipping a malformed one;
  - the store: the first saving-mode send uses `conversation_id: null`, the next one uses the
    received ID, and `onConversation` is called once;
  - the anonymous mode is unchanged;
  - `reset()` clears the ID.

### T13: History API and `HistoryStore` (§9.1) · *needs T6, T9*
- `lib/history/api.ts`: all six calls from §9.1, with an injectable `fetch` and the same error
  convention as `auth/api.ts`.
- `lib/history/store.svelte.ts`: `HistoryStore` with `items`, `query` and `status`, plus
  `refresh` (aborting a running request), `setQuery` (250 ms debounce), `upsert`, optimistic
  `rename`/`remove`/`clear` with rollback, and `reset`.
- The pure `groupByDate(items, now)`.
- Created in the layout and provided through the context.
- **Tests:** API request shapes and errors; the `upsert` order; optimistic rename and delete
  rolled back on error; the `setQuery` debounce (fake timers); `groupByDate` day boundaries and
  empty groups left out.

### T14: Opening a saved chat, map restore and saved retry (§9.3 open/retry, §10) · *needs T12, T13*
- `ChatStore.open(id)`:
  - stops a running stream and sets `loading`;
  - loads the conversation and maps its rows to `DisplayMessage`s with fresh local IDs;
  - sets `conversationId`;
  - restores the map with `map.clear()` and then `map.apply()` for each valid event;
  - ignores a stale result, using a request token as `MapState.#loadStands` does;
  - throws a `ChatRequestError` with "Vestlust ei leitud." on 404.
- Export `toMapEvent` from `api.ts` and use it to validate the restored events.
- `retry()` in saving mode: `deleteLastTurn(conversationId)` first; if it fails, the error is
  shown on the answer and nothing is sent.
- **Tests:**
  - `open()` restores the messages, sources and `standsParcel`;
  - parcel + stands + stand events restore `cadastralId`, `stands`, `highlight` and
    `standsVisible`, while the panel stays closed;
  - an invalid map event is skipped;
  - a stale `open()` is ignored;
  - a saved retry calls `deleteLastTurn` first, and doesn't send when it fails.

---

## Frontend: routes and UI

### T15: Routes `/` and `/c/[id]` (§9.4) · *needs T14*
- `/` resets a chat that has a `conversationId` when the page mounts.
- `/c/[id]/+page.svelte`:
  - calls `chat.open(id)` in an effect on `params.id`, unless the chat already has that ID;
  - logged out → `/login`;
  - not found → `/`, with the notice "Vestlust ei leitud." in the chat area;
  - shows a loading state while `chat.loading`.
- The layout's `onConversation`:
  - calls `history.upsert`;
  - calls `goto('/c/' + id, { replaceState: true, keepFocus: true, noScroll: true })`, so
    streaming and the input focus are not disturbed.
- "Uus vestlus" → `goto('/')`.
- **Tests:** manual in T19 (the URL changes mid-stream without a reload, back and forward
  switch chats). Store-level behaviour is covered by T12/T14.

### T16: History sidebar and drawer (§9.5) · *needs T13, T15*
- `HistorySidebar.svelte`:
  - logged in: "Uus vestlus", search, the date-grouped list with the current chat marked
    (`aria-current="page"`), inline rename, inline delete confirm, the empty, loading and error
    states, the email, "Kustuta kõik vestlused" with a `<dialog>` confirm, and "Logi välja";
  - logged out: the login prompt with "Logi sisse" and "Loo konto";
  - `unavailable`: "Vestluste ajalugu pole hetkel saadaval.".
- **Layout:**
  - on `lg`, a `w-72` column left of the chat that can be collapsed, with the state remembered
    in `localStorage` (try/catch);
  - below `lg`, a slide-over drawer with a backdrop. Escape, a backdrop click or choosing a chat
    closes it, the focus moves in on open and back to the button on close, and it respects
    `prefers-reduced-motion`.
- **Wiring:**
  - logging in or registering → `history.refresh()`;
  - logging out → `auth.logout()`, `history.reset()`, `chat.reset()`, `goto('/')`;
  - deleting the open chat → `chat.reset()` + `goto('/')`.
- Run the Svelte autofixer on the new and changed components.
- **Tests (`HistorySidebar.svelte.spec.ts`, browser):** renders the groups; the current chat
  has `aria-current`; rename with Enter saves and with Escape cancels; the delete confirm; the
  logged-out state shows the login buttons and no list.

### T17: Header changes (§9.6) · *needs T16*
- A sidebar toggle button on the left of the title ("Peida vestlused" / "Näita vestlusi" on
  `lg`; it opens the drawer below `lg`), with an `aria-label`.
- On narrow screens, a "Logi sisse" link next to "Uus vestlus" when logged out.
- It must fit the spec 05 header style (spruce bar, lichen accent).

---

## Wrap-up

### T18: Docs (§12) · *after T1–T17*
- `README.md`: Docker and Alembic in "Run locally", the current state, and
  `TEST_DATABASE_URL` in "Checks".
- `backend/README.md`: the auth and conversations endpoints with curl cookie-jar examples, the
  two `POST /api/chat` shapes, the `conversation` event, and how to add a migration.
- `.env.example`: the new settings.
- `CLAUDE.md`: the DB layer, auth, `history/turn.py`, `AuthStore`/`HistoryStore`/context, the
  new commands, the fakes and `TEST_DATABASE_URL`.

### T19: Checks and manual end-to-end (§13 steps 8–9)
- Both blocks of the README "Checks" section, once with `TEST_DATABASE_URL` set and once
  without it.
- The Svelte autofixer on the changed `.svelte` / `.svelte.ts` files.
- The full manual run-through from §13 step 9, including "Peata" + reload, back and forward,
  the narrow-screen drawer, and Postgres stopped.
- Settle the §15 decisions: the title length, the sidebar's first-time state, and where
  "Uus vestlus" lives.

## Dependency overview

```
T1 ──> T2 ──> T3 ──> T4 ──> T5, T6
T7 ──┐
T3, T4 ┴──> T8
T9 ──> T10 ──> T11
T8, T10 ──> T12
T6, T9 ──> T13
T12, T13 ──> T14 ──> T15 ──> T16 ──> T17
T7 and T9 are independent of the database tasks · T18, T19 last
```
