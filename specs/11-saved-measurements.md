# Spec 11: Measurements that stay with the chat

> Eleventh step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 06](06-chat-history.md) (saved chats) and [spec 10](10-snapping-and-border-areas.md)
> (border areas). The measuring tools themselves have no spec (commits 7f04b07, 4c0ed5d).
> Goal: the lines and areas a user measured in a saved chat are still there when they come back
> to it: after opening another chat, after a reload, on another device.

## 1. Goal

Oliver opens his saved chat about 21401:001:0123. He measures two lines and cuts stand 14
into two sides, keeping the northern one as an area. He opens yesterday's chat in the sidebar
to check something, then comes back. The map shows the unit, its stands, the two lines and
the area, with the same lengths and the same "≈ 1,24 ha". The next day, on his phone, the same
chat shows them too. When he asks about another unit in that chat, the map switches to that
unit and the measurements are gone, as today; coming back to the chat later doesn't bring
them back.

## 2. Today

- Measurements live only in `MapState` (`measurements`, `areas`). `ChatStore.open()` and
  `reset()` call `#clear()` → `map.clear()` → `#startScope(null)` → `clearMeasurements()`.
  So any chat switch drops them, and nothing stores them.
- A reopened chat gets its map from `GET /api/conversations/{id}` → `map_events`
  (`history/rules.py:final_map_events`), replayed through `MapState.apply()`. That's the map
  data only. Measurements aren't map events and aren't stored anywhere.
- A scope switch drops the measurements (`#startScope`). That rule stays.

## 3. Scope

### In
- Saved chats (`#mode === 'saved'`, a `conversationId`): the finished lines and areas,
  ordinary and border areas, are stored with the conversation and restored when it is opened.
- They're tied to the map scope they were measured in. They come back only while the reopened
  chat's final scope is that scope (§4.3).
- A short error line when saving fails (§6.4).

### Out
- **Anonymous chats:** unchanged. They can't be returned to (no URL, not stored), so there is
  nothing to restore.
- **Work in progress:** the line being drawn (`measureStart`), the area being drawn
  (`areaPoints`), a side being chosen (`areaChoice`) and a drag are dropped on leaving, as
  today.
- **Panel settings:** the tool, the m / ha / km switch (`measureUnit`) and "Haaku piiridele"
  (`snapping`). The last two are already kept while the page is open; they aren't stored.
- **The model:** the bot never sees measurements, as today.
- Measurements of earlier scopes, history of edits, export.

## 4. What is stored

### 4.1 Shape
One JSON object per conversation, or nothing:

```json
{
  "version": 1,
  "scope": "ky:21401:001:0123",
  "lines": [{ "from": [24.51, 58.06], "to": [24.52, 58.07] }],
  "areas": [
    { "points": [[24.51, 58.06], [24.52, 58.06], [24.52, 58.07]] },
    {
      "drawn": [[24.51, 58.06], [24.515, 58.065], [24.52, 58.06]],
      "border": {
        "name": "eraldis 14",
        "ring": [[2728551.2, 7962913.4], "…", [2728551.2, 7962913.4]],
        "direction": "forward",
        "start": { "key": "stand:21401:001:0123/14#0.0", "edge": 3, "fraction": 0.42 },
        "end": { "key": "stand:21401:001:0123/14#0.0", "edge": 11, "fraction": 0.07 }
      }
    }
  ]
}
```

- `lines`: `from` and `to` of each `Measurement`, `[lon, lat]`, oldest first.
- `areas`, oldest first: an **ordinary area** has `points` (its corners, `[lon, lat]`). A
  **border area** has `drawn` (the drawn points only, the first `border.drawn` of its
  `points`) and `border`: `AreaBorder` without `drawn`. The ring stays in view coordinates
  (EPSG:3857), as in memory.
- **Not stored:** `id`, `meters`, `sides`, `squareMeters` and a border area's full `points`.
  They're rebuilt on restore with `distanceMeters`, `makeArea` and `makeBorderArea`, so a
  stored value can't disagree with the geometry. New `id`s are given on restore.
- Coordinates go through JSON and JSONB unchanged (JS prints the shortest round-trip form;
  JSONB keeps it as `numeric`). So `drawn`, the ring and the `BorderPosition`s still fit each
  other exactly after the round trip. A test checks this (§8).
- `version: 1` so the shape can change later. An unknown version restores nothing.

### 4.2 Limits
The backend refuses anything outside these limits (§5.2); the frontend never produces it:

| What | Limit | Note |
| --- | --- | --- |
| lines | ≤ 5 | `MAX_MEASUREMENTS`; keep in step |
| areas | ≤ 3 | `MAX_AREAS`; keep in step |
| `points` / `drawn` per area | 3–1000 / 2–1000 | drawing has no cap today; 1000 is far above real use |
| `ring` corners | 4–20 000 | a kinnistu boundary can have thousands |
| `name` | 1–200 chars | |
| request body | ≤ 2 MB | setting `measurements_max_bytes` |

Add the two `MAX_*` pairs to the "Cross-app constants" list in CLAUDE.md.

### 4.3 Which scope they belong to
- `scope` is `MapState.scope` when they were saved. Measurements only exist within one scope,
  because a scope switch drops them.
- On restore they're shown only if `scope` equals the scope of the replayed map. The backend
  checks this with the final scope of `final_map_events` (a new pure `final_scope(messages)`
  in `rules.py`, sharing its loop). Otherwise it returns `measurements: null`. The frontend
  checks again against `MapState.scope` after the replay.
- When a **live** answer switches the scope, the frontend saves the empty set (§6.3). The
  scope check covers the case where that save never arrived.

## 5. Backend

### 5.1 Database
- New column `conversations.measurements JSONB NULL` (NULL: none), with an Alembic migration.
  It goes on `conversations`, not `messages`: measurements belong to the chat, not to an
  answer.
- `list_conversations` and search never select it (like `messages.map_events`).

### 5.2 Repo and API
- `ConversationRepo.set_measurements(user_id, conversation_id, measurements: dict | None) ->
  bool`: False when the conversation is missing or belongs to another user. It does **not**
  change `updated_at`, so measuring doesn't move the chat to the top of the sidebar. `FakeDb`
  gets the same behaviour, and `test_repo_contract.py` gets the cases.
- `Conversation` (the record) gets `measurements: dict | None`. `get_conversation` selects it,
  with `map_events=False` too (it's small next to the map).
- `PUT /api/conversations/{id}/measurements` with `check_origin`, needing a session:
  - body: the object of §4.1. `lines` and `areas` both empty → stored as NULL.
  - validated with Pydantic models: shape, types, `version == 1`, finite numbers only,
    coordinate pairs, `direction` in `forward | backward`, `edge` a non-negative int below the
    ring's edge count, `fraction` in `[0, 1)`, the limits of §4.2. The scope must parse with
    the scope prefixes (`ky:`, `kinnistu:`, `otsing:`). The backend doesn't check the geometry
    itself (crossings, areas); the frontend does that on restore.
  - `204`; `404 "Vestlust ei leitud."` (missing, another user's, malformed id); `422
    "Mõõtmised on vigased."` (also for a body over the size limit); `401` / `403` / `503` as
    the other endpoints.
- `GET /api/conversations/{id}`: new field `measurements` (the stored object or `null`, after
  the scope check of §4.3).
- `delete_last_turn` ("Proovi uuesti") leaves the measurements alone. If the removed turn had
  switched the scope, the scope check handles it.

## 6. Frontend

### 6.1 Saving and restoring in `MapState`
A new module `lib/map/saved.ts` holds the pure parts, tested in node:
- `toSaved(scope, measurements, areas): SavedMeasurements`: §4.1 from the state.
- `fromSaved(raw: unknown, nextId: () => number): { measurements: Measurement[]; areas:
  AreaMeasurement[] } | null`: `nextId` gives the new `id`s (`MapState` passes its own
  counters, so ids stay unique). Parses defensively. It returns null for a wrong shape or version. It drops a single bad
  entry and keeps the rest: non-finite coordinates, an ordinary area that `selfCrosses`, or a
  border area whose rebuilt side isn't valid. It keeps at most `MAX_MEASUREMENTS` lines and
  `MAX_AREAS` areas.

`MapState` gets:
- a fourth constructor argument `onMeasurementsChange: () => void` (default: nothing). It is
  called after a **user action** changed the finished lines or areas: a line finished
  (`addMeasurePoint`'s second click), `closeArea`, `chooseSide`, an `endDrag` that was taken
  (returns true after a move) for a handle of kind `line`, `area` or `border` (not `start` or
  `drawing`: those are work in progress), `removeMeasurement`, `removeArea`, and
  "Eemalda kõik" (`clearMeasurements`, when called by the user, only if anything was there).
  It is never called by `apply()`, `clear()`, `#startScope` or `restoreMeasurements`. So
  replaying a chat never saves.
- `savedMeasurements(): SavedMeasurements | null`: null without a scope.
- `restoreMeasurements(raw: unknown): void`: does nothing unless `raw.scope === this.scope`.
  It replaces `measurements` and `areas` with `fromSaved`'s result. It doesn't touch
  `fitTarget`, `unseen` or the tool.

To keep `clearMeasurements` usable from `#startScope` without the callback, split it: a
private `#dropMeasurements()` that `#startScope` uses, and the public method, which calls it
and then the callback.

### 6.2 Saving in `ChatStore`
- `ChatStore` creates `MapState` with `onMeasurementsChange: () => this.#saveMeasurements()`.
- `#saveMeasurements()`: only in saved mode with a `conversationId`. It records the latest
  set for that conversation and hands it to the save queue.
- **Save queue**, per conversation id: at most one `PUT` in flight. A newer set waiting while
  one is in flight replaces any older waiting one, and goes out when the flight ends. So the
  server ends up with the last set, and a burst of drags sends at most two requests. The
  queue keeps going after the user opens another chat; the requests carry their own id.
- **The latest set wins in this page.** `ChatStore` keeps the last set it saved, or tried to
  save, per conversation id (`#latestMeasurements: Map<string, SavedMeasurements | null>`).
  `open(id)` restores from it when it has an entry, else from the server's `measurements`.
  This covers coming back before the `PUT` has landed, and a failed save, without waiting on
  the network. A reload uses the server's copy.
- `open(id)`: after replaying `map_events`, restore from `#latestMeasurements.get(id)` if
  `#latestMeasurements.has(id)`, else from the server's field. Check with `has()`, not `??`:
  an entry that is the empty set or `null` (the user removed everything) must win over an
  older server copy.
- `history/api.ts`: `saveMeasurements(id, body)` (`PUT`), and `measurements: unknown` on
  `Conversation`. `ChatStore`'s `history` option type includes `saveMeasurements`; the
  existing test fakes that pass `history` get a no-op one.

### 6.3 Scope switches
In `send()`, when `map.apply(event)` switches the scope (`map.scope` differs before and
after) and the map held finished lines or areas before, call `#saveMeasurements()`. This
saves the empty set, which stores NULL. A scope switch during `open()`'s replay saves nothing
(§6.1).

### 6.4 Errors
- `MapState.measurementsSaveError: string | null`, set by `ChatStore`. A failed `PUT` sets
  it to "Mõõtmisi ei õnnestunud salvestada." The next successful save clears it, and so do
  opening another chat and `reset()`. The panel shows it in red at the bottom of the
  "Mõõtmine" box, like the refused-crossing text.
- `404` (the chat was deleted meanwhile) is ignored, and so is `401` (logged out; the page
  navigates by itself).
- No automatic retry: the next change saves the whole set again.

## 7. Code

| Where | What |
| --- | --- |
| `backend/app/db/models.py` + migration | `conversations.measurements` |
| `backend/app/db/repo.py`, `tests/fakes.py` | `set_measurements`, `Conversation.measurements` |
| `backend/app/history/rules.py` | `final_scope()` |
| `backend/app/history/measurements.py` (new) | Pydantic models and limits of §4 |
| `backend/app/api/conversations.py` | `PUT …/measurements`, `measurements` in the detail |
| `backend/app/config.py` | `measurements_max_bytes` |
| `frontend/src/lib/map/saved.ts` (new) | `SavedMeasurements`, `toSaved`, `fromSaved` |
| `frontend/src/lib/map/state.svelte.ts` | callback, `savedMeasurements`, `restoreMeasurements`, `measurementsSaveError` |
| `frontend/src/lib/chat/store.svelte.ts` | save queue, latest sets, restore in `open()`, scope switch |
| `frontend/src/lib/history/api.ts` | `saveMeasurements`, the field |
| `frontend/src/lib/components/MapPanel.svelte` | the error line |

## 8. Tests and docs

- **Backend:**
  - `test_repo_contract.py` (fakes and Postgres): set, overwrite, NULL, another user's →
    False, `updated_at` unchanged, list and search without the column.
  - API tests: `PUT` 204 then `GET` returns it; empty → `null`; 404 for missing, foreign and
    malformed ids; 422 for each limit, a non-finite number, a bad `direction` or `edge`,
    `version: 2`, and an oversize body; 403 for a foreign `Origin`; 401 without a session.
  - The scope check: measurements for `ky:A`, the last turn switched to `ky:B` → `null`. A
    stand highlight that stays in the kinnistu scope → returned.
  - Coordinates round-trip exactly (fakes; Postgres with `TEST_DATABASE_URL`).
- **`saved.spec.ts`:** `toSaved` → `fromSaved` rebuilds the same lengths and areas, border
  areas included. Bad entries are dropped one by one, an unknown version gives null, and the
  caps are applied.
- **`state.spec.ts`:** the callback fires for each user action in §6.1 and never for `apply`,
  `clear`, a scope switch or `restoreMeasurements`. Restoring in another scope does nothing.
  A restored border area's end still slides along its ring.
- **`store.spec.ts`** (fake history API): measure → open B → open A shows them without a
  `GET` race; a slow `PUT` then a reopen shows the latest set; a burst sends at most two
  `PUT`s, the last with the final set; a failed `PUT` sets the error, and the next success
  clears it; an anonymous chat never calls `saveMeasurements`; a live scope switch saves the
  empty set; a reopened chat's replay saves nothing.
- **`MapPanel.svelte.spec.ts`:** the error line.
- **Docs:** CLAUDE.md "Saved chats" (the column, the endpoint, the scope rule, the latest-set
  rule) and the cross-app constants. Backend README "Accounts and saved chats": the
  endpoint.
- **Manual run:** in a saved chat, measure lines, an ordinary area and a border area. Open
  another chat and come back: all there, with the same numbers. Reload: still there. Ask
  about another unit: gone; reopen: still gone. Stop the backend, measure: the error line
  appears.

## 9. Open questions

Each has a default the implementation follows.

1. **Where to store:** the database (agreed with Oliver). Keeping them only in memory per
   conversation id would need no backend change, but would lose them on reload and wouldn't
   reach other devices, while the rest of a saved chat does.
2. **`updated_at`:** unchanged by measuring (default). Otherwise each drag would reorder the
   sidebar.
3. **Work in progress** (a line or area being drawn when the user leaves): dropped (default).
   Storing it would also mean storing the side choice and its options.
4. **Measurements of earlier scopes:** dropped, as today (default). Keeping one set per scope
   would bring them back when the chat returns to a unit, but the map rule today is "a scope
   switch drops everything of the old one".
