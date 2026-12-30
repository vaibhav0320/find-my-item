# Progress

## Works
- **Map editor undo (`?v=30`):** unsaved layout, added and removed furniture can be taken back; nothing after Save.
- **Uploaded models while turning (`?v=29`):** 64 angles drawn in the browser on first drag; 16 saved ones until ready.
- **Place page card (`?v=29`):** photo left half, details and actions right half, bulk actions under "More options" (`placeCard()` in `location.js`).
- **3D map (`?v=27`):** box-based draw order (`isosort.js`), furniture/model height 50-200% (`Location.plan_height`), rotate by dragging or buttons with no lock. 391 backend tests, 65 http + 8 https browser checks. Real-phone touch not tested. Older notes below about the `Locked`/`Lock` button are superseded.
- **Ownership transfer:** Make owner (password, quota check, charged to new owner, optional leave, email); account deletion blocked for shared owned homes unless handed over or deleted for everyone. `tests/test_transfer.py`.
- **Invitation answers + starting home:** invited people accept or decline first (nothing visible before), `tests/test_sharing.py` (23 tests), e2e steps for accept, starting home, decline.
- **Sharing homes:** invite by email as editor/viewer, change roles, remove, leave; viewers get a view-only UI; per-home roles enforced server-side; 4 people per home; `tests/test_sharing.py` (17), `tests/test_migrations.py` (2), e2e "sharing:" steps. Missing: ownership transfer, account-deletion rules for shared homes, scan "Which home?" chooser, site settings.
- **Themed HTML emails:** signup/reset code and home-share invite emails are multipart (plain text kept) with a branded HTML version matching the website theme (cream/terracotta, big code panel, invite button); `backend/tests/test_mail.py`.
- **3D model library:** upload `.glb` (private), share request -> admin approval -> public library, per-place "3D look", sprite rendering on the iso map, admin page (`admin-models.html`: review queue, library, every account's private models, activity log). Backend `routers/models3d.py`, `routers/admin_models.py`, `services/modelfiles.py`, `tests/test_models3d.py` (49 tests); e2e covers the whole flow. Details in `activeContext.md`.
- **Landing page (`welcome.html`, assets `?v=18`):** Apple-style public page (frosted nav, hero with phone mockup, 8-card feature bento covering search, 3D map, floor-plan editor, nested places, QR labels, photos, bulk add/move, editing; how-it-works, accessibility text-size demo, privacy, CTA). Signed-out `/` -> `welcome.html`; signed-in `/` -> home. Checked in headless Chrome at 390px and desktop (no sideways scroll, no console errors). Note: `scripts/e2e/run.sh` calls `manage_users.py make-admin`, which no longer exists (now `make-superadmin`), so the e2e suite cannot start until that is fixed; the e2e step for signed-out `/` was updated to expect `welcome.html` but has not been run. Also `tests/test_migrations.py` has 2 failures (`location.plan_unplaced` NOT NULL) unrelated to the landing page.
- **Multi-user accounts (current auth model):** sign up with e-mail + password + emailed 6-digit code (account created only after the code), sign in, forgot password by code, My account page (storage meter, counts, change password, download my data, delete account), per-account data isolation (`scope.py`), per-account quotas and abuse limits, security headers/CSP/CSRF checks, `manage_users.py`. Administrators (overview, quotas, switch off/on, grant admin): see systemPatterns. 283 backend tests, 48 browser checks (+ 8 HTTPS) all passing. Older notes below that mention the household password, `home_bypass`, `AuthConfig` or "Outside-home password" are SUPERSEDED.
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
- Tests: see the accounts line above (backend + browser + HTTPS suites).
- Backup download (`GET /api/backup`, icon button inside `admin.html`) and "Recently added" API (`/api/items?sort=recent&limit=`).
- Labels need no reprint after data loss or IP changes: QR holds `/l/{code}` (no IP), and printed label cards show only the QR code + code heading; unknown code -> "Bring this place back" (`restore.html`,
  `POST /api/locations/restore`).
- Home floor plan & UI updates:
  - **Highlighted 3D Map Pin**: viewing an item (`item.html`) or selecting/pinning an item from `All items` (`items.html`), `Search` (`search.html`, including multi-select checkboxes), or `Location` (`location.html`) drops a glowing pulsing target ring + vertical stem + bobbing teardrop pin + callout pill directly onto the exact 3D shelf/sofa/cabinet/room (`computePinAnchor` + `mapEl.setPin(...)`), with multi-floor pin badges.
  - **Top-Right Burger Menu & Icon-First Admin Panel (`admin.html` / `GET,PATCH /api/settings`)**: top-right `Menu` burger icon opens a popup with `Admin` (and `Sign out` when outside home Wi-Fi), keeping Home clean; `admin.html` consolidates **Outside-home password** (icon-only `edit` pencil button), **Backup** (icon-only `download` button), **Map max zoom**, and **Photo uploads** (`photo_max_px` + `photo_quality`) with compact labels, status chips, and icon-only `save` / `rotateLeft` buttons.
  - Streamlined `frontend/js/minimap.js` with floor pills, **360° rotatable 3D cutaway camera + `Locked`/`Lock` button** (Locked by default; smooth drag + `Rotate left` / `Rotate right` / `Reset angle` buttons when unlocked; dynamic cutaway walls on camera-facing sides), bounded zoom controls, and `Edit map` link on Home.
  - Mobile-friendly tight `viewBox` framing + edge-to-edge mobile card layout, and compact foreshortened room labels (`.iso-ground-name`, `.iso-ground-code`, `.iso-ground-here`) stuck directly onto each room's floor inside SVG `<a class="plan-room plan-room-ground">`.
  - Manageable interior items (`Shelf`, `Table`, `Desk`, `Sofa`, `Bed`, `Wardrobe`, `Cupboard`, `Cabinet`, `Drawer`, `Box`) as unified Places inside rooms (`Location.plan_x/y/w/h/rot` via `MapLayoutUpdate.containers`): 3D miniature models for open shelves, 4-leg tables, oriented sofas & beds, and cabinets, zoomed **"Arrange inside `<Room>`"** mode (`map.html?room=<id>`), `+ Add shelf / furniture`, and direct **`Remove`** buttons (with `confirmSheet`) on placed/hidden room items & `edit.html?place=`.
  - Multiple customizable 3D doors per room (`Location.doors_json` / `RoomDoor` with optional `width`: Narrow 2 / Standard 3 / Wide 4, full wall cutouts, 3D jamb posts, floor swing arcs, and panelled leaves).
  - Directional, rotatable (`0°/90°/180°/270°`, `3×4` or `4×3`), clickable stairs (`Floor.stairs_json` / `FloorStair` with `direction: "up" | "down"` and `rot`) + **open under-stairs space**: upward stairs render hollow angled treads so shelves/cabinets tuck cleanly underneath (`underStairsFreeRect` + `+ Add shelf under stairs` in `map.html`).
  - Dedicated `frontend/map.html` / `frontend/js/map.js` 2D editor (`40×28` floor grid + zoomed `room.w × room.h` inside-room grid, `MIN_ROOM = 2`, `Location.plan_unplaced`, exact dimension steppers, door wall/size/slide controls, directional stairs, non-blocking drag with overlap check on Save).
  - Home (`frontend/js/home.js`): 3D map at top, all rooms inside a collapsible `<details class="rooms-expander">`, stats/search/scan `.hero-card` moved to bottom, `Recently added` removed.
  - Location tiles (`locationTile`): 50% cover image / 50% Name + total items.
  - Item rows (`itemRow`): larger `4.75rem` (`84px`) thumbnails and full exact path (`Floor › Room (Code) › Cabinet (Code) ...` via `ItemOut.floor_name` + `formatItemPath`).
- **Authentication & Docker / Cloud support (`?v=10`)**:
  - Passwordless on home Wi-Fi (`FMI_AUTH_MODE=home_bypass`), household password required from public internet, tunnels (`cloudflared`, Tailscale Funnel, Caddy/Nginx), and cloud/Docker deployments (`FMI_AUTH_MODE=always`, optional `FMI_HOME_IPS`).
  - `AuthConfig` salted `scrypt` password storage + `FMI_AUTH_PASSWORD` env override, fail-closed public guard (`403` when unset), per-visitor-IP rate limiting (`429`), HMAC session cookie + Bearer + `?auth=` media/QR/backup support, and `/l/{code}` -> `login.html?scan={code}` flow.
  - Accessible `login.html` (`Show`/`Hide` password, 30-day remember checkbox) + Outside-home password dialog inside `admin.html` + top-right burger `Sign out` + single-port `Dockerfile` / `docker-compose.yml` (`FMI_SERVE_FRONTEND=1`, `/data` volume).
- **Adhoc / unplaced items (`?v=14`)**:
  - Items can be created, bulk-created, edited, or unassigned with `location_id = None` (including before any rooms exist), with automatic SQLite schema migration (`ensure_item_nullable_location`), `GET /api/items?unplaced=true`, full searchability (`name`, `notes`, `tags`, plus `"adhoc"` / `"unassigned"`), `"No place assigned yet"` badges across lists/detail views, Home `"N without a place"` pill, and 1-tap assignment via `edit.html` or `bulk-move.html`.
- 180 backend tests (`pytest`), 35 HTTP browser E2E checks (`scripts/e2e/run.sh`), and 7 HTTPS browser E2E checks (`scripts/e2e/run.sh --https`) all passing.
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

## Known limits (accounts)
- Rate limiters are in memory: run ONE server process.
- Per-e-mail login lockout can be used to lock a victim out for a few minutes (accepted trade-off).
- Real e-mail delivery (SMTP, spam folders) and real phones are not covered by the automated tests.
- There is no import: "Download my data" is a safe copy (data.json + photos), not a restorable backup. Old single-user data sits in `*.legacy-<stamp>` next to the new database.
