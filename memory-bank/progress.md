# Progress

## Works
- Backend API: health, locations CRUD (+ next-code preview, by-token / by-code lookup, items-in-location, recursive),
  items CRUD with text filter, bulk create, bulk move, QR image endpoint, `/l/{token}` redirect, photo upload / serve /
  delete for places and items with server-made thumbnails. Codes BED / BED-1 / BED-L1 / BED-W1 / BED-1.1.
- Search: `GET /api/search?q=` (all words must match; items by name/notes/tags + place path, places by name/type/hint/code
  + ancestors; ranked, capped at 100 items / 30 places) and `GET /api/items?ids=`.
- Edit screens (`edit.html?item=` / `?place=`): items (name, qty, notes, tags, move to another place) and places
  (name, kind, hint; code + position stay fixed). Names are trimmed and can never be blank/null (create and PATCH).
- HTTPS mode (roadmap 8a): `scripts/run_backend.sh --https` + `scripts/run_frontend.sh --https`. Own mini-CA
  (`backend/app/services/tls.py`, `scripts/make_cert.sh`) -> `certs/` (git-ignored). Phones install the CA once from
  the plain-http setup page on :8081. Phone camera scanning verified end to end with a fake camera.
- Text size: three "A" buttons in every header (normal / large 22px / extra large 26px root), saved in localStorage.
- Navigation uses progressive cross-document View Transitions: the header and bottom tabs remain visually stable,
  content fades/slides gently, reduced-motion is respected, and data-loading pages show a labelled spinner.
- Frontend: Home, Search, All items, Location, Item, Add, Bulk add, Bulk move, Scan, Labels pages; real thumbnails everywhere
  (fallback icon boxes when no photo); photo pickers; photo galleries; place picker with optional label scan.
- In-page QR scanner (jsQR, vendored) with list + typed-code fallbacks.
- Tests: 108 backend tests (`backend/tests`) + 29 browser checks (`scripts/e2e/run.sh`) + 7 HTTPS browser checks
  (`scripts/e2e/run.sh --https`), all passing.
- Backup download (`GET /api/backup`, Home button) and "Recently added" on Home (`/api/items?sort=recent&limit=`).
  Backend-tested (112 tests); browser e2e not yet re-run after these.
- Labels need no reprint after data loss or IP changes: QR holds `/l/{code}` (no IP), and printed label cards show only the QR code + code heading; unknown code -> "Bring this place back" (`restore.html`,
  `POST /api/locations/restore`).
- Home floor plan & UI updates:
  - Streamlined `frontend/js/minimap.js` to show the floor list, `Zoom +` / `Fit` pan toggle (`175%` touch-scrollable `.plan-iso-viewport.is-zoomed`), and interactive 3D home map (plus `Edit map` on Home).
  - Mobile-friendly tight `viewBox` framing + edge-to-edge mobile card layout so the 3D house appears ~35–45% larger by default on phones, and compact foreshortened room labels (`.iso-ground-name`, `.iso-ground-code`, `.iso-ground-here`) stuck directly onto each room's floor inside SVG `<a class="plan-room plan-room-ground">` underneath 3D walls so labels never cover rooms behind them or steal clicks.
  - Multiple larger 3D doors per room (`Location.doors_json` / `RoomDoor`, 3-unit standard width clamped to 2 on 2-unit walls, full wall cutouts, 3D jamb posts, floor swing arcs, and inward-angled panelled leaves visible on all 4 walls).
  - Directional clickable stairs (`Floor.stairs_json` / `FloorStair` with `direction: "up" | "down"`): middle floors can show both downward sunken stairwells from the floor below and upward ascending stairs to the floor above; walls open cleanly where stairs cross or connect; tapping any 3D staircase or its compact `↑ / ↓ <Floor>` badge switches to that floor.
  - Dedicated `frontend/map.html` / `frontend/js/map.js` 2D editor (`40×28` grid, `MIN_ROOM = 2`, `Location.plan_unplaced`, exact Width & Length number inputs, `+ Add another door` + door selector + slide buttons, `+ Add stairs up ↑` / `+ Add stairs down ↓` with automatic matching return stairs on connected floors, non-blocking drag with overlap check on Save).
  - Home (`frontend/js/home.js`): 3D map at top, all rooms inside a collapsible `<details class="rooms-expander">`, stats/search/scan `.hero-card` moved to bottom, `Recently added` removed.
  - Location tiles (`locationTile`): 50% cover image / 50% Name + total items.
  - Item rows (`itemRow`): larger `4.75rem` (`84px`) thumbnails and full exact path (`Floor › Room (Code) › Cabinet (Code) ...` via `ItemOut.floor_name` + `formatItemPath`).
- 147 backend tests written (126 non-TLS unit tests verified in sandbox).
- `scripts/servers.sh start|stop|restart|status|logs [--https]`: one-command background start/stop of both servers
  (written; first run/verification pending because the shell tool hung in that session).
- Demo data script: `backend/scripts/seed_demo.py` (no photos).

## Not built yet
- Mobile app, AI, HEIC. Floor plan: freely drawn walls, corridors, per-cabinet placement.
- Not possible yet: moving a whole place (cabinet) to another room (its code is baked into its position/parent),
  editing a place's "kind" back to empty, photo reorder.

## Known issues / notes
- Location `position` cannot be edited (baked into the code).
- QR labels embed the laptop's LAN IP: a changed IP breaks printed labels (README: fixed IP + `FMI_PUBLIC_*`).
- Camera scanner needs http://localhost or HTTPS. On plain http a phone gets a message + "Open the secure version" /
  "Set it up" buttons + list fallbacks. The live camera path IS tested now, but only with Chrome's fake camera (no real
  phone / iOS Safari test yet). The e2e Chrome ignores certificate errors; trust is checked separately with Node TLS.
- Photos: uploads are read fully into memory (20 MB cap). HEIC rejected (422). `backend/media/` must be backed up
  with `backend/data/`. Orphan files only removed on explicit delete. One request per photo, after the record is created.
- Bulk add: photos are attached after the items are saved; a failed photo is reported but the items stay saved.
- Search is plain substring matching (no typo tolerance / synonyms) and recomputes in Python per request: fine at home
  scale. Move to SQLite FTS if it ever feels slow. Results beyond the caps are not reachable except by typing more words.
- All items loads every item at once (each builds breadcrumb + photo list): fine at home scale; add paging if slow.
- NOT tested: real printer output (print CSS), real phone browsers / iOS Safari, dark vs light print appearance.
- Browser test runs at a 390px phone viewport on Chrome only.
- Starlette prints a deprecation warning about httpx in tests (harmless).
