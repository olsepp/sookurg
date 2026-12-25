# Spec 16 tasks

> Work breakdown of [16-phone-map-controls.md](16-phone-map-controls.md). Each task is small
> enough to do, test and commit on its own. "§" refers to sections of the spec; "screen N"
> to the [visual draft](https://claude.ai/artifact/KT7aPntBusdp3NH3TpjY5P). Order follows the
> dependencies: the drag fix first (T1: small, the cause is known, useful by itself), then the
> other changes on every screen size (T2–T4), the refactor that lets the phone and desktop
> share the box (T5), the phone layout itself (T6–T9), and the docs and full check (T10). Each task's
> tests must pass before it counts as done. The full check list runs in T10.

## How to work

- Read `CLAUDE.md` and spec 16 first, then what it builds on:
  - spec 15 §6–§8 (GPS mode, laying down points, the lock, the position on the map);
  - spec 12 §5 (the distance button's menu), spec 10 §6 (the side choice of a border area).
- Frontend only, no backend change: `components/MapPanel.svelte` (the "Mõõtmine" part of
  the top-left box, `TOOLS`, `LINE_TOOLS`, the distance menu, the recording banner, the
  zoom and "Minu asukoht" buttons, `createMap`, `centreOnFix`, the `PointerInteraction`,
  `stopFollowing`, `onkeydown`), `components/GpsControls.svelte`, `lib/map/state.svelte.ts`
  (`setTool`, `gpsMode`, `gpsTrack`, `startTrack`, `recording`, `toolSwitch`,
  `borderQuestion`, `areaChoice`), `routes/(chat)/+layout.svelte` (its `MediaQuery`), and the
  tests next to them (`MapPanel.svelte.spec.ts` already sets the viewport with
  `page.viewport`).
- Work on `main`, no feature branch. One commit per task (or a few small tasks together),
  the message naming them, e.g. "GPS-rada in the distance menu (spec 16 T3)". Don't push.
  After each task, mark it done in this file with a short note (as `15-tasks.md` does) and
  commit that too.
- Before committing: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
  Svelte MCP (`svelte-autofixer`) on Svelte files; if it isn't loaded, run its CLI:
  `npx @sveltejs/mcp svelte-autofixer <file>`.
- Phone layout = narrower than 64rem (`!wide`). Test it at 390 × 844 and the wide layout at
  1200 × 800. **The wide layout must not change** except for T1–T4: today's
  `MapPanel` tests keep passing with only what those tasks change updated.
- No test needs a real GPS or phone: fake `navigator.geolocation` as the spec 15 tests do.
  Touch: dispatched `pointer` events with `pointerType: 'touch'` are enough for our own
  handlers. They skip the browser's own gestures (`touch-action`, `pointercancel`), so T10
  checks those with real touch input: a Playwright context with `hasTouch` and `isMobile`, and
  `Input.dispatchTouchEvent` through a CDP session.
- The open questions (spec §12) that still have defaults: follow them; don't stop for them.
- Stop and ask the user only if something in the spec can't work as written.

## Decisions (agreed 2026-12-22)

- **On a phone the top-left box is gone completely**, for every tool, GPS or not: the
  measuring part becomes the bottom bar, basemap and layers go behind "Kihid".
- **The bar has three states:** bar (one row), sheet (the whole box, at most half the map),
  pill (hidden, bottom right in the tool bar's row). A question opens the sheet; one that
  needs an answer can't be hidden, a start question can.
- **It should be obvious whether a track records, and a recording track must be finished**
  (user, 2026-12-23): three different looks (not started, recording, paused); only "Lõpeta" or
  a confirmed "Katkesta" ends it; GPS can't be turned off meanwhile (§5.9).
- **Drag bug:** the map drags only while it has the focus (§9.1, found 2026-12-23).
- **Recording bar:** "● 214 m / Salvestan · ±6 m", Lisa punkt, a pause icon, Lõpeta, ⌃. "Katkesta" only
  in the sheet. The separate banner goes away on a phone.
- **Starting a track:** a "GPS-rada" row in the distance menu sets the multi-point line,
  GPS and track mode in one tap; a big red "● Alusta" starts recording. On every screen
  size.
- **Short labels:** one or two words per button; explanations in titles or the status line.
- **Zoom buttons hidden** on a phone (pinch).
- **Desktop unchanged** apart from the drag fix, the start of a track, the recording lock and
  the shorter labels.
- **The rest of the phone layout** (chat, sidebar, "Kus ma olen?" box, popups) and the PWA
  are separate later specs.

---

### T1: The map drags without the focus (§9) · *needs nothing* · ✅ done
- `MapPanel.svelte` `createMap`: `interactions: defaultInteractions({ onFocusOnly: false })`
  (`ol/interaction/defaults`), with a comment saying why: our `tabindex="-1"` makes
  OpenLayers' own defaults wait for the focus. Keep the `tabindex` and the point-moving
  interaction added after it.
- **Tests** (`MapPanel.svelte.spec.ts`): with the focus on ✕, a one-finger drag
  (`pointerType: 'touch'`) moves the map, and still does after a click on "Ortofoto"; the
  wheel zooms without the focus; a drag that starts on a line point moves the point, not the
  map. The first two must fail without the fix.
- Tell the user it can be tried on the phone already (`DEV_HTTPS=1`), before the rest.
- **Done 2026-12-23.** Checked in the running app at 390 × 844 with real touch input (DevTools
  protocol): every drag moves the map, whatever has the focus, also after a tap on "Ortofoto".
  The drag and wheel tests fail without the fix. The user confirmed on 2026-12-23 that dragging
  works on their phone. Pinch is T10.

### T2: Short labels (§5.8) · *needs nothing* · ✅ done
- Rename on every screen size: "Lisa punkt siia" → "Lisa punkt", "Jätka joonistamist" →
  "Jätka", "Oota, kuni asukoht on piisavalt täpne." → "Ootan täpset asukohta.", "Oota,
  kuni vastus on valmis." → "Ootan vastust.". Titles that repeat the old words too.
- The track's "Alusta" becomes "● Alusta" in T3, not here.
- **Tests:** update the tests that look for the old labels; nothing else changes.
- **Done 2026-12-23**, together with T3.

### T3: "GPS-rada" and the start button (§5.7) · *needs T2* · ✅ done
- `MapState.startTrackMode()`: `setTool('path')`, `gpsMode = true`, `gpsTrack = true`, and
  `lineTool` becomes `'path'`. Does nothing while `recording` (the track is already in track
  mode; it mustn't be dropped, spec 15 §7.4). `chooseLineTool('path')` ("Murdjoon") sets
  `gpsTrack = false`, except while `recording`; otherwise "Murdjoon" couldn't be picked again.
- `MapPanel.svelte`: a third row in the distance menu under "Murdjoon": "GPS-rada", hint
  "Kõnni joon läbi", a walking-route icon (screen 1). Shown when `gps.supported`; disabled
  with `MSG_INSECURE` as its title when `!gps.secure`. Picking it calls
  `startTrackMode()` and, from the tap, `gps.want('measure', true)` and
  `gps.want('map', true)`. The check mark is on this row while
  `tool === 'path' && gpsMode && gpsTrack`, else on `lineTool`'s row; the arrow keys move
  through three rows. Picking the row, and "● Alusta", turn following on and centre on the fix
  (as "Minu asukoht"). After a refusal, picking the row asks for the permission again.
- `GpsControls.svelte`: in track mode before recording, "● Alusta" is the main button (red,
  48 px, full width), in place of "Lisa punkt"; while disabled, a short line under it says
  why (all the reasons of §5.7: no permission, no position, waiting for a good fix, an answer
  streaming, the list full), also its title. While recording,
  "Lisa punkt" comes back under "Peata" / "Jätka". The GPS toggle's title becomes "Punktid
  asukohast"; its label stays "GPS". The hint before recording: "Rada pole alustatud. Vajuta
  „Alusta“ ja kõnni."
- **Tests:** `state.svelte.spec.ts`: `startTrackMode()` sets the three, and changes nothing
  while recording; "Murdjoon" after it turns track mode off, but not while recording.
  `MapPanel.svelte.spec.ts`: the row is hidden without geolocation, disabled
  when insecure, sets the state and the GPS wants, centres the map, and the check mark follows the
  state.
  `GpsControls.svelte.spec.ts`: the start button and its reason line in each case, "Lisa
  punkt" back while recording.
- **Done 2026-12-23.** The distance button shows the route icon in track mode, as in screen 2.
  "● Alusta" also waits while an end question is open or a drawn line is full. `followPosition()`
  in `MapPanel` is shared by "Minu asukoht", the row and "● Alusta" (`GpsControls`' `onstart`).
  Found on the way and fixed: turning the dot on while GPS measuring already had a fix could
  stop following at the next fix. Tested with a faked GPS only, not on a phone.

### T4: Recording is clear and locked (§5.9) · *needs T3* · ✅ done
- The parts on every screen size, in today's box; T7 and T8 give the bar and pill their looks.
- `MapState.setGpsMode(on)`: refuses `false` while `recording`; the toggle uses it and is
  disabled then ("Lõpeta rada enne." as its title).
- "Katkesta" of a recording track asks in its place: "Loobu rajast? 214 m läheb kaotsi."
  [Loobu] [Tagasi]. Lines drawn by tapping, and "Katkesta rada" of the tool-switch question,
  don't ask. Escape closes the question as "Tagasi". It closes by itself when the track ends.
- The desktop banner is amber while paused: "Rada on peatatud · 214 m".
- "Salvestatud: 386 m" for 4 s after a track is finished (box: the hint line).
- **Tests:** `state.svelte.spec.ts`: GPS mode stays on while recording and paused, and can be
  turned off after "Lõpeta". `GpsControls` / `MapPanel`: the toggle is disabled; "Katkesta"
  keeps the track until "Loobu"; "Tagasi" goes on recording; the paused banner; the message
  after finishing.
- **Done 2026-12-24.** The question ("Loobu rajast?") takes the place of the whole button row
  and the track goes on under it. It is `discardAsked` in `MapPanel`; only one question is open
  at a time: opening it answers the tool switch or an end question with "Tagasi", and either of
  those closes it. "Salvestatud" (`savedTrack`, also in `MapPanel`) shows however the track was
  finished, also after "Lõpeta rada" switched the tool. `MSG_FINISH_TRACK` is "Lõpeta rada
  enne.", for T7's bar too. Found on the way and fixed: a track of 100 points or more said the line was
  full while it still recorded, and a track whose points were all taken back lost its "Lõpeta"
  and "Katkesta". Tested with a faked GPS only, not on a phone.

### T5: `MeasureBox` out of `MapPanel` (§10) · *needs T4* · ✅ done
- A pure refactor, nothing visible changes on the desktop. Move the body of the "Mõõtmine" part (the
  header row with the unit switch and the eye button, the line and area lists, the hints,
  the drawing buttons, the side choice, "Haaku piiridele", the tool-switch question,
  `GpsControls`, "Eemalda kõik", the save error) into `components/MeasureBox.svelte`.
- Props: `map`, `gps`, `busy`, `touch` (§5.3: buttons and rows at least 40 px high, a
  question's buttons 44 px, "Puuduta" instead of "Klõpsa", no Enter, and nothing that the bar's
  row already shows), and
  the panel callbacks it needs (`ontap`, `continueDrawing`, `undoAreaPoint`, `cancelArea`,
  the area `refusal` and its setter). The panel keeps everything that needs the
  OpenLayers map.
- Move `tapBlocked` and `startBlocked` from `GpsControls` into a small pure helper
  (`lib/map/gps-buttons.ts`) so the bar (T7) can use them without copying.
- **Tests:** today's `MapPanel` and `GpsControls` tests pass unchanged. A unit test for the
  helper. `MeasureBox` gets direct tests for `touch`: the hint text, the button heights, what
  is left out.
- **Done 2026-12-24.** The panel keeps the coloured frame around the box and the state behind
  "Loobu rajast?" and "Salvestatud", and passes `discardAsked`, `savedTrack`, `cancelLine` and
  `keepRecording` too. `GpsControls` has `touch` as well. `SegmentedControl` got a `touch` size
  (40 px); the shared classes are in `lib/map/classes.ts`. Nothing uses `touch` yet. Left for
  later: with `touch`, "GPS" is on its own row, while screen 4 has it beside "Võta tagasi" and
  "Katkesta" (T8); the locked "GPS" is `disabled`, so a tap on it says nothing yet (T7).
  The `MapPanel` and `GpsControls` tests pass unchanged; the box looks the same before and
  after in 43 test states.

### T6: The phone layout's frame: "Kihid" and the map buttons (§5.1, §6, §7) · *needs T5* · ✅ done
- `MapPanel.svelte`: `const wide = new MediaQuery('min-width: 64rem')`. Not wide: no
  top-left box at all (the measuring part moves to the bar in T7; until then render
  `MeasureBox` in a plain bottom panel so nothing is lost between commits).
- "Kihid": a round 44 px button at the top right above "Minu asukoht", stacked-layers icon,
  `aria-expanded`, green while open. Its popover opens to its left (screen 9): "Kaart /
  Ortofoto", then the layer checkboxes as today (or the search matches' list), rows 40 px.
  Closed by default; a tap outside or Escape closes it; picking a measuring tool closes it.
  Under the checkboxes, the legends of the layers that are on and the "Esile tõstetud" row
  (§6); the popover scrolls and stays above the tool bar.
- The attribution at the top left and OpenLayers' north button under "Minu asukoht" when not
  wide (§7). The distance menu's rows 44 px, its height limited to the map.
- Zoom buttons hidden when not wide. "Minu asukoht" 44 px. The tool bar's buttons 44 px.
- **Tests:** phone viewport: no top-left box; "Kihid" opens and closes the popover (outside
  tap, Escape, a tool pick); the basemap switch and a layer checkbox work from it; a legend
  and the highlight's ✕ are in it; the attribution is visible and not under anything; no zoom
  buttons. Wide viewport: unchanged.
- **Done 2026-12-24.** "Mõõtmine" is `MeasureBox` without `touch` in a white panel at the bottom,
  at most half the map high; the tool bar sits 12 px above it. T7 replaces that `<section>` in
  `MapPanel`; the separate recording banner stays until then too. The panel measures `mapHeight`
  and `bottomHeight` (tool bar and panel) to end "Kihid" and the distance menu above them. The
  map's ✕ is 44 px, as in the draft. While "Kihid" is open it covers part of the attribution. On a
  low screen with "Mõõtmine" open, little of "Kihid" is left (it scrolls). The north button has
  its place, but the view has `enableRotation: false`, so it never shows. `MapPanel` tests now run
  at 1200 × 800 in a row like the chat's; the phone's are in "on a phone". The wide layout's
  elements have the same places and styles as before in 7 states. Not tested with real touch
  input or on a phone.

### T7: The bar (§5.2, §5.6) · *needs T6* · ✅ done
- `lib/map/bar.ts`: §5.2's table, the short hints and the warnings as one pure function.
- `components/MeasureBar.svelte`: the bar of §5.2 at the bottom of the map, with
  `max(12px, env(safe-area-inset-bottom))` under the row, the grab handle and ⌃ (`aria-label`
  "Näita kõike"). It renders what `bar.ts` returns (screens 2, 3, 7, 8, 9). The buttons call the
  same `MapState` / `GpsTracker` methods as the box; the GPS buttons use T5's helper for
  their disabled state and title. Icon buttons: undo ("Võta tagasi"), pause / play
  ("Peata" / "Jätka"), with `aria-label` and `title`. All at least 44 × 44 px.
- Shown when §5.1 says; none in `select` with nothing measured.
- The tool bar sits 12 px above the bar and moves with its height.
- Recording (§5.6): no separate banner when not wide. The bar's status carries
  `role="status"` and `data-testid="track-banner"` in every recording state; pale red while
  recording, pale amber with "Peatatud" while paused (§5.9). ✕ is `aria-disabled`: a tap on it
  closes nothing and shows "Lõpeta rada enne." in the bar for 4 s.
- This replaces T6's temporary bottom panel. For now ⌃ can open the plain `MeasureBox`
  above the bar; T8 makes it the sheet.
- **Tests:** `bar.spec.ts` (node): each table row, each hint, each warning and their order.
  In the browser: the buttons call the right
  methods; disabled states and titles of "Lisa punkt" and "● Alusta" match the box;
  `track-banner` is in the bar and not under the header on a phone; the buttons are at
  least 44 px; no bar in `select` with nothing measured.
- **Done 2026-12-24**, together with T8 (see its note).

### T8: Sheet, pill and questions (§5.3–§5.5) · *needs T7* · ✅ done
- `sheetState: 'bar' | 'sheet' | 'pill'`, owned by the panel and bound in `MeasureBar`,
  starting as `'bar'`, not stored.
- Sheet (screen 4): ⌃ or a swipe up on the bar opens it: the bar's row on top with ⌄
  ("Peida"), `MeasureBox` (with `touch`) under it, at most 50 % of the map's height,
  scrolling inside. ⌄, a swipe down on the row, or Escape closes it to the bar (the
  order of Escapes: §5.3). `overscroll-behavior: contain`.
- Pill (screen 5): a swipe down on the bar hides it into a 48 px pill at the bottom right
  in the tool bar's row: "● 214 m" recording, "Kokku 86 m" drawing a line, "Ala · 4
  punkti" drawing an area, else "Mõõtmine"; with ⌃. Red while recording, amber while paused. A tap brings the bar back. Picking a
  tool turns `'pill'` back into `'bar'`. The tool bar goes back to the bottom with the
  pill.
- Questions (screen 6): when `borderQuestion`, `areaChoice` or `toolSwitch` opens, the sheet
  opens, scrolled to the question; afterwards it goes back to the state it was in. An end
  question, the side choice and the tool switch have no ⌄ and no swipe down. A start question
  can be hidden and stays open; the bar's second line reminds of it (§5.5).
- Swipes: pointer events on the bar's row with a small threshold (e.g. 24 px vertical), with
  `touch-action: none` on the row, the handle and the pill (else the browser takes the swipe,
  and one down can reload the page);
  taps on its buttons never count as swipes.
- **Tests:** ⌃ / ⌄ / swipes / Escape move between the states; the pill's text in each case;
  picking a tool brings the bar back from the pill; each question opens the sheet and restores the
  state after the answer; blocking ones can't be hidden, a start question can, and a track goes
  on recording under it.
- **Done 2026-12-24.** `MeasureBar` draws what `lib/map/bar.ts` returns and gets the sheet's
  content (`MeasureBox` with `touch`) as its children; `sheetState`, the questions and the
  4 s of "Lõpeta rada enne." are in `MapPanel` (`setSheet`, `beforeQuestion`, `sayLocked`). The
  "GPS" toggle is its own component (`GpsToggle`), so the sheet has it beside "Võta tagasi" and
  "Katkesta". Details the spec left open or that differ from it:
  - While a track is open, a warning comes *under* "Salvestan" / "Peatatud" (a third short
    line), not in its place, so the word is always there (§5.9).
  - "Pole alustatud. Hoia ekraan sees, muidu GPS peatub." is one text of two lines.
  - Before the first fix the bar says "Otsin asukohta…"; a full line "Joon on täis. Lõpeta.".
  - A start question hidden without an answer always leads to the bar, also when the sheet came
    from the pill; closing the sheet answers "Loobu rajast?" with "Tagasi".
  - An ending track's row is white with a grey dot, as in screen 6.
  - Hiding the bar into the pill has no button, only the swipe.
  Checked in the running app at 390 × 844 with real touch input (DevTools protocol) and a faked
  location: the swipes on the row, on a button and on the pill, the locked ✕ and "GPS", the
  questions, dragging the map after a tap, no page reload. The wide layout's elements have the
  same places and styles as before in 16 states. Not tested on a phone. Until T9 the open sheet
  can cover the dot.

### T9: The visible map (§8) · *needs T8* · ✅ done
- The bar, sheet or pill reports its height (a `ResizeObserver` in `MeasureBar`, passed up
  by a callback); `MapPanel` sets the view's `padding` to `[0, 0, height, 0]` when not wide
  (`[0, 0, 0, 0]` when wide).
- `centreOnFix`, fitting a scope, a search match or a stand, and the "ifVisible" check of
  the first fix all use the padded view (OpenLayers' `padding` does this for `animate`
  and `fit`). The "ifVisible" check passes the full map size to `calculateExtent` today, which
  ignores the padding: call it without a size.
- Popups open in the visible part: `autoPan` / `panIntoView` only know the whole map, so pan
  by hand when not wide. Opening one closes the sheet to the bar.
- When a border area's side is to be chosen, fit the drawn area into the visible part.
- While following, a height change moves the map at once, without an animation.
- **Tests:** the padding follows the height through bar, sheet and pill; following centres
  the fix in the visible part (the fix's pixel is in the middle of the area above the bar);
  the "ifVisible" check uses the visible part; a popup opened near the bar ends up above it.
- **Done 2026-12-24.** `MeasureBar` reports its height (`onheight`) and says when it has stopped
  sliding (`settled()`); `coverBottom` in `createMap` sets the padding. Details the spec left
  open:
  - The pill covers nothing: with it the padding is 0, as with no bar.
  - Setting the padding stops an OpenLayers animation, so `coverBottom` starts it again for the
    time it had left; otherwise the sheet opening would cut short the zoom to the dot.
  - Popups also stay clear of the tool bar, not only of the bar. They are panned to once the sheet
    has closed (`keepPopupVisible`). A tap on a note while a question must be answered opens no
    popup.
  - The side choice fits the *smaller* side (the drawn line is part of it; the other side can be
    most of a property), with the dot too while following. The map then holds still until a side
    is chosen, and follows again after it.
  - While following, the next fix centres the map again, so a popup opened far from the dot can
    leave the view, as on the wide layout.
  Checked in the running app at 390 × 844 with real touch input and a faked location: the dot is in
  the middle of the visible part (within 1 px) with the bar, the sheet, the pill and no bar, also
  while walking; a dragged map stays put when the sheet opens; a stand's popup closes the sheet.
  The wide layout has the same places, styles, map centre and zoom as before in 11 states. Not
  tested on a phone.

### T10: Docs and the full check (§11) · *needs all* · ✅ done
- CLAUDE.md: the phone layout in "Frontend state" (`MeasureBox`, `MeasureBar` and its
  three states, "Kihid", the view padding), "GPS-rada" in the GPS paragraph. Frontend
  README: testing on a phone with `DEV_HTTPS=1`.
- The full check: the frontend block of the README "Checks" section (the backend is
  unchanged, but run its block once too).
- A desktop run in Playwright at 390 × 844 with touch and a faked location: the walk of §1
  (GPS-rada → ● Alusta → drag the map → pause → Lõpeta → the end question), a line and an
  area by tapping, "Kihid". With real touch input (see "How to work"): the map drags and
  pinches in Vali, in each measuring tool, with GPS on, following, recording and paused, each
  time right after a tap on a button; a drag adds no point and opens no popup; a swipe down on
  the bar hides it and doesn't scroll or reload the page. Compare each state with its screen in
  the draft. At 1200 × 800: the box as before, with the new labels and the
  GPS-rada row.
- **Phone checklist for the user** in this task's note (a phone over `DEV_HTTPS=1`):
  1. The map drags with one finger and zooms with two, in Vali, while measuring, with GPS
     following and while recording.
  2. "GPS-rada" → "● Alusta" starts recording; the button explains why it waits. At a glance:
     is it clear whether it records, is paused or hasn't started? While it records, ✕, GPS and
     the other tools can't end it by accident.
  3. The dot stays visible above the bar while walking; with the sheet open; after hiding
     it to the pill.
  4. The bar's buttons are easy to hit with a thumb; nothing important is cut off.
  5. A border question opens the sheet and can be answered; one at the start can be hidden.
  6. "Kihid" switches the basemap and layers.
  7. Landscape: still usable (spec §12 question 3).
- **Done 2026-12-25.** Docs only; the checks showed nothing to fix. The user hadn't tried T7–T9 on
  a phone yet: the checklist above is still to do.
  - The README's checks pass: backend 1035 tests (25 Postgres ones skipped, the backend is
    unchanged), frontend 638 in node, 66 in the browser and 126 in `MapPanel`.
  - In the running app at 390 × 844, with real touch input (DevTools protocol) and a faked
    location: one finger drags and two fingers zoom in Vali, Sirgjoon, Murdjoon, Ala and Märge, with
    GPS on, following, before "● Alusta", recording and paused, each right after a tap on a button;
    no gesture adds a point, opens a popup, or scrolls or reloads the page. The map doesn't rotate
    (`enableRotation: false`).
  - The walk of §1, a start question hidden and answered, "Katkesta", a line, an area and a border
    area by tapping, "Kihid" and a stand's popup work. The dot is in the middle of the visible map
    with the bar, the sheet and the pill, also at 844 × 390. The nine screens match the draft,
    except where the text wins (§5.9's colours).
  - At 1200 × 800: the box, the banner (red, amber), the zoom buttons and the "GPS-rada" row.
  - To watch on a phone: a lost position brings the bar back from the pill (§5.4), so under trees it
    may come back often. If the map was dragged away, an end question's point can be out of view:
    the map only moves by itself while following.
  - For later Playwright runs: a screenshot just before a fast swipe can make Chromium drop the next
    tap (0 of 24 without screenshots), and each `setGeolocation` first reports "unavailable" for
    about 15 ms, which brings the bar back from the pill.
