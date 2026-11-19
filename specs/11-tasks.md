# Spec 11 tasks

> Work breakdown of [11-saved-measurements.md](11-saved-measurements.md). Each task is small
> enough to do, test and commit on its own. "§" refers to sections of the spec. Order follows
> the dependencies: backend first (T1–T3), then the frontend (T4–T7). Each task's tests must
> pass before it counts as done; the full check list runs in T8.

## How to work

- Read `CLAUDE.md` and spec 11 first. Backend: `app/db/models.py`, `app/db/repo.py` (the
  `ConversationRepo` protocol and `PgConversationRepo`, especially `get_conversation`),
  `tests/fakes.py`, `tests/test_repo_contract.py`, `app/history/rules.py`
  (`final_map_events`, `stays_in_scope`), `app/api/conversations.py`. Frontend:
  `lib/chat/store.svelte.ts` (`open`, `#clear`, `send`), `lib/history/api.ts`,
  `lib/map/state.svelte.ts` (the measuring part) and `lib/map/measure.ts` (`makeArea`,
  `makeBorderArea`, `AreaBorder`).
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Store measurements with the conversation (spec 11 T1)". Don't
  push. After each task, mark it done in this file with a short note (as `10-tasks.md` does)
  and commit that too.
- Before committing:
  - backend tasks: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
    (from `backend/`). The DB layer changes, so also run the tests with `TEST_DATABASE_URL`
    against the local Postgres (`docker compose up -d db`, `uv run alembic upgrade head`).
  - frontend tasks: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
    Svelte MCP (`svelte-autofixer`) on Svelte files.
- The open questions (spec §9) have defaults; follow them, don't stop for them.
- Stop and ask Oliver only if something in the spec can't work as written (e.g. coordinates
  don't round-trip exactly through JSONB, §4.1).

## Decisions (agreed with Oliver)

- **Stored in the database**, with the conversation, so measurements survive a chat switch, a
  reload and another device. The local Postgres is used for development and the Postgres test
  variants.
- **Saved chats only:** anonymous chats stay as they are.
- **Tied to the scope:** a scope switch still drops them, and they come back only in the scope
  they were measured in (§4.3).

---

## Backend

### T1: The column and the repo (§5.1, §5.2) · *needs nothing* · ✅ done (`1fdabdc`)
> Migration `bed367873ff2` only adds the column. `get_conversation` reads it in the same
> query as the summary; list and search still use the summary columns, so their records have
> no `measurements` at all. The fake stores a deep copy, as a database would. The
> many-digit coordinates come back equal through Postgres JSONB too. 3 new contract tests
> (×2 with Postgres).
- `db/models.py`: `Conversation.measurements` (`JSONB`, nullable). A migration with `uv run
  alembic revision --autogenerate -m "add conversations.measurements"`. Check the generated
  file: it should only add the column.
- `db/repo.py`:
  - `Conversation` (the record) gets `measurements: dict | None = None`;
  - `get_conversation` selects it, with `map_events=False` too; `list_conversations` and
    search don't;
  - `ConversationRepo.set_measurements(user_id, conversation_id, measurements) -> bool`, in
    the protocol and `PgConversationRepo`, scoped by `user_id` like the others. It doesn't
    change `updated_at`.
- `tests/fakes.py`: the same in `FakeDb` (including `down`).
- **Tests (`test_repo_contract.py`, fakes and Postgres):** set and read back; overwrite; set
  `None`; another user's or a missing conversation → False and nothing changes; `updated_at`
  unchanged; a list or search result doesn't carry it; coordinates with many digits (e.g.
  `24.123456789012345`, `2728551.2345678901`) come back equal.

### T2: Validation and the final scope (§4.1–4.3) · *needs nothing* · ✅ done (`a2da7a0`)
> `Measurements.stored()` gives the object back as received (`from` is aliased). JSON
> integers count as numbers; booleans and strings don't. Not in the spec: an outline `key`
> must be 1–200 chars, and a scope must have something after its prefix (`ky:` alone is
> refused). The line cap is named `MAX_LINES` here (mirrors `MAX_MEASUREMENTS`). 61 new
> validation tests, 4 for `final_scope`.
- `history/measurements.py` (new): Pydantic models for §4.1 (`version: Literal[1]`, `scope`,
  `lines`, `areas` as ordinary or border areas). Use the limits of §4.2 as named constants
  that mirror the frontend's `MAX_MEASUREMENTS` and `MAX_AREAS`, with a comment saying so.
  Finite numbers only. `edge` below the ring's edge count, `fraction` in `[0, 1)`, the
  scope's prefix known. Strict: extra keys refused.
- `config.py`: `measurements_max_bytes` (default 2 MB).
- `history/rules.py`: `final_scope(messages) -> str | None`. `final_map_events` and it share
  the scope walk, so the two can't drift apart.
- **Tests:** a valid unit-scope and kinnistu-scope object; each limit just inside and just
  outside; `NaN` / `Infinity`; a bad `direction`, `edge`, `fraction`, version or scope;
  extra keys. `final_scope`: no events → None; one scope; a switch; a stand highlight inside
  a kinnistu keeps the kinnistu scope.

### T3: The endpoint and the detail field (§5.2) · *needs T1, T2* · ✅ done (`284a72c`)
> The body is read as a stream and refused as soon as it passes the limit. It is validated
> before the conversation is looked up, so a bad body for a missing chat is 422, not 404.
> The `PUT` joined the existing 401/403/404-everywhere tests; 18 new API tests (a 2 MB
> default-limit test among them).
- `api/conversations.py`:
  - `PUT /{conversation_id}/measurements` with `check_origin`, needing a session. Read the
    raw body and refuse it over `measurements_max_bytes` before parsing. Validate it with
    T2's models; refuse with `422 "Mõõtmised on vigased."` (a parse error too, not FastAPI's
    default detail). Empty `lines` and `areas` → store `None`. `204`, or `404 "Vestlust ei
    leitud."`.
  - `ConversationDetail.measurements`: the stored object when its `scope` equals
    `final_scope(found.messages)`, else `null`.
- **Tests (`api` client with `FakeDb`):** `PUT` then `GET` returns it; the empty set → `null`;
  404 for missing, foreign and malformed ids; 422 for a bad body and an oversize one; 403 for
  a foreign `Origin`; 401 without a session; 503 with `FakeDb.down`. The scope check: stored
  for `ky:A`, the last answer's map events switch to `ky:B` → `null`. `updated_at` and the
  list order are unchanged after a `PUT`.

## Frontend

### T4: `saved.ts` (§4.1, §6.1) · *needs nothing* · ✅ done (`bb917f7`)
> A border area is checked by closing its drawn line along the stored ring again
> (`closeAlong`) and keeping it only if the side going its stored `direction` is valid, the
> same test as when it was made or dragged. Also refused, not in the spec: an open ring, a
> ring of fewer than 3 corners, an empty name. The caps keep the oldest entries, counted
> after bad ones are dropped. The round trip includes a border area whose end was dragged
> along the ring. 35 new tests.
- `lib/map/saved.ts` (new):
  - `SavedMeasurements`, the §4.1 type;
  - `toSaved(scope, measurements, areas)`: lines as `from`/`to`; ordinary areas as `points`;
    border areas as `drawn` (the first `border.drawn` points) plus `border` without `drawn`;
  - `fromSaved(raw: unknown)`: parses defensively. Null for a wrong shape or version. Drops a
    bad entry and keeps the rest. Rebuilds lines with `distanceMeters`, ordinary areas with
    `makeArea` (dropped if `selfCrosses`) and border areas with `makeBorderArea` (dropped if
    the rebuilt shape crosses itself). Caps at `MAX_MEASUREMENTS` / `MAX_AREAS`. Signature
    as in spec §6.1: `fromSaved(raw, nextId)` → `{ measurements, areas } | null`.
- **Tests (node):** a round trip through `JSON.stringify`/`parse` rebuilds the same `meters`,
  `sides`, `squareMeters` and border-area `points`; bad entries are dropped one at a time
  (non-finite, too few points, a crossing area, a bad border position); version 2 → null; not
  an object → null; over the caps → cut.

### T5: Saving and restoring in `MapState` (§6.1, §6.4) · *needs T4* · ✅ done (`6f73121`)
> Lines and areas now share one id counter (`#nextId`), so `fromSaved` gets a single
> `nextId` as in the spec. Not in the spec: a ✕ for an id that is gone calls nothing.
> `restoreMeasurements` also does nothing without a scope or for a set `fromSaved` refuses;
> it leaves a line or area being drawn as it is. `measurementsSaveError` is only a field
> here; the chat store sets and clears it (T6). 13 new tests.
- `state.svelte.ts`:
  - a fourth constructor argument `onMeasurementsChange` (default: nothing), called after the
    user actions listed in §6.1 and nothing else;
  - split `clearMeasurements` into a private `#dropMeasurements()` (used by `#startScope`) and
    the public method (the user's "Eemalda kõik"; calls the callback only if anything was
    there);
  - `endDrag` calls it only when it returns true after a move, for a handle of kind `line`,
    `area` or `border` (`PointHandle` in `measure.ts`); never for `start` or `drawing`, a drop
    without a move, or a refused move;
  - `savedMeasurements()`, `restoreMeasurements(raw)` (only in the same scope; doesn't touch
    `fitTarget`, `unseen` or the tool) and `measurementsSaveError`.
- **Tests (`state.spec.ts`):** the callback fires once for each action in §6.1 and never for
  starting a line, a drawing point, `apply`, `clear`, a scope switch, `restoreMeasurements` or
  a refused drag. `restoreMeasurements` in the same scope shows them; in another scope it does
  nothing. A restored border area's end still slides along its ring (`startDrag`/`dragTo`/
  `endDrag`). Restoring leaves `unseen` and `fitTarget` alone.

### T6: Saving in `ChatStore` (§6.2–6.4) · *needs T3, T5* · ✅ done (`5fc7894`)
> The queue is two plain maps and a set per conversation id (waiting set, in flight); a
> failed or ignored save moves on to the waiting one. The error is set or cleared only while
> that conversation is open; 404 and 401 neither set nor clear it. The error text is
> exported as `MSG_MEASUREMENTS_NOT_SAVED`. The `history` option's type is now
> `ChatHistoryApi`. A scope switch while replaying in `open()` saves nothing, since the
> check sits only in `send()`. In practice a stored entry is never null (there is always a
> scope while something can be measured), so `has()` and `??` behave the same today; `has()`
> is kept as the spec says. 14 new tests.
- `history/api.ts`: `saveMeasurements(id, body)` (`PUT`), and `measurements: unknown` on
  `Conversation`.
- `chat/store.svelte.ts`:
  - create `MapState` with the callback; `#saveMeasurements()` only in saved mode with a
    `conversationId`;
  - the save queue per conversation id: one `PUT` in flight; a newer set replaces a waiting
    one; it keeps running after another chat is opened;
  - `#latestMeasurements` per id; `open(id)` restores from it when `has(id)` (an empty or
    null entry wins too, so not `??`), else from the server's field, after replaying
    `map_events`;
  - the `history` option's type gains `saveMeasurements`; give the existing test fakes a
    no-op one;
  - in `send()`, a live scope switch that dropped finished measurements saves the empty set;
  - errors: set `map.measurementsSaveError` (only while that conversation is still open),
    clear it on the next success, on `open()` and `reset()`; ignore 404 and 401.
- **Tests (`store.spec.ts`, fake history API):** measure → open B → open A shows them; a `PUT`
  still in flight when A is reopened → the latest set shows anyway; a burst of changes → at
  most two `PUT`s, the last with the final set; a failed `PUT` sets the error and the next
  success clears it; 404 sets no error; an anonymous chat never saves; a live scope switch
  saves the empty set; replaying a reopened chat saves nothing; a fresh store (a reload) uses
  the server's `measurements`; "Eemalda kõik", open B, open A while that `PUT` is still in
  flight → A shows nothing (the empty entry wins over the server's older copy).

### T7: The error line in the panel (§6.4) · *needs T5* · ✅ done (`c78c566`)
> Not in the spec: the "Mõõtmine" box also shows while there is only the error, since a
> failed "Eemalda kõik" in the select tool leaves nothing else in it. The Svelte MCP wasn't
> loaded in this session; `svelte-autofixer` was run through its CLI
> (`npx @sveltejs/mcp svelte-autofixer`): no issues. 1 new test.
- `MapPanel.svelte`: `map.measurementsSaveError` in red at the bottom of the "Mõõtmine" box,
  styled like the refused-crossing text, `aria-live="polite"`.
- **Tests (`MapPanel.svelte.spec.ts`):** shown when set, gone when cleared.

## Finish

### T8: Docs and checks (§8) · ✅ done (`8c14de1`)
> CLAUDE.md got its own "Saved measurements" paragraph after "Saved chats", rather than more
> sentences in it. Not in the task: `MEASUREMENTS_MAX_BYTES` added to `backend/.env.example`.
> "How to add a migration" is unchanged. Checks: backend 756 passed, 18 skipped; with
> `TEST_DATABASE_URL` 774 passed; ruff clean. Frontend 396 passed, lint and svelte-check
> clean. Manual run (Oliver): every step below as expected, including the drag followed
> straight away by opening another chat.
- CLAUDE.md:
  - "Saved chats": `conversations.measurements`, `PUT /api/conversations/{id}/measurements`,
    restored only in the scope they were measured in, and the latest set in the page wins;
  - "Database": list and search never select `measurements`;
  - "Cross-app constants": `MAX_MEASUREMENTS` / `MAX_AREAS` mirrored in
    `history/measurements.py`.
- Backend README, "Accounts and saved chats": the endpoint and its responses. Mention the
  migration in "How to add a migration" only if something there changed.
- Run both blocks of the README "Checks" section, with and without `TEST_DATABASE_URL` (the
  DB layer changed), and note the counts here.
- Manual run in the browser (`npm run dev` with the backend and the local Postgres, logged
  in), and note the outcome here; if it can't run, write "*pending*":
  - in a saved chat, measure two lines, an ordinary area and a border area; open another chat
    and come back: all there, with the same numbers;
  - reload the page: still there;
  - drag a point, open another chat at once, come back: the moved point;
  - ask about another unit in that chat: gone; reopen the chat: still gone;
  - an anonymous chat (logged out): nothing is saved (no `PUT` in the network tab);
  - stop the backend and measure: "Mõõtmisi ei õnnestunud salvestada." appears; start it
    and measure again: the line goes away.
