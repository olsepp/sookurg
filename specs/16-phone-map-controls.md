# Spec 16: The map's controls on a phone

> Sixteenth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Fixes what
> [spec 15](15-gps-measuring.md) (GPS measuring) showed on a real phone. Builds on the
> measuring tools of [spec 10](10-snapping-and-border-areas.md),
> [spec 12](12-multi-point-lines.md) and [spec 14](14-map-notes.md) (notes).
> Visual draft: [Sookurg phone map controls](https://claude.ai/artifact/KT7aPntBusdp3NH3TpjY5P)
> (nine phone screens; the screen numbers below refer to it). The phone layout should look
> like the draft. Where the text says more than the draft (the recording colours of §5.9, the
> start question that can be hidden, legends in "Kihid"), the text wins.
> Goal: on a phone, the map is the screen. The controls take a thin strip at the bottom
> and can be hidden. The user can always see where they are standing, can always drag the
> map, and can always tell whether a track is recording; while it is, the app stays on it
> until it is finished. Every function of the measuring box is still there.

## 1. Goal

A forest owner opens a property on a phone, picks "Murdjoon", turns on GPS and taps
"Alusta". Today the box in the top-left corner grows to cover most of the map: the
basemap switch, the measuring lines, "Haaku piiridele", the GPS lines, the track's buttons,
and the layer checkboxes. The blue dot is hidden under it. Dragging the map mostly doesn't
work: now and then it does, until something in the box is tapped.

Getting that far is a puzzle too. Recording a track takes four steps that nothing
explains: "Murdjoon" in the distance menu, the small "GPS" toggle (which records nothing by
itself), "Rada" in a switch that only shows for "Murdjoon", and a small "Alusta". Owners
expect the GPS toggle to start recording. Nothing says clearly whether a track is recording
or not, and turning "GPS" off in the middle of one silently stops it from growing.

After this spec, the owner opens the distance menu and picks the third row, "GPS-rada:
Kõnni joon läbi". The bar says "Otsin asukohta…", then shows one big red button,
"● Alusta". One tap and recording starts. The map fills the screen. At the
bottom there is one bar, about 64 px high:

> **● 214 m**  Salvestan · ±6 m    [Lisa punkt] [⏸] [Lõpeta] ⌃

The blue dot stays in the middle of the visible map, above the bar. The owner drags the map
with one finger to look ahead, and pinches to zoom. Tapping ⌃ opens the bar into a sheet
with everything the box has today. Tapping ⌄ closes it again. Swiping the bar down hides it
down to a small pill, "● 214 m", which brings it back with one tap.

## 2. Scope

### In
- **Phone layout** of the map panel when it fills the screen (narrower than `lg`, 64rem, the
  same breakpoint the panel and the chat layout use already). Wider screens are not changed.
- **The bottom bar and sheet** (§5) take the place of the top-left box on a phone: the
  measuring box, spec 15's GPS controls and the recording banner.
- **Basemap and layers** move to a "Kihid" button (§6).
- **Map buttons** on the right: smaller set, placed above the bar (§7).
- **The visible map** leaves out the bar: following the position, fitting a scope and
  centring keep the dot and the land above the bar (§8).
- **Dragging the map** works in every tool and state (§9). The cause is known; the fix is on
  every screen size.
- **Recording is unmistakable and locked** (§5.9): not started, recording and paused each look
  different, and nothing but "Lõpeta" or a confirmed "Katkesta" ends a track. On every screen
  size.
- **Touch targets**: at least 44 × 44 px in the bar, for the map buttons and for a question's
  buttons; at least 40 px high for the rest of the sheet and "Kihid".
- **Short labels** (§5.8): one or two words on every button.
- **A clear way to start a track** (§5.7): a "GPS-rada" row in the distance menu and one
  big "● Alusta" button. On every screen size, desktop included.

### Out
- **The rest of the app on a phone** (chat, history sidebar, chat header, the
  "Kus ma olen?" box under the chat input, how the stand and note popups look). A later phone
  spec covers them. The popups only have to open clear of the bar (§8).
- **PWA / installing the app**: its own spec.
- **New functions.** Every control here exists already. Only its place and size change,
  plus the shortcut that starts a track (§5.7) and the tighter lock (§5.9).
- **Desktop and tablet landscape at `lg` and wider**: unchanged, including the top-left box,
  except §5.7, §5.8, §5.9 and the drag fix (§9).
- **Landscape phones** get the same layout. No separate landscape design (open question 3).

## 3. Terms

| Term in code | Estonian (UI) | What it is |
| --- | --- | --- |
| phone layout | – | the map panel is full screen (`!wide`, narrower than 64rem) |
| bar | – | the bottom strip with the current status and the main actions (§5.2) |
| sheet | – | the bar opened up: the whole measuring box, scrolling (§5.3) |
| pill | – | the hidden bar: a small button at the bottom with the one key number (§5.4) |
| `sheetState` | – | `'bar' \| 'sheet' \| 'pill'` |
| layers button | Kihid | opens the basemap switch and the layer checkboxes (§6) |

## 4. What's wrong today

Measured from the code (`MapPanel.svelte`) and one walk on a phone:

1. **The box is too big.** It is `w-60` (240 px) at the top left and grows downward with
   everything in it: basemap, "Mõõtmine" (unit switch, the line list, the hint, "Kokku",
   Lõpeta / Võta tagasi / Katkesta, "Haaku piiridele"), spec 15's GPS controls (GPS toggle,
   accuracy, "Hoia ekraan sees", Punktid / Rada, the 48 px "Lisa punkt siia", Alusta /
   Peata), then the layer checkboxes. On a 390 × 844 phone, with the 60 px header and the
   recording banner, it covers well over half the map. On the right, "Minu asukoht" and the
   zoom buttons cover more. In the bottom-left, the tool bar. Little map is left over.
2. **The dot hides under it.** Following centres the dot in the middle of the whole map
   element (`centreOnFix`), which is often under the box.
3. **The map can rarely be dragged on a phone.** It drags only while the map element has the
   focus, and every tap on a button takes the focus away (§9).
4. **Nothing can be hidden.** The box has no collapsed state.
5. **It is hard to tell whether a track records.** "GPS" is blue and pressed before anything
   records, "Alusta" is a small grey button among others, and the box looks the same before
   and during. "GPS" can be turned off while recording: the track stays open but gets no more
   points, and "Peata" / "Jätka" disappear.

## 5. The bottom bar and sheet

### 5.1 It replaces the whole box
In the phone layout **the top-left box is gone completely**, for every tool, with or without
GPS: its "Mõõtmine" part becomes the bottom bar (this section), and its basemap switch and
layer checkboxes go behind "Kihid" (§6). Nothing stays at the top left.

The bar shows when today's "Mõõtmine" part would show: a measuring tool (`measure`,
`path`, `area`), the `note` tool, finished measurements, or a save error. In the `select`
tool with nothing measured there is no bar, only the tool bar (§7).

The desktop box and the phone bar show the **same content from the same code**: the body
of today's "Mõõtmine" part moves to its own component (§10), used by both.

### 5.2 The bar
A white strip, full width, rounded top corners, at the bottom of the map, with a small grab
handle on top and `max(12px, env(safe-area-inset-bottom))` of padding under the row (the
inset is 0 until the PWA spec sets `viewport-fit=cover`; `app.html` doesn't change here). One
row of 52 px. Left: the status in two short lines, the main one bold (16 px), the second small
(12 px), each truncated. Right: at most three buttons, then ⌃ (opens the sheet, `aria-label`
"Näita kõike").

What the row shows, the first match wins (the screen in the draft in brackets):

| State | Status (main / second line) | Buttons |
| --- | --- | --- |
| the tool-switch question | ● 214 m / Rada on pooleli | none: the sheet is open (§5.5) |
| an end question | 386 m (grey dot for a track), or Ala · 4 punkti / "Rada lõpeb" or "Lõpp-punkt" | none: the sheet is open (6) |
| choosing a border area's side | Ala · 4 punkti / Vali pool | none: the sheet is open |
| track recording | ● 214 m / Salvestan · ±6 m | Lisa punkt (blue), pause icon ("Peata"), Lõpeta (3) |
| track paused | ⏸ 214 m / Peatatud | Lisa punkt (blue), play icon ("Jätka"), Lõpeta |
| track mode, not started (§5.7) | Rada / Pole alustatud · ±6 m, or why it waits | ● Alusta (wide, red) (2) |
| multi-point line being drawn, GPS on | Kokku 86 m / ±6 m | Lisa punkt (blue), undo icon, Lõpeta |
| straight line or area being drawn, GPS on | Kokku 86 m or Ala · 4 punkti / ±6 m | Lisa punkt (blue), undo icon |
| GPS on, nothing drawn yet | the hint / ±6 m | Lisa punkt |
| line being drawn, no GPS | Kokku 86 m / the hint | Lõpeta (multi-point line only), undo icon (7) |
| area being drawn, no GPS | Ala · 4 punkti / the hint | undo icon (8) |
| measuring or note tool, nothing drawn | the hint ("Puuduta alguspunkti.") | – |
| `select` with finished measurements | 1 mõõtmine · 1 ala (one line) | – (9) |
| `select` with only a save error | Mõõtmine / the error | – |

- The straight line has no total while one point is placed (the length follows a pointer,
  which touch doesn't have): its main line is then "Sirgjoon". Its undo drops that point
  (`undoLinePoint()` works for both line tools).
- **Warnings replace the second line**, in red or amber, so none is seen only in a closed
  sheet. The first that applies:
  1. "Lõpeta rada enne." for 4 s after a tap on a locked control (§5.9);
  2. a refused area point or a blocked point drag: "Küljed ei tohi ristuda." / "Joon ei tohi
     piiri ületada.";
  3. a full track: "Rada on täis. Lõpeta.";
  4. the GPS problem: "Asukoha luba puudub.", "Asukohta ei leia.", "Asukoht puudub. Oota…",
     "Täpsus ±45 m on halb.";
  5. an open start question the user has hidden (§5.5): "Algpunkt piirile? ⌃";
  6. the save error.

  The sheet keeps the full texts of today's box. "Hoia ekraan sees, muidu GPS peatub." shows
  in the sheet, and in the bar as the reason line before "● Alusta" (not a reason to disable
  it).
- A fix that isn't usable greys out "Lisa punkt" as today; the second line says why (a phone
  shows no titles).
- "Katkesta" is in the sheet, not the bar: it throws away a walk, so it isn't one tap from
  the thumb.
- Icon buttons (undo, pause / play, ⌃ / ⌄) have `aria-label` and `title` with the same
  words as today's text buttons ("Võta tagasi", "Peata", "Jätka").
- "Eemalda kõik", "Haaku piiridele", the unit switch, the finished list, the GPS toggle and
  "Punktid / Rada" are in the sheet only.
- **The bar's hints are its own short ones**: about 100 px is left beside three buttons, so
  the box's texts don't fit. At most about 25 characters, said with "Puuduta":

  | When | Bar hint |
  | --- | --- |
  | line, no point yet | Puuduta alguspunkti. |
  | straight line, one point | Puuduta lõpp-punkti. |
  | multi-point line, next | Puuduta järgmist punkti. |
  | area, no point yet | Puuduta esimest nurka. |
  | area, next | Puuduta järgmist nurka. |
  | area that can end on its border | Lõpeta samal piiril. |
  | area that can close | Lõpeta esimesel nurgal. |
  | note | Puuduta märke kohta. |
  | the list is full | Rohkem ei mahu. |

  In the sheet the box's own hints show, with "Puuduta" for "Klõpsa" (the verb is a prop) and
  without "või Enteriga".

### 5.3 The sheet
⌃ or an upward swipe on the bar opens the sheet: the content of today's box at full width,
at most 50 % of the map's height, scrolling inside. The bar's row stays at its top, with ⌄
("Peida") in place of ⌃. ⌄, a downward swipe on the row, or Escape closes it back to the
bar.

- **It is laid out for a thumb** (4), not the desktop box scaled up: buttons at least 40 px
  high, a question's buttons 44 px, list rows and radio rows 40 px, with "Katkesta" in red.
  The eye and ✕ of a list row are 40 × 40 px.
- What the bar's row already shows isn't repeated: "Lisa punkt", "● Alusta", "Peata" /
  "Jätka", "Lõpeta", the total and the accuracy show in the row only.
- `overscroll-behavior: contain`, so scrolling the sheet to its end doesn't move the page.

Escape: the note box, the distance menu, a dragged point, a question, "Kihid", the open
sheet, and then what it does today.

### 5.4 Hiding: the pill
A downward swipe on the bar hides it into a pill (5): a rounded 48 px button at the
bottom right, in the tool bar's row, with the most important number and ⌃: "● 214 m"
while recording, "Kokku 86 m" while drawing a line, "Ala · 4 punkti" while drawing an area,
else "Mõõtmine". Tapping it brings the bar back. While a track records the pill is red with
white text; paused, it is amber and says "⏸ 214 m". A warning (§5.2) brings the bar back.

- Not while a question that needs an answer is open (§5.5): no pill then.
- `sheetState` lives in the panel while it is open (not stored). It starts as `'bar'`. A
  tool switch keeps it, except that `'pill'` goes back to `'bar'` when the user picks a
  tool, so the new tool's hint shows.
- **Swipes need `touch-action: none`** on the bar's row, handle and pill. Without it the
  browser takes the gesture (`pointercancel`), and a downward swipe can reload the page on
  Android (pull to refresh), in the middle of a walk.

### 5.5 Questions
When a question opens, the sheet opens (from the bar or the pill), scrolled to the question.
Afterwards it goes back to the state it was in.

- **An end question, the side choice and the tool-switch question** block: the sheet can't be
  hidden until they are answered. Escape answers as it does today ("Tagasi").
- **A start question doesn't block** (spec 15 §7.6: measuring goes on, a track keeps
  recording). It often opens right at "● Alusta", since tracks start at borders. The row keeps
  the recording status and its buttons, and ⌄ or a swipe hides the question without answering;
  the bar then reminds of it (§5.2). Finishing without an answer counts as "Jäta siia", as
  today.
- **Choosing a side**: the two sides are on the map, so when the question opens the map fits
  the area being drawn into the visible part (§8).

### 5.6 The recording banner
In the phone layout the separate banner under the header (spec 15 §7.4) goes away: the bar
or the pill shows the same red dot, length and "Peatatud", in every state of a recording
track, with a question open too. The status text keeps `role="status"` and
`data-testid="track-banner"`. The ✕: see §5.9.

### 5.7 Starting a track
On every screen size. The steps of spec 15 keep working; this adds one clear way in.

- **The distance menu gets a third row**, under "Sirgjoon" and "Murdjoon": "GPS-rada",
  hint "Kõnni joon läbi", with a walking-route icon. It is shown when
  `navigator.geolocation` exists; in an insecure context it is disabled, with spec 15's
  `MSG_INSECURE` as its title and as its hint line (a phone shows no titles).
- **Picking it** sets everything spec 15 needs at once: the `path` tool, `gpsMode` on,
  `gpsTrack` on (one `MapState.startTrackMode()`). `gps.want('measure', true)` and
  `gps.want('map', true)` are called from the tap, so the screen lock may start. The
  menu's check mark sits on this row while `tool === 'path' && gpsMode && gpsTrack`, else on
  `lineTool`'s row. `lineTool` remembers `'path'` (no new `LineTool`). After a refused
  permission, picking the row asks again (`want('measure', false)`, then `true`).
- **"Murdjoon" goes back to points**: both rows use the `path` tool, so picking "Murdjoon"
  also sets `gpsTrack = false` (`gpsMode` stays). A line being drawn is kept. While a track
  records, picking either of the two does nothing.
- **The map goes to the dot**: picking the row and tapping "● Alusta" both turn following on
  and centre the map, as "Minu asukoht" does (zoom 17 or closer on the first fix). Otherwise
  the user could start a track with the dot off the screen.
- **One big start button.** In track mode, before recording, the main button is
  "● Alusta" (red, 48 px, full width in the desktop box, wide in the bar),
  instead of "Lisa punkt". The dot is decoration (`aria-hidden`); the name is "Alusta". While
  disabled, a short line says why (under it in the box, the second line in the bar; also its
  title): "Asukoha luba puudub.", "Asukohta ei leia.", "Ootan täpset asukohta.", "Ootan
  vastust." or "Rohkem mõõtmisi ei mahu.". While recording, "Lisa punkt" comes
  back as the second button (a pinned point, spec 15 §7.2), and "Peata" / "Jätka" and "Lõpeta"
  take the place of the start button.
- **The GPS toggle** keeps its label "GPS"; its title becomes "Punktid asukohast". In
  `path` with GPS on, the "Punktid / Rada" switch stays as today.
- The hint in track mode before recording: "Rada pole alustatud. Vajuta „Alusta“ ja kõnni."

### 5.8 Short labels
Every button label is one or two words; the explanation goes in the `title` or in the
status line, never on the button. Status and hint lines are one short sentence. This
spec renames, everywhere (desktop too):

| Today | New |
| --- | --- |
| Lisa punkt siia | Lisa punkt |
| Alusta (track) | ● Alusta |
| Jätka joonistamist | Jätka |
| Oota, kuni asukoht on piisavalt täpne. | Ootan täpset asukohta. |
| Oota, kuni vastus on valmis. | Ootan vastust. |

`MSG_BUSY` of the chat store and "Kus ma olen?" keep their longer text (out of scope).
Other existing labels are already short. New labels in this spec follow the same rule.

### 5.9 Recording: clear, and locked until finished
On every screen size. Spec 15 §7.4's lock stays (the chat, the history, navigation and closing
the map); this closes its gaps and makes the state visible.

**Three looks, never alike:**

| State | Bar (phone) | Box (desktop) |
| --- | --- | --- |
| not started | white; "Rada · Pole alustatud"; one red "● Alusta" | the hint "Rada pole alustatud. …"; the big red "● Alusta" |
| recording | pale red (`red-50`) with a red top edge; pulsing red dot; "Salvestan" | the red banner as today; "Peata" and "Lõpeta" |
| paused | pale amber with an amber top edge; ⏸; "Peatatud" | the banner in amber: "Rada on peatatud · 214 m" |

The pulse is static with `prefers-reduced-motion`. Colour is never the only sign: the word
is always there (in the pill, the dot or ⏸ and its `aria-label`, "Rada salvestub, 214 m").

**Only two ways out:** "Lõpeta", and "Katkesta" with a confirmation. So, while recording or
paused:

- **The GPS toggle is locked on.** Turning it off would leave a track that gets no points.
  `MapState` refuses it too, not only the button.
- **"Katkesta" asks first**, in its place in the sheet or box: "Loobu rajast? 214 m läheb
  kaotsi." [Loobu] [Tagasi]. "Katkesta rada" of the tool-switch question doesn't ask again:
  it is an answer already. A line drawn by tapping is dropped without a question, as today.
- **Another tool** opens the tool-switch question, as today. "GPS-rada" and "Murdjoon" do
  nothing.
- **A tap on a locked control says why.** On a phone a disabled button's title never shows. So
  in the phone layout the map's ✕ is `aria-disabled` instead of `disabled`, and a tap on it
  (or on the locked GPS toggle) shows "Lõpeta rada enne." in the bar for 4 s, closing nothing.
- **"Lõpeta" with one point** (nobody has moved yet) stays disabled as today; the second line
  says "Kõnni veel veidi." when it is.
- "Minu asukoht", "Kihid", dragging the map, hiding the bar and moving finished points stay
  free: none of them can end or change the track.

When the track is finished, the bar goes back to "Pole alustatud", and the finished length is
in the list; the second line says "Salvestatud: 386 m" for 4 s, so it is clear that the
recording ended.

## 6. Basemap and layers: "Kihid"
In the phone layout, the basemap switch and the layer checkboxes (or the search matches'
list) leave the box. A round 44 px button "Kihid" (stacked-layers icon) at the top right
opens them in a popover beside it, to its left (9): "Kaart / Ortofoto", then the
checkboxes as today (Kinnistu, Katastriüksused, Eraldised, Metsateatised, Looduskaitse),
each row 40 px. The button is green while it is open (`aria-expanded`). A tap outside or
Escape closes it. It is closed by default and closes when a measuring tool is picked.

Everything else of today's box outside "Mõõtmine" moves here too, under the checkboxes: the
**legends** (tree species, forest notifications, protection) of the layers that are on, and
the **"Esile tõstetud: …" row** with its ✕. The popover scrolls inside and ends at least
12 px above the tool bar. A highlight from a stand link in the chat doesn't open it.

## 7. Map buttons on a phone
- **Right column** (top right): "Kihid", then "Minu asukoht". The zoom buttons are hidden in
  the phone layout (pinch zooms). Each is 44 px.
- **Tool bar** (bottom left): as today, its buttons 44 px (a new size of `SegmentedControl`;
  `icon` stays 36 px on desktop). It sits 12 px above the bar or
  the open sheet, and moves with it. With the pill, or with no bar, it is at the bottom, in
  the pill's row. The distance menu opens upward from it as today (1), its rows 44 px, never higher than
  the map (it scrolls inside: a landscape phone is low).
- **The map data's attribution** must stay readable (the data's licence). Its place at the
  bottom right is now the bar's and the pill's, so on a phone it is at the top left, small,
  leaving room for the right column.
- **OpenLayers' north button**, which shows only while the map is rotated (two fingers), goes
  under "Minu asukoht" instead of beneath "Kihid".
- Nothing else floats over the map.

## 8. The visible map
The OpenLayers view gets `padding` for the parts of the map that the controls cover: the bar
or the open sheet at the bottom (its measured height, through a `ResizeObserver`), and
nothing on top. So:

- **following** (spec 15 §8) keeps the dot in the middle of the visible map, above the bar;
- **fitting** a scope, a search match or a stand fits into the visible part;
- "ifVisible" (spec 15 §8, the first fix) checks the visible part;
- **popups** (stand, notification, protection, note) open in the visible part. OpenLayers'
  `autoPan` looks at the whole map element, so the phone layout pans by hand. Opening a popup
  closes the sheet to the bar (no popup opens while a blocking question is open).

The padding changes when the bar opens, closes or hides. While following, the map moves
with it, without an animation.

## 9. Dragging the map

### 9.1 The cause (found 2026-12-23)
**The map only pans while its element has the focus.** The map's `<div>` has `tabindex="-1"`
(spec 14: the focus goes back to it when the note box closes). `createMap` passes no
`interactions` to OpenLayers' `Map`, which then makes the default ones with
`onFocusOnly: true`: with a `tabindex` on the target, `DragPan` and `MouseWheelZoom` work only
while the map has the focus. The browser then takes the touch itself (`pointercancel`).

That is why it was flaky: opening the map puts the focus on ✕ (no drag); a tap on the map
focuses it (drag works); a tap on anything in the box takes the focus (no drag again).

Reproduced in Chromium at 390 × 844 with touch input sent through the DevTools protocol, four
drags each:

| Focus | Map drags |
| --- | --- |
| as the panel opens (✕ has it) | never |
| on the map | always |
| on the map, then "Ortofoto" tapped | until the tap, then never |
| ✕, then the map tapped | from the tap on |
| `tabindex` removed (focus on ✕) | always |

Not the cause: the box's size (it covers much of the map, §5 fixes that), following the
position (it turns off at the first drag event) or the point-moving interaction.

### 9.2 The fix
Pass the interactions in `createMap`: `interactions: defaultInteractions({ onFocusOnly:
false })` from `ol/interaction/defaults`. The `tabindex` stays. It applies on every screen
size: on the desktop too, the wheel and the first drag after a click on a button need the
focus today. The page itself doesn't scroll, so a wheel over the map takes nothing from it.

### 9.3 What must work
In every tool, with GPS on or off, following or not, recording or not, **with the focus on
any button**:

- one finger drags the map; two fingers pinch to zoom and rotate as OpenLayers does;
- a drag never adds a point and never opens a popup (a tap does, as today);
- a drag that starts on a measuring point or a note moves that point (spec 10 / 14), and
  only then;
- a drag stops following (spec 15 §8); "Minu asukoht" turns it back on.

## 10. Code
- `components/MeasureBox.svelte` (new): the body of today's "Mõõtmine" part from
  `MapPanel.svelte` (the line and area lists, the hints, the drawing buttons, "Haaku
  piiridele", the tool-switch question, `GpsControls`, "Eemalda kõik", the save error).
  Used by the desktop box and the phone sheet. Props: `map`, `gps`, `busy`, the callbacks it
  needs from the panel (`ontap`, `continueDrawing`, `undoAreaPoint`, `cancelArea`,
  the refusal), and `touch: boolean`: the thumb-sized layout of §5.3, the hint's verb, and
  leaving out what the bar's row shows.
- `components/MeasureBar.svelte` (new): the bar (§5.2), the sheet (§5.3) and the pill
  (§5.4). It renders `MeasureBox` in the sheet and reports its height to the panel for §8.
  `sheetState` is a `$bindable` prop owned by the panel, which needs it for Escape, a tool
  pick and popups.
- `lib/map/bar.ts` (new, pure): §5.2's table as a function from the state to `{ main, second,
  tone, buttons }`, with the warnings and their order, so every row has a node test.
- `components/MapPanel.svelte`: `const wide = new MediaQuery('min-width: 64rem')`, as in
  `routes/(chat)/+layout.svelte`. Wide: today's box with `MeasureBox`. Not wide:
  `MeasureBar`, the "Kihid" popover, the phone map buttons, no recording banner. The view's
  padding (§8). The interactions of §9.2.
- `GpsControls.svelte`: keeps working inside `MeasureBox`. The bar's GPS buttons call the
  same `MapState` / `GpsTracker` methods; no logic is copied (move shared pieces, such as
  `tapBlocked` and `startBlocked`, into a small helper both use).
- `MapPanel.svelte` `LINE_TOOLS` / the distance menu: the "GPS-rada" row (§5.7);
  `MapState.startTrackMode()`. `GpsControls.svelte`: the start button, its reason line, the
  toggle's label and title.
- `MapState`: `startTrackMode()`, `chooseLineTool('path')` turning `gpsTrack` off (§5.7), and
  a `setGpsMode(on)` that refuses `false` while `recording` (§5.9). No other change to it.
- No backend change.

## 11. Tests and docs
Browser tests (`*.svelte.spec.ts`) with a phone viewport (390 × 844) and a wide one:

- `MeasureBar`: each row of §5.2's table shows its status and buttons; ⌃ / ⌄ / swipe /
  Escape move between bar, sheet and pill; the pill shows the right number; a blocking
  question opens the sheet and can't be hidden, a start question can; warnings show in the
  bar; the bar's buttons are at least 44 px, the sheet's at least 40 px.
- `MapPanel`, phone viewport: no top-left box, the bar instead; "Kihid" opens the basemap
  layers, legends and the highlight row; no zoom buttons; no separate recording banner, but `track-banner` is in the
  bar. Wide viewport: unchanged (today's tests keep passing).
- The view's padding follows the bar's height; following centres the dot above the bar.
- §5.7: the "GPS-rada" row sets the tool, GPS mode and track mode; it is hidden without
  geolocation and disabled when insecure; the check mark follows the state; the start
  button shows each reason and starts the track once the fix is usable; "Murdjoon" goes back
  from "GPS-rada";
  `MapState.startTrackMode()` in `state.svelte.spec.ts`.
- §5.8: update the existing tests that look for the renamed labels.
- §5.9: the three looks; the GPS toggle can't be turned off while recording; "Katkesta" asks
  first; a tap on ✕ closes nothing and says why.
- §9: with the focus on a button, a drag pans the map and the wheel zooms it. Dispatched
  pointer events are enough: the cause is OpenLayers' focus check, not the browser's.
- `CLAUDE.md` ("Frontend state" / GPS paragraph): the phone layout, `MeasureBox`,
  `MeasureBar`. Frontend README: test on a phone with `DEV_HTTPS=1`.

Manual check on a phone before done: the walk of §1 (taps, a track, a border area, the tool
switch question), with the dot visible and the map draggable throughout.

## 12. Open questions

Each has a default the implementation follows.

1. **Cause of the drag bug:** answered, §9.1. Found in Chromium; to be confirmed on the
   user's phone after T1.
2. **The bar's height of 64 px:** a guess. Tune on a phone; the main button stays at least
   44 px.
3. **Landscape:** same layout (default). The bar takes less of the height there than of a
   portrait screen's width, so it should be fine. The sheet and the distance menu scroll.
4. **The zoom buttons:** hidden on a phone (default). Some people zoom with one hand in the
   forest; if that turns out to matter, put them back small above "Minu asukoht".
5. **Swipe gestures:** swipe up / down on the bar (default), plus the ⌃ / ⌄ buttons, so it
   also works without swiping and with a screen reader.
6. **Where "GPS-rada" lives:** a third row in the distance menu (default), since a track
   is a line. A separate tool button would be easier to find but crowds the tool bar on a
   phone.
7. **Starting the track as soon as the row is picked:** no (default). The fix needs a few
   seconds to get accurate, and the owner may want to walk to the start first. Recording
   starts with "● Alusta".
8. **Hiding the bar while recording:** allowed (default), as in screen 5: the pill is red and
   says the length. If it still leaves doubt on a walk, keep the bar always open then.
9. **Finding "Lõpeta" vs "Katkesta":** only "Katkesta" confirms (default). "Lõpeta" keeps the
   track, and the line can be removed from the list afterwards.
