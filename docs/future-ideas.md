# Future ideas

Ideas for later. Not specs yet: each becomes a numbered spec in `specs/` when we pick it up.

## 1. Measuring on foot with GPS

> **Done in [spec 15](../specs/15-gps-measuring.md):** a GPS mode for the measuring tools
> (a point at the position on a tap, or a track recorded while walking for the multi-point
> line, with pause and resume, thinned and simplified), the position and its accuracy on the
> map, the screen kept on, a question whether a start or end point near a border goes onto
> it, and "Kus ma olen?", which opens the unit or property where the phone is. While a track
> records, the app stays on the map. Still ideas: **tracking in the background** (screen off
> or another app in front; the track now gets a straight segment over the gap), **switching
> the unit automatically** when walking into the next one, **notes at the position** ("Lisa
> märge siia", idea 3) and **areas by track** (an area is walked with taps).

A forest owner walks their land with a phone and the app measures from the phone's GPS
position instead of clicks on the map.

### What it does

- **Distance:** walk a line (a ditch, a road, a planned cutting edge). The app records the
  track and shows its length as it grows.
- **Area points:** walk around a patch (a windthrow, a clearing) and lay down the area's points
  from where you stand. Closing it gives the area, like the current area tool.
- **Border area:** walk only part of the shape, then close the rest along a stand or cadastral
  unit outline, picking the side, like the current border area tool (spec 10). Example: walk
  across a stand along the planned cutting line, then let the stand's outline finish the area.

### How points are laid down

Two ways, possibly both:

- **Tap to add:** the user stops and taps "Lisa punkt" (add point); the point goes where the
  phone is. Fewer, cleaner points; good for areas.
- **Track:** the app adds points by itself while the user walks (for example every few metres).
  Good for long, winding lines.

A GPS point can snap to an outline like a clicked point does, so a point laid down next to a
boundary corner lands on the corner.

### Notes

- Browser Geolocation API (`watchPosition`, high accuracy). It needs HTTPS, so it only works
  once the app is served over HTTPS (localhost is fine for testing).
- GPS under trees is often off by 5–15 m. Show the current accuracy, and skip or warn about
  points with poor accuracy.
- Show the user's position (and the accuracy circle) on the map while measuring.
- The phone screen may turn off while walking; the Screen Wake Lock API can keep it on.
- The results are ordinary lines and areas, so they are saved with the chat like other
  measurements (spec 11).
- The map panel must work well on a phone for this to be usable.

### Open questions

- Tap to add, track, or both? Which one for which tool?
- Smooth or thin out the track points?
- What happens if the user walks off the map's current scope (another cadastral unit)?
- Pause and resume a walk?

## 2. Company properties

Sookurg grows from a chat into a company-wide tool. A company (a forest management firm, a
timber buyer, a consultancy) has its own properties (kinnistud). Opening one shows a lot of data
about it and its map, and the chat is there for questions about it.

### Two parts of the app

- **Company properties (new):** the company's own list of properties, with a page for each. This
  is the main screen for daily work.
- **Lookup (today's app, unchanged):** the chat and map as they are now, for gathering
  information about any property that is not the company's: a property for sale, a neighbour, a
  possible client. Chats and measurements are saved per chat, as now.

### The property page

- The map with the property's cadastral units and stands.
- A data overview: area and forest area, stands by species and age, nature protection, valid
  forest notifications (idea 4).
- The company's measurements and notes on the property (ideas 1 and 3). They are saved to the
  property, not to a chat, so everyone in the company sees the same ones.
- A chat about the property: Sookurg already knows which property it is, so a user can just ask
  "Millised eraldised on raieküpsed?" (which stands are ready for felling?). The property's
  chats can be shared within the company.

### Company and members

- A company has members; its properties, measurements, notes and property chats belong to the
  company, not to one user.
- Roles: an admin manages the property list and the members; a member uses them.
- Later: groups or labels on properties (by client, region or forester).

### How properties get on the list

Always added by the company, never by Sookurg on its own:

- **Search** on the list page, using the search we already have: kinnistu number, cadastral
  number, or name and place.
- **Import** many kinnistu or cadastral numbers at once (CSV), as a company may have hundreds.
- **From lookup:** a "Lisa ettevõtte kinnistute hulka" (add to the company's properties) button
  on a property shown in the lookup map.

The whole property (kinnistu) is added, not single cadastral units. The public data doesn't show
owners of private land, so the list is the company's own word; nothing depends on checking it.
Only the reference is stored (kinnistu number plus the company's own name or note for it); the
registry data is fetched as now.

### Decisions

- **Snapshot:** a property's data is kept as a snapshot, not fetched live on every visit. The
  page shows when the snapshot was taken, and a user can refresh it.
- **Every user belongs to a company.** There are no users without one.
- **Lookup measurements stay with the chat:** adding a property from lookup doesn't move them.

### Questions across all the company's properties

The snapshots are in the database, so Sookurg can answer about all the company's properties at
once without calling the registries. Examples:

- **Overview:** "Kui palju metsamaad meil kokku on, puuliikide kaupa?" (how much forest land do
  we have, by species?), age structure, which properties have the most spruce (bark beetle risk).
- **Felling planning:** "Millised eraldised jõuavad järgmise 5 aasta jooksul raievanusesse?"
  (which stands reach felling age in the next 5 years?), where the mature pine is.
- **Notifications (idea 4):** which valid notifications expire in the next 3 months; which
  mature stands have no notification.
- **Restrictions:** which properties have protected areas or key habitats, and how much area.
- **Data age:** stands whose inventory is older than 10 years (inventory data is valid for 10
  years), so a new inventory is due.
- **Changes:** "Mis on viimasest uuendusest muutunud?" (what changed since the last refresh?):
  new notifications, updated stands, new protection.
- **Own records (ideas 1 and 3):** where windthrow was noted, all measured felling areas.

Whether volumes can be summed depends on what the register gives (*verify*); felling age
depends on species and site quality.

### Database tools

These questions need a new kind of tool that reads the company's snapshots instead of a WFS
service. A few general tools with filters, not one tool per question:

- `summarize_stands`: totals over the company's stands, filtered (species, age, site type,
  property, inventory date) and grouped (by species, age class, property).
- `list_stands`: the matching stands themselves, e.g. reaching felling age within N years.
- `list_notifications`: notifications, filtered by work type, validity, expiry date.
- `list_protection`: protected areas and key habitats on the properties, with their area.
- `snapshot_changes`: what changed between a property's last two snapshots.
- `search_records`: the company's notes and measurements, by text, kind, property or date.

Rules, like the tools we have now:

- The model never writes SQL. Tools take validated, typed inputs and build the queries
  themselves (the same reason we validate before building CQL filters).
- Every query is scoped by the user's company, like conversations are scoped by `user_id` now.
- Results are compact (totals, top rows); geometry goes to the map, not the model.
- The map needs a new scope for results across many properties (e.g. `ettevote:<id>`), as the
  current scopes are one unit, one property or search matches.

### Open questions

- Which tools first? `summarize_stands` and `list_notifications` probably answer the most.
- Should the answer say how old the snapshots behind it are, when some are old?

## 3. Notes on the map

The user can put a short note on a spot on the map: "tormimurd" (windthrow), "kraav kinni
kasvanud" (the ditch has overgrown), "noorendik vajab hooldust" (the young stand needs tending).

### What it does

- **By clicking:** pick the note tool, click a spot on the map, write the note.
- **By GPS:** in the forest, tap "Lisa märge siia" (add a note here) and the note goes where the
  phone is (shares the GPS position with idea 1).
- The note shows on the map as a marker; clicking it shows the text and date, and lets the user
  edit, move or delete it.
- The note knows which stand and cadastral unit it lies in, so it can be listed by stand.

### Notes

- The register stays the source of truth: notes are only the user's own record next to it.
- Saved like measurements: with the company's property (idea 2), or with the chat in lookup.

### Open questions

- Can a note have a photo?
- Should Sookurg see the notes and mention them in answers, or are they only for the user?
- Do notes and measurements share one tool menu and one list?

## 4. Forest notifications (metsateatised)

> **Mostly done in [spec 13](../specs/13-forest-notifications.md):** valid notifications in the
> unit and property answers, and a "Metsateatised" map layer with a legend and popups. They
> turned out to be found by shape, not by `katastri_nr` (see `docs/data-notes.md` §7), and
> `raadatud_metsateatised` is not public (401). Still ideas: the **history** from
> `teatis_arhiiv` and **search across land** (both below).

A forest owner has to file a forest notification before most fellings; Keskkonnaamet decides
on it and a valid one is in effect for a set time. The forest register publishes them, so
Sookurg can show which cadastral units and properties have them, on the map and in answers.

### The data (checked 2026-11-21)

Same forest register WFS as the stands (`gsavalik.envir.ee/geoserver/metsaregister/ows`):

- `metsaregister:teatis`: valid notifications, about 153,000. Each has a polygon and
  `teatise_nr`, `kinnistu_nr`, `kinnistu_nimetus`, `katastri_nr`, `kvartali_nr`, `eraldise_nr`
  (stand), `pindala` (ha), `too_kood` (work type, e.g. `LR` lageraie / clear-cut),
  `raiutav_maht` (m³ to fell, often empty), `otsus` (decision, e.g. `JAH`), `otsuse_pohjendus`,
  `otsus_kinnitatud_kp` (decision date), `kehtiv_kuni` (valid until; about two years after the
  decision in the samples).
- `metsaregister:teatis_arhiiv`: old versions, about 822,000, with `arhiveerimise_aeg`.
- `metsaregister:raadatud_metsateatised`: same fields; probably notifications for raadamine
  (clearing forest land for another use). *Verify* what it holds.

Records carry `katastri_nr` and `kinnistu_nr`, so they fit the map's scopes: filter by the
cadastral unit or the property, like the stands.

### What it does

- **In answers:** Sookurg mentions valid notifications when it describes a cadastral unit or a
  property: "Eraldisele 23 on kehtiv lageraie teatis (1,61 ha, 522 m³), kehtib 16.06.2028-ni."
  (Stand 23 has a valid clear-cut notification, 1.61 ha, 522 m³, valid until 16 June 2028.)
- **On the map:** a layer with the notification areas, coloured by work type, with a popup
  (number, work type, area, volume, valid until). Like the protection layer, it could load from a
  map endpoint rather than as a map event.
- **History:** from the archive, what was notified on the land before ("2019: harvendusraie on
  stands 4 and 5").
- **Search across land (later):** "which properties in Tõrva vald have a valid clear-cut
  notification?" Useful for timber buyers. The layer has no county or municipality field, so it
  needs a spatial filter (BBOX or the municipality's shape).

### Open questions

- Is it a new tool, or added to the `get_cadastral_unit` / `get_property` results like
  protection?
- The full list of `too_kood` codes and `otsus` values: is there a code list (`kl_*`) for them,
  or do we keep our own?
- Show only valid notifications by default, with the archive on request?
