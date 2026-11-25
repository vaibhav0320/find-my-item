# Active Context

## Current focus
3D home model & mobile map UX upgraded:
- **Mobile-first large 3D map & ground-attached labels**: Tightened isometric `viewBox` framing to exact projected room/stair geometry (`~35–45%` larger house on mobile), edge-to-edge mobile card padding (`@media screen and (max-width: 35rem)`), and added a `Zoom +` / `Fit` toggle button (`.minimap-zoom-btn` -> `175%` touch-pan viewport `.plan-iso-viewport.is-zoomed`). Replaced floating HTML `.plan-room-3d` overlay cards (which covered rooms behind them and blocked taps) with compact foreshortened SVG labels (`.iso-ground-name`, `.iso-ground-code`, `.iso-ground-here`) painted directly onto each room's wooden floor inside `<a class="plan-room plan-room-ground">` underneath `sceneLayer`, plus shrunk `.plan-stair-3d` pills so stairs never obscure neighboring rooms.
- **Multiple larger doors & directional clickable stairs**: Rooms support multiple doors (`doors` array / `doors_json`), wider 3-unit doors (`DOOR = 3`, full wall cutouts, 3D jambs, swing arc, inward-angled panelled leaf), clean wall openings for stairs, distinct 3D upward (`↑`) vs downward (`↓`) staircases so middle floors can show both directions, and clickable stairs/badges that switch directly to the connected floor.

## Recent changes
- Phase 0/1: scaffold, locations/items CRUD, cabinet codes, browse/add UI.
- QR + labels, All items page, in-page scanner, photos (see systemPatterns.md).
- **Bulk add/move (step 5):**
  - API: `POST /api/items/bulk` (1-100 rows, all-or-nothing, returns items in request order) and
    `POST /api/items/move` (`item_ids`, `location_id`; dedupes ids; 404 + nothing moved if any id is missing).
  - Frontend: `bulk-add.html`/`js/bulk-add.js` (rows with name / stepper / optional photo, Enter = next row,
    paste-a-list parser `parseLine`, photos uploaded by index after the bulk create, confirmation screen),
    `bulk-move.html`/`js/bulk-move.js` (source place, scope pills "right there" / "everything inside",
    big tick rows, Tick all/none, destination place, confirm() sentence, result screen; supports `?from=` and `?to=`),
    `js/placepicker.js` (select + Scan-the-label button, placeholder so nothing is preselected by accident).
    Place page has a "Many items at once" section; Add page has a card linking to both.
  - Shared helpers moved into `ui.js`: `stepper`, `errorBox`, `submitWith`, `fill`.
- **Browser e2e test added:** `scripts/e2e/run.sh` (puppeteer-core + system Chrome, throwaway DB, 15 flow checks, fails on
  stray null/undefined text and console errors). It found 5 real bugs that API tests and syntax checks missed (below).
- **Search (step 6):**
  - API: `routers/search.py` `GET /api/search?q=` -> `{query, items, places, item_total, place_total}`. Every typed
    word must match. Item text = name + notes + tags; place text = name/type/hint/code. A word may also match the
    names/codes of the place path (so "blanket loft" works). Rank: exact code / name prefix, then own fields, then
    path-only; ties by name. Caps: 100 items, 30 places (totals returned so the UI can say "showing first N").
    `GET /api/items?ids=1,2,3` added (422 on bad input).
  - Frontend: `search.html` / `js/search.js` (search-as-you-type, 300 ms debounce, `?q=` kept in the URL, stale answers
    ignored via a sequence counter, Places as tiles + Things as rows). "Choose items to move" turns rows into check rows and
    goes to `bulk-move.html?items=1,2,3`; bulk-move has a "picked" mode there (no source picker, all ticked, paths shown,
    confirm text has no "from"). Tabs are now Home, Search, All items, Add, Scan; **Labels has no tab** - it is a
    "Print labels" button on Home (labels.js uses activeTab "home"). `api.search`, `api.items.list(opts)`.
- **Polish (step 7):**
  - Backend hardening found while planning the edit screens: `PATCH {"name": null}` on a place/item hit a NOT NULL
    column (500), and a name of only spaces was accepted (items saved `""`). Now `schemas.clean_name` / `blank_to_none`
    validators trim names (422 if blank) and turn blank notes / hint / type into null; routers reject explicit null
    for name / quantity / location_id. `tests/test_edit.py` (19 tests) covers all of it.
  - `edit.html` / `js/edit.js`: one page for `?item=ID` and `?place=ID`; item edit reuses `placePicker` so editing
    is also how you move one item; place edit shows the immutable code. Entry points: "Change details or move it"
    (item page), "Change name or details" (place page). `api.items.update`, `api.locations.update`.
  - Text size: `ui.js` applies the saved class (`text-large` / `text-xlarge` on `<html>`) at import time; the control
    is in `mountShell`'s header. CSS is inside `@media screen` so printed labels are unaffected; tab captions use fixed
    px so five tabs still fit at 390px. `field()` and `CABINET_TYPES` moved into `ui.js` (shared by add + edit).
- **HTTPS (8a):**
  - Why: `getUserMedia` needs a secure context, and an https page may only call an https API (mixed content), so BOTH
    servers switch together. Same ports (8000 API, 8080 web); `api.js` already builds the API URL from the page scheme.
  - `services/tls.py` = home-made mini CA (like mkcert): `rootCA.pem`/`rootCA-key.pem` once, `server.pem`/`server-key.pem`
    re-made any time (ECDSA P-256, SAN = localhost, 127.0.0.1, ::1, LAN IP, `--host` extras, 800 days < Apple's 825 limit).
    Re-running keeps the CA, so phones need no new setup after an IP change. `scripts/make_cert.sh [--host X] [--new-ca]`.
    Keys are chmod 600 and `certs/` is git-ignored. `cryptography==50.0.1` added to requirements.
  - `config.py`: `https`, `tls_cert`, `tls_key` settings; public QR URLs default to https when `https` is on
    (a model_validator fills them, explicit `FMI_PUBLIC_*` wins). `run_backend.sh` / `run_frontend.sh` read these via
    `app.config.settings` (so backend/.env works, not just exported vars) and auto-make certs only when the cert path is
    the default `certs/server.pem`; a custom (Let's Encrypt) path that is missing is an error.
  - `scripts/serve_frontend.py`: static server with optional TLS (handshake in the worker thread) + a plain-HTTP
    phone-setup listener on :8081 that serves ONLY the instructions page and the public `/ca.crt` (Host header validated
    and escaped; tests try key/path-traversal fetches). Used by e2e for both modes too.
  - Frontend: `scanner.js` `secureAddress()` / `secureButtons()` -> on a non-secure page the scan screen and place picker
    show "Open the secure version of this page" + "First time on this phone? Set it up" instead of a dead end.
  - Old printed labels encode `http://`; after switching modes labels must be reprinted (in-app scanning still reads them:
    only `/l/<token>` matters).
  - Real domain later: Let's Encrypt via DNS-01, set `FMI_HTTPS`, `FMI_TLS_CERT`, `FMI_TLS_KEY`, `FMI_PUBLIC_*` (README).
  - e2e `run.sh --https`: temp certs, TLS servers, Chrome fake camera (`--use-file-for-fake-video-capture` with an MJPEG of a
    place's QR from `e2e/make_qr_video.py`) -> the scanner really reads the label and opens the place.
- **Apple HIG pass (frontend only):** `viewport-fit=cover` + safe-area padding (sides and bottom), theme-color (light/dark),
  manifest.json + apple web-app meta (Home Screen install; no PNG apple-touch-icon yet), tab captions now in `rem`
  (0.85 / 0.78 / 0.7) instead of px, small text raised to 0.9rem, active tab has a top bar + `aria-current`, selected pills
  show a tick, press feedback on buttons, `dvh` limits. Native `confirm()` replaced by `confirmSheet()` in `ui.js`
  (red destructive button, Cancel focused, Escape closes); e2e auto-presses it via a MutationObserver. `submitWith` shows
  "Saving…". Form inputs got autocapitalize/autocorrect/enterkeyhint. `<main>` no longer `aria-live`.
  Cross-document View Transitions keep the header and bottom tabs visually stable while page content gently changes;
  unsupported browsers retain normal navigation, reduced-motion disables the animation, and initial data loads use a
  labelled spinner instead of raw "Loading…" text.
  Not done: PNG touch icon, moving the "A" buttons out of the header, camera-permission pre-explainer.
- **Backup + recently added (extras):**
  - `GET /api/backup` (`routers/backup.py`) streams a zip: `app.db` (sqlite backup API, consistent while in use) +
    `media/...`. Temp files are removed after the response. Home has a "Save a backup copy" link (`api.backupUrl()`).
  - `GET /api/items?sort=recent&limit=N` (limit 1-500, sort `name` default | `recent`). Home shows "Recently added"
    (5 newest, optional: a failure there does not hide rooms).
  - NOT yet run in the browser e2e (ports 8000/8080 were held by the user's own servers); run `scripts/e2e/run.sh`
    once they are stopped. Restore is manual: stop servers, unzip over `backend/data` + `backend/media`.
- **Labels survive data loss & IP changes (no reprint):**
  - QR now encodes `/l/{code}` (e.g. `/l/BED-1.1`), with no IP address and no random `qr_token`. Old URL and token labels still resolve
    (`services/tree.find_by_token_or_code`: token first, then upper-cased code; `scanner.js` `parsePlaceToken` accepts `/l/<code>`, full URLs, or bare codes).
  - Printable label cards (`frontend/js/labels.js`) display only the QR code and the code heading (`.label-code`); IP/URL text and extra lines were removed.
  - `/l/{code}` for an unknown but valid code 302s to `{frontend}/restore.html?code=CODE`; unknown 12-hex tokens stay 404.
  - `POST /api/locations/restore` `{code,name,type?,hint?}` re-creates a place under its printed code. `services/codes.parse_code`
    validates the format and derives parent code + position (BED, BED-1 / BED-L1 / BED-W1, BED-1.1...). 409 if the code exists or
    the parent is missing ("bring back BED-1 first"); 422 for a bad code. "highest+1" numbering keeps new codes from colliding.
  - Frontend: `restore.html` / `js/restore.js` (`?code=`, `&back=` = originally scanned code; walks missing parents first, then
    returns to `back`). `scanner.js`: `parsePlaceToken` accepts `.` and `-`, `looksLikeCode`, `restoreButton`; Scan page shows
    "Bring X back" when a scanned/typed code is unknown. Placepicker scans just show the error (no restore link).
  - Already-printed token labels cannot be rebuilt after a total loss: reprint once, or rely on the backup zip.
- **Home floor plan (replaced the first tap-to-swap minimap after feedback: "drag to arrange, other floors, should look like a home from above"):**
  - Backend: `Floor` table; rooms have `floor_id` (NULL = default floor, level 0), `plan_x/y/w/h` on a 24x16 grid (NULL = auto-place), `door_side` N/E/S/W + `door_offset`. `PUT /api/locations/map-layout` takes `[{id, floor_id, x,y,w,h, door_side, door_offset}]`, all-or-nothing: rooms only, min 3x3, inside the grid, door must fit its wall, no overlap on a floor (walls may touch); all-null x/y/w/h = back to automatic. Floors: `/api/floors` CRUD, stairs via PATCH (`stairs_x/y`, null clears).
  - Frontend `js/minimap.js`: HTML/CSS plan (percent positions, rem text, walls = thick borders). Floor tabs; rooms without a saved rectangle get auto-placed (first free spot, 8x6). Arrange mode (Home only): pointer-event drag (finger/mouse) to move, corner arrow to resize, door handle to move the door, plus Up/Down/Left/Right, Wider/Narrower/Taller/Shorter, door-side pills, arrow keys (Shift = resize), "Move to another floor" select, Add/Remove stairs, add/rename/remove floors, Undo, Save/Reset/Cancel. Layout changes are drafts until Save.
  - Cabinet markers inside rooms are decorative (Loft dashed, Wall bar, Floor solid; the current one pulses); the tap targets are the peek list under the plan.
  - Not done: dragging onto a floor tab (use the select), freely drawn walls/corridors, individually placed cabinets.
  - Gotchas: e2e drags need the plan scrolled into view (the mouse only reaches the viewport) and compare positions relative to the plan; run.sh now falls back to ports 18000/18080 when 8000/8080 are busy.
- 145 backend tests pass; 30/30 browser checks (`scripts/e2e/run.sh`) pass (includes a real mouse drag, overlap refusal, floor move, reset).

- **Quick server control:** `scripts/servers.sh` (start/stop/restart/status/logs, `--https` passthrough) added; README "Run" section
  updated; `.run/` git-ignored. Needs `chmod +x` and a real start/stop test (http and --https) - not yet verified.

## Bugs found by the browser test (and fixed) - avoid repeating
1. Raw `el.replaceChildren(null, ...)` prints the text "null" and does not flatten arrays (Labels page showed
   `[object HTMLDivElement]`). => ALWAYS use `fill(el, ...)` from ui.js (or `h()`), never raw `replaceChildren`.
2. CSS class `.label` was used both for form headings and printable label cards. Printable cards are now `.print-label`.
3. `.btn {display:inline-flex}` overrode the `hidden` attribute (Close-camera button showed). Fixed with a global
   `[hidden]{display:none !important}`.
4. Fixed bottom tab bar can cover a just-focused button: `html{scroll-padding-bottom:110px}`.
5. favicon 404 => `frontend/favicon.svg` linked from every page.

## Roadmap (agreed order)
1-7 done: All items, QR + labels, Photos, In-page scanner, Bulk add/move, Search, Polish (edit + text size + tests).
8a done: HTTPS for phone scanning (prototype certs).
8. Later: room sketch, mobile app, AI (`services/ai.py`), HEIC (pillow-heif), real-domain certs (documented, not exercised).

## Decisions / preferences
- User wants plan -> approval -> act; "go ahead"/"do step N"/"act step N"/"move with phase N" = approval to ACT.
  Roadmap numbers in chat refer to the list above.
- Only places get QR codes; items do not need barcodes. Bulk add uses optional images.
- HTTPS is now optional (`--https`); plain HTTP still works and stays the default. User plans a real domain later.
- Test-harness gotcha: triple-click does not select pre-filled input text in headless Chrome; use `replaceText()` in
  `browser_test.cjs` (focus + select() then type).
