# Phase polygon search

Status: **implemented** 10 Dec 2026. The rings are the OpenStreetMap administrative outlines for DHA phases 1, 2, 4, 5, 6, 7, 7 Extension, and 8, saved in `data/dhaPhasePolygons.geojson`. The database host does not provide the PostGIS extension (`extension "postgis" is not available`), so a pin is tested against those rings in application code and the result is stored on `phase_marks`. Search uses that mark. `ST_Covers` runs only if PostGIS becomes available.

Last reviewed: 10 Dec 2026.

## Goal

A phase search returns every listing whose location lies in that DHA phase. A listing that never writes "Phase 6" still appears when its location is inside Phase 6. A listing from another phase does not.

## What search does today

`POST /api/dashboard-search` with a phase query (for example `Phase 6` or `Phase - 8`).

A row is kept when any of these is true:

- `normalized_messages.phase` equals the searched number
- `phase` through `phase_max` covers that number
- the place line (`area`, `vicinity`, `city`, `location_text`, `street_text`, `place_tags`) matches the phase wording (`phase 6`, `ph-6`, `phase vi`)

Rows that name a different phase, Defence View, Clifton, DHA City, or Bahria are removed.

Google is not called on a phase search. The hardcoded stem list in `PLACE_HOME_PHASE` (`ai/googlePhaseMap.js`) is not used to pick listings. It is used for chips and for filling a missing phase at normalize time.

Counts for user 4, property listings, checked 10 Dec 2026:

| | |
|---|---|
| Property listings | 12,164 |
| Saved pin (`geo_lat` / `geo_lng`) | 0 |
| Phase empty | 5,491 |
| WhatsApp messages | 17,010 |
| Messages with a Google Maps link | 17 |
| Messages with a coordinate pair | 4 |
| PostGIS | not installed |

A phase search looks small because a listing with an empty phase and no "phase N" in the text matches nothing. Most of those rows say a commercial, a street, or a scrap such as `DHA`, `Main road`, `P10B`, `St65`.

New normalizations already ask the model for `phase`. That value is set only when the message writes a phase. Old rows stay as they are until they are normalized again.

## What the Google test showed

Places Text Search for `DHA Phase 6 Karachi` returned one place, `D.H.A Phase 6`:

- pin `24.8010635, 67.0711555`
- a `viewport` rectangle (northeast and southwest)
- no list of commercials
- no polygon

The follow-up `commercial area DHA Phase 6 Karachi` with `location` + `radius=4500` returned one place, `Muslim Commercial Area`, whose address says Phase 6. Rahat, Bukhari, Nishat, Seher, Shahbaz, and the numbered commercials were not in that response.

The dashed outline on the Google Maps website for "Defence V" / Phase 5 is drawn by maps.google.com. The Places API does not return those vertices. Google's Place docs say `viewport` is for framing the map and must not be used as the physical boundary. Data-driven styling can draw some official boundaries in a browser map (country, city, postal code). It does not return the coordinate list, and a DHA phase is a neighborhood, which that set does not hand over.

## Proposal

### 1. Save one polygon per DHA phase first

Before any listing is tagged, store the outline of every DHA phase.

Each stored shape is a closed ring of `[longitude, latitude]` points. Search uses that ring. A rectangle made from `viewport` is not the outline: a box around the Phase 5 pin covers part of Phase 6, Clifton, and the sea, and it misses the real edge.

**Decided:** the outlines are traced from maps and saved as GeoJSON. The Places API and the `viewport` rectangle are not the source. Edges traced this way are approximate, especially where two phases share a road.

### 2. One pin per listing

A listing does not arrive with coordinates. The pin is the center of its location text, not the plot.

Reuse rule for a normalized listing:

1. Read its `area`, `phase`, and `vicinity`.
2. Look for another property that has the same location text and already has a pin.
3. If one exists, copy that pin.
4. If none exists, geocode that location text and save the pin.
5. Test the pin against the phase polygons.

**Decided:** when the message states a phase and the pin falls in a different ring, the written phase wins. Search uses the phase written on the listing.

Geocoding `Rahat Commercial, DHA, Karachi` returns the center of Rahat. Geocoding `DHA`, `Main road`, or `St65` returns a generic pin and must not be used to choose a phase. A shared road such as Khayaban-e-Ittehad has one pin and can fall in only one ring.

### 3. Existing listings: no Google calls

Do this only after the polygons from step 1 are stored.

For rows already in the database, do not call Google. Read `area`, `vicinity`, `phase`, and `location_text`.

**Decided:** if any of those fields mentions a phase, save a pin for that area name inside that phase polygon. The written phase is the only phase for that row.

If none of them mentions a phase, and the area or vicinity belongs to one phase, save that place's pin inside that phase polygon.

If none of them mentions a phase, and the name belongs to more than one phase (Ittehad as a khayaban and as Ittehad Commercial, Seher written as Phase 6 and Phase 7), mark that row in each of those phases. One pin cannot lie in two rings, so the dual mark is what search uses for that row. The pin is not what places it in both. `DHA`, `Main road`, plot codes, and street numbers alone are not those names. They stay unmarked.

One pin per area name. Rahat and Bukhari are different points, both inside the Phase 6 ring. Every listing with that same area name copies that pin. Scraps that name no phase and no known place stay unmarked. No Google call on this pass.

### 4. Phase search

A phase search returns listings marked inside that phase's territory.

When pins and rings both exist, the test is point-in-polygon: the saved pin lies inside the saved ring, or on its edge. Listings with no pin and no phase mark stay out.

### 5. Estimated coordinates from the normalizer

Optional idea: ask the model, in the same normalize call that already returns `phase`, for an estimated latitude and longitude of the listing's area.

**Recommendation:** do not use model coordinates to choose a phase. The number will be a plausible Karachi point, not a measured one. A few hundred metres puts a Phase 5 commercial inside the Phase 6 ring, and later searches trust that pin. Keep the model's `phase` field. Get a pin only from a reused pin or from geocoding a specific place name.

## Suggested order once this draft is accepted

1. Agree the polygon source and store one ring per phase. Nothing else starts before this.
2. Mark existing listings from `phase` / `area` / `vicinity` only. No Google calls on this pass.
3. For new listings, copy a pin when the same location text already has one. Geocode only a specific place name that has never been geocoded. Skip generic text.
4. Point the phase search at the stored territory: phase mark, and point-in-polygon where a pin exists.
5. Do not ask the model for coordinates. Pin a new row from the `phase`, `area`, and `vicinity` it already returns.

## Decisions

Tick and edit these before implementation.

- [x] Polygon source: traced from maps and saved as GeoJSON. Viewport rectangles stay rejected.
- [x] Phases to draw: every DHA Karachi phase that has a real outline. That is 1, 2, 4, 5, 6, 7, 7 Extension, and 8. Phase 3 is skipped because it has no commercial territory. Add a phase here if this list is short.
- [x] A written phase beats the ring. If the message says Phase 8 and the pin sits in the Phase 6 ring, search keeps Phase 8.
- [x] Existing rows that mention a phase in `area`, `vicinity`, `phase`, or `location_text`: no Google call. Save that area's pin inside that phase polygon. Phase search includes them.
- [x] Existing rows that never mention a phase, but whose area or vicinity belongs to one phase: pin that place inside its phase polygon too.
- [x] One pin per area name, inside that phase ring. Listings with the same area name share that pin. Not one pin for the whole phase.
- [x] A name with no written phase that belongs to more than one phase is marked in each of those phases. Search uses that dual mark. The pin is not required to fall in both rings.
- [x] New rows: the model already returns `phase`, `area`, and `vicinity`. Pin from those keys. Do not ask the model for coordinates. Reuse the pin when that area name already has one. Call Google only when that area name has never been pinned.
- [x] `DHA`, `Main road`, plot codes, and street numbers alone are not marked and not geocoded. Only a name that belongs to more than one phase, with no phase written on the row, is marked in each of those phases.
- [x] Model-estimated coordinates: off.
- [x] Backfill is limited to user 4.
- [x] PostGIS: requested. The host refused `CREATE EXTENSION postgis`. Search uses `phase_marks`, which is the same ring test saved on the row. `ST_Covers` is in the search query and stays off until the extension exists.

## Out of scope until this file says otherwise

- No code changes, no deploy, and no Google calls from this draft.
- No use of `PLACE_HOME_PHASE` as the search rule unless a decision above adopts a named place list for the existing-row pass.
- No treating the Maps website outline, or the `viewport` from Text Search, as a stored polygon.
- Price parsing (`425/-Lac`) and the 20-minute normalize delay are separate and are not part of this plan.
