# Active Context

## Latest: undo for map edits (assets `?v=30`, not committed)
- `map.html`: Undo button next to Save (also Cmd/Ctrl+Z) covers layout edits, furniture/rooms added in the editor (deleted again, unless something was stored in them since) and furniture removals (only deleted on Save). Saving empties the undo list; so does removing a floor, which saves all changes first and says so. Floor add/rename are still immediate and not undoable. Cancel/leaving keeps added pieces and does not delete removed ones; "Reset to automatic" keeps removed pieces too.
- Verified: e2e http (67) + https (8). Not tested on a real phone. Backend unchanged, backend tests not rerun.

## Latest: uploaded models turn in small steps (assets `?v=29`, not committed)
- Cause of the jumping: the saved sprite sheet has 16 angles (22.5 degrees). `js/modelstretch.js` now redraws from the `.glb` at 64 angles (5.6 degrees) when the map is at an angle between saved pictures, or the model has a custom height. No server or data change. `<image>` elements are reused between redraws; drag release snaps to 5.6 degrees (22.5 if the device cannot draw). `matchFront` compares all four sides.
- Verified: e2e http (66) + https (8). Not tested on a real phone. The local DB had no uploaded models.
- Also uncommitted in the working tree: a place-page card redesign from another chat (`location.js`, `styles.css`, e2e edits).

## Latest: single card on the place page (assets now `?v=29`, not committed)
- `location.js` `placeCard()`: photo in the left half (full photo, 3:4), name/code/details and all actions in the right half; bulk add/move under a "More options" `<details>`. Short labels: Add item, Add furniture / Add shelf or box, Edit details, Print label, Arrange map / Turn on map, Remove place. CSS `.place-card*` stacks the photo above via a container query (extra large text).
- Only the place page changed (user's choice); item page, tiles and item lists are unchanged.
- Verified: 65 http e2e checks on HEAD + this change only (screenshots at 390px in 3 text sizes and at 320px), then 66 on the working tree together with a separate `modelstretch.js`/`minimap.js` edit made in parallel. Not run: https e2e, backend tests (no backend change).

## Latest: 3D map draw order, furniture height, rotate without unlocking (assets `?v=27`, not committed)
- **Draw order:** `js/isosort.js` sorts real 3D boxes (screen overlap + separating axis + topological sort) instead of centre depth, so items by a wall no longer paint over it. After a drag the angle snaps to 22.5 degrees.
- **Height:** `Location.plan_height` (50-200%, NULL = 100), "Height %" control in "Arrange inside room". Width/Depth unchanged (user's choice: models keep their shape). Uploaded models are redrawn in the browser (`js/modelstretch.js`, `model3d.makeSprites({stretch})`, `matchFront`).
- **Rotation:** lock button removed; sideways drag turns, up/down swipe scrolls, buttons always shown; zoomed = drag pans.
- Verified: 391 backend tests, e2e http (65) + https (8) green, no console errors. NOT tested on a real phone (touch). A small overlap may show mid-drag.
- Also fixed: long e-mail addresses widened `admin-models.html` (`overflow-wrap: anywhere`).

## Latest: ownership transfer + shared-home account deletion (assets `?v=24`)
- Owner hands a home to a member (password, quota checks, atomic, email); owner can't delete the account while others use an owned home unless they delete it for everyone. 378 backend tests (`tests/test_transfer.py`, 12), e2e http + https green. Still open: scan "Which home?" chooser, site settings page, viewer UI still shows the floor-plan edit controls, item moves between homes of different owners don't re-check quota/move files. Occasional e2e flake: right after sign-out the login page may not have rendered `.auth-link` yet (steps "forgot password" / "delete account" failed once, passed on rerun).

## Latest: accept/decline invitations + default home (assets `?v=23`)
- Invited people see nothing until they accept (`HomeMember.status`), Accept/Decline cards on the Home page + menu entry; "starting home" (`User.default_home_id`) chosen under the switcher or on My account and used at sign-in. 365 backend tests; e2e http run with the new sharing steps green. Details in `systemPatterns.md`.

## Latest: invite people to a home (assets `?v=21`)
- Home owners/admins invite by email (Editor/Viewer) on `home-members.html`; existing accounts get access at once, new addresses attach at sign-up; 4 people per home; invite email (HTML + text) via `send_invite`. Roles enforced in `scope.py`, quotas charged to the owner, per-home place codes/photo folders, migrations in `app/migrations.py`. Details in `systemPatterns.md` ("Shared homes and roles").
- Verified: 358 backend tests, e2e http run with 5 new sharing steps all passing, https run green. Not built yet: ownership transfer, shared-home rules at account deletion, scan chooser, site settings page (see systemPatterns).

## Latest: themed HTML email templates
- `services/mail.py` now sends multipart mail: existing plain text + themed HTML alternative for signup/reset codes and home-share invites (warm cream `#faf6f0`, surface `#fffdf9`, terracotta `#b84a24` header, large monospace code panel, invite CTA button; inline styles + tables for email clients, no external assets). Invite fields are HTML-escaped. `tests/test_mail.py` (5 tests); full backend suite 358 passed; previews rendered headlessly and checked visually. Real Brevo inbox rendering not yet exercised.

## Current focus
**3D model library (done, assets `?v=19`).** People upload their own `.glb` furniture models (sofa, lamp, bed...), the browser turns them into a 16-angle sprite sheet that matches the map's isometric projection, and places use them instead of the plain box shape. No scanning / model creation in the app.
- Two stores: private `Model3D` (owner-scoped, in `OWNED_MODELS`) and global `PublicModel` (`pending|public|rejected`, NO `owner_id`, unscoped). Publishing = "Share with everyone" request -> an administrator approves -> files are COPIED into `media/models/public/` (so deleting the private one never breaks the public one). `Location.model_id` / `public_model_id` (no FKs; deleting/unpublishing detaches places with a bulk UPDATE so they fall back to the box).
- Deliberate exception to "admins never read owned content": administrators can preview/download/delete every account's private MODELS (nothing else). Logged in `ModelAdminLog`. Frontend `st.is_superadmin` (the backend field; the old `is_admin` reads in `ui.js`/`admin-users.js` were a bug and were fixed).
- Server only validates and stores (`services/modelfiles.py`: GLB header/length/JSON chunk, no external URIs, no Draco/Meshopt/KTX2 because CSP forbids WASM, sprite re-encoded to PNG with Pillow, `ModelMeta` with `extra="forbid"`). Limits in `config.py`/`.env.example` (own model quota, separate from photos; public copies do not count).
- Frontend: `vendor/three-bundle.js` (tree-shaken three.js, loaded lazily with `import()`), `js/model3d.js` (loader + viewer + sprite renderer; GLTFLoader forced to `<img>`/TextureLoader so no `blob:` in `connect-src`), `modelfit.js`/`isoconst.js` (shared projection constants, pure fit/frame maths), `modelpicker.js` (thumb, "3D look" dialog, `askText`), pages `models`, `model-new`, `model-view`, `admin-models`. Map: `minimap.js` `buildModelGroup` draws one sheet frame in a nested `<svg viewBox>`, an invisible convex-hull hit polygon, footprint ring when "you are here", falls back to boxes if the image fails. Entry points: `edit.html?place=` ("Choose a 3D look") and the selected-item panel of `map.js`.
- New furniture types: Chair, Lamp, Rug, TV unit, Fridge, Plant (`BOX_HEIGHTS` in `minimap.js` for the plain-box look).
- Verified in headless Chrome (SwiftShader flags are in `browser_test.cjs`): textured GLB preview, upload, picker, sprite on the map (alignment looks right), share/approve/delete, no CSP violations. 335 backend tests: 333 pass; the 2 `tests/test_migrations.py` failures (`location.plan_unplaced` NOT NULL in the old-layout rebuild) pre-date this work.
- e2e fixes done on the way: `run.sh` now uses `make-superadmin`; sign-out lands on `welcome.html`; `go()` retries when a redirect destroys the page; failures print the URL and save `FAIL-n.png`.
- Not built / limits: GLB only, 16 angles (rotation snaps to 90 degrees anyway), no notice to an owner whose model an administrator deleted, a person whose share was refused sees the reason only on My models.

## Previous focus (admin users)
**Admin role (done, `?v=17`).** `User.is_admin` is exposed to the frontend as `is_superadmin`. `routers/admin.py`, `admin-users.html`, CLI `make-superadmin|remove-superadmin|disable|enable`. Admins see totals only, never content (except 3D models, see above).

## Previous focus (accounts)
**Multi-user accounts + security hardening (done, `?v=16`).** The app now has accounts instead of the shared household password:
- Backend: `User`/`EmailCode`/`ServerSecret` models, `owner_id` on every owned table with automatic scoping (`app/scope.py`), `routers/auth.py` (signup -> verify -> login/logout/password/forgot/reset/delete account), `services/{auth,mail,quota,ratelimit}.py`, `app/security.py` (CSP, CSRF origin check, body limits, CORS), `backend/scripts/manage_users.py`.
- Frontend: `login`/`signup`/`verify`/`forgot`/`account` pages, `js/authkit.js`, burger menu = who am I + My account + Settings (was Admin) + Sign out; `admin.html` lost the outside-home password row; `html:` in `h()` only accepts static SVG; styles through `style.cssText`; `fmi_active_home_id` is set at sign-in.
- Old single-user database was archived (`backend/data/app.db.legacy-*`, `backend/media.legacy-*`) on first start; users start fresh.
- Next ideas: SMTP smoke test with a real mailbox, optional admin page for quotas, import of "Download my data" zips, shared homes between accounts.
- Everything below this line is older history; anything about the household password / `home_bypass` / `AuthConfig` is superseded.

## Previous focus
Adhoc / unplaced items (`Item.location_id` nullable, searchable, filterable, and assignable anytime) completed (`?v=14`):
- **Adhoc Items Without a Place (`backend/app/models.py`, `backend/app/database.py`, `backend/app/schemas.py`, `backend/app/routers/items.py`, `backend/app/routers/search.py`, `frontend/js/*`)**:
  - `Item.location_id` is now `int | None = None`; `ensure_item_nullable_location(engine)` in `database.py` safely upgrades legacy SQLite `item` tables (`NOT NULL` -> nullable via atomic 12-step table rebuild preserving rows and indexes).
  - API: `POST /api/items`, `POST /api/items/bulk`, `POST /api/items/move`, and `PATCH /api/items/{id}` accept `location_id: null` (or omitted on create), and `GET /api/items?unplaced=true` returns items without a place.
  - Search (`GET /api/search?q=`): adhoc items match on name, notes, and tags at normal ranks (`0..2`) and also match `"adhoc"` / `"unassigned"` (`rank 3`) while never matching room/cabinet filters like `"blanket loft"`.
  - Frontend (`?v=14`): `add.html` works even with zero rooms and offers `"In a room or cabinet"` vs `"No place yet (adhoc)"` pills; `item.html` renders `"No place assigned yet"` + `"Put it in a place"` button (omitting the 3D map pin card); `items.html` adds a `"No place assigned yet (N)"` filter (`?filter=unplaced`); `home.js` includes adhoc items in total counts + shows a `"N without a place"` stat pill; `placepicker.js` (`allowNone: true`) supports keeping/clearing/assigning places across `edit.html`, `bulk-add.html`, and `bulk-move.html`.
- Top-right burger menu (`Menu`), clean Home page, and sharp icon-first Household Admin Panel (`admin.html` / `/api/settings` + Outside-home password + Backup + photo size/quality + 3D map zoom) completed (`?v=13`):
- **Top-Right Burger Menu & Clean Home (`frontend/js/ui.js`, `frontend/js/home.js`, `frontend/css/styles.css`)**:
  - `mountShell` renders a `44×44` burger button (`button[aria-label="Menu"]`, hidden when `hideTabs` is true on `login.html`) at the far top-right of `.header-top` (next to `[A][A][A]`), opening a right-aligned `.burger-popup` menu with **Admin** (`admin.html`) and — when signed in from outside home Wi-Fi — **Sign out** (`confirmSheet` + logout).
  - Removed inline `Admin panel`, `Save a backup copy`, `Set outside-home password`, and `Sign out` buttons from `frontend/js/home.js` so Home stays clean for everyday household browsing (`Map of your home`, `All rooms`, `Search` / `Scan`, and `Print labels`).
  - Added `::view-transition { pointer-events: none; }` so rapid taps right after Cross-Document View Transitions are never swallowed by the animation overlay.
- **Icon-First Household Admin Panel & App Settings (`backend/app/models.py`, `backend/app/routers/settings.py`, `backend/app/services/photos.py`, `frontend/admin.html`, `frontend/js/admin.js`, `frontend/js/api.js`)**:
  - Single-row `AppConfig` SQLModel table (`id=1`, `map_max_zoom: float = 2.5` bounded `1.0..4.0`, `photo_max_px: int = 1600` bounded `600..2400`, `photo_quality: int = 85` bounded `50..95`) with `ensure_appconfig_columns(engine)` and protected `GET /api/settings` + `PATCH /api/settings` endpoints.
  - `services/photos.py` `get_photo_settings(session)` + `save_upload(..., max_px, quality)` applies the configured pixel cap (`LANCZOS`) and JPEG quality to newly uploaded or replaced location & item photos while keeping crisp `160×160` list thumbnails.
  - **`Admin`** (`admin.html` / `frontend/js/admin.js`) uses concise labels, compact chips, and **icon-only action buttons** (`iconOnly: true` with `aria-label` + `title`):
    - **Outside-home password** row + status chip + icon-only `edit` pencil button (opens compact `.auth-modal` with icon-only `save` / `close` buttons).
    - **Backup (`DB + photos`)** row + icon-only `download` button (`api.backupUrl()`).
    - **Server settings** header with icon-only `rotateLeft` (Reset to defaults) and primary `save` (Save settings) buttons, **Map max zoom** (`Off` .. `400%` pills + `−`/`+` icon stepper), and **Photo uploads** (`800`–`2000` px pills + `−`/`+` stepper, `65%`–`92%` quality pills + `−`/`+` stepper).
- **Bounded Pinch-to-Zoom on `homeMinimap` (`frontend/js/minimap.js`, `frontend/css/styles.css`)**:
  - Replaced fixed `175%` toggle with continuous `zoomScale` bounded to `[1.0, maxZoom]` (`clampZoom`, `computeZoomScroll`, `applyZoomInPlace` scaling `planEl.style.width` in place around the pinch midpoint / cursor without rebuilding DOM mid-gesture; hides/disables zoom cleanly when `maxZoom === 1.0`).
  - Supports 2-finger mobile touch pinch (leaving 1-finger page scroll and 1-finger map pan native, and yielding cleanly from 1-finger unlocked rotation when a second finger touches down), iOS Safari gesture guards, trackpad pinch (`ctrlKey`/`metaKey` wheel), desktop mouse drag-to-pan, and accessible `.minimap-zoom-group` (`−`, `125%`–`400%` reset pill, `+`) + `+`/`-`/`0` keyboard shortcuts.
- **Conditional household authentication (passwordless on home Wi-Fi, password-protected on public internet & cloud) + single-port Docker/cloud deployment (`?v=10`)**:
  - **Home-Bypass + Public/Cloud Authentication (`backend/app/services/auth.py`, `backend/app/routers/auth.py`, `backend/app/models.py`, `backend/app/main.py`)**:
  - `FMI_AUTH_MODE=home_bypass` (default for home server): requests from private LAN/loopback need zero auth, while direct public IPs and local tunnels/reverse-proxies (`CF-Connecting-IP`, `Fly-Client-IP`, `X-Forwarded-For`, `X-Real-IP`, `Forwarded`, `Tailscale-Funnel-Request`) require the household password.
  - `FMI_AUTH_MODE=always` (default in `Dockerfile` / cloud providers where `10.x`/`172.x` are provider networks): requires auth everywhere except explicit `FMI_HOME_IPS` (validated via right-to-left `FMI_TRUSTED_PROXIES` stripping).
  - Fails closed (`403`) on untrusted networks until `FMI_AUTH_PASSWORD` or UI-saved password (`AuthConfig` salted `scrypt`) is set; per-visitor-IP rate limiting (`5` failures / `5 min` -> `429`); HMAC-signed session tokens (`fmi_session` `HttpOnly` cookie + `Bearer` + `?auth=` media/QR/backup fallback) embed a password fingerprint so changing the password invalidates old sessions immediately.
  - `/l/{code}` redirects signed-out public scans to `login.html?scan={code}` without leaking DB existence, then opens the scanned place right after unlocking.
- **Elder-Friendly Sign-In & Cloud/Docker Support (`frontend/login.html`, `frontend/js/login.js`, `frontend/js/api.js`, `frontend/js/home.js`, `Dockerfile`, `docker-compose.yml`)**:
  - `login.html` offers big tap targets, `Show`/`Hide` password toggle (`passwordField` in `ui.js`), *"Keep me signed in on this device"* (30 days), hidden bottom tabs while locked, and zero horizontal scroll at 390px `text-xlarge`.
  - Home has **"Set outside-home password"** / **"Outside-home password"** modal (`.auth-modal`) and **"Sign out"** (with `confirmSheet` when connected from outside home).
  - `api.js` uses `:8000` when served on `:8080` and same-origin `""` otherwise, pairing with `FMI_SERVE_FRONTEND=1` in `Dockerfile` / `docker-compose.yml` for single-port cloud PaaS deployments (`/data` volume).
- **Highlighted 3D Map Pin When an Item Is Selected (`frontend/js/minimap.js`, `frontend/js/ui.js`, `frontend/js/item.js`, `frontend/js/items.js`, `frontend/js/search.js`, `frontend/js/location.js`, `frontend/css/styles.css`)**:
  - `homeMinimap` renders a dedicated `pinLayer` **above** `sceneLayer` so walls never hide the pin: a pulsing isometric target ring (`.iso-pin-pulse` / `.iso-pin-ring`) on the exact 3D surface (`interiorItemTopZ` / `computePinAnchor` — sofa, shelf, table, bed, loft, under-stairs shelf, or room floor center), a vertical guide stem, a bobbing highlighted teardrop map pin (`.iso-map-pin-bob`), and a floating `.plan-pin-callout` badge showing the item name + container code (`BED-L1`).
  - Multi-floor homes mark the pinned floor's tab with a pin icon (`.pill.has-pin`) and show a 1-tap `.minimap-pin-jump` banner if viewing another floor; `root.setPin(...)` retargets the pin live without recreating the map card.
  - Opening any item (`item.html`) pins it automatically; on **All items** (`items.html`), **Search** (`search.html` — both via the `Map`/`Pinned` button on `itemRow` and when ticking checkboxes in `"Choose items to move"`), and **Place** (`location.html`), selecting an item spotlights it on the 3D map with the highlighted pin.
- **Removing Sofas, Shelves, Tables & Cabinets Directly (`frontend/js/map.js`, `frontend/js/edit.js`, `frontend/js/location.js`)**:
  - Added red **`Remove`** button (with `confirmSheet` + `DELETE /api/locations/{id}` and clear `409` error display if non-empty) on both the selected item card inside `map.html` (`Inside <Room>`) and on each row in `Hidden from <Room> map`, plus keyboard `Delete`/`Backspace` shortcut on focused `.plan-furn` elements.
  - Added **`Remove this place`** button on `edit.html?place=<id>` (`frontend/js/edit.js`) and **`Arrange room map`** deep-link (`map.html?room=<id>`) + clearer furniture wording (`"On the floor (cabinets, shelves & furniture)"`) + `errorBox()` (replacing `alert`) on `location.html` (`frontend/js/location.js`).
- **Rotatable Stairs & Shelves Under Stairs (`backend/app/*`, `frontend/js/minimap.js`, `frontend/js/map.js`, `frontend/css/styles.css`)**:
  - `FloorStair` gained `rot: 0 | 90 | 180 | 270 = 0` (`stair_dims(rot)` swaps footprint between `3×4` and `4×3`, omitting `"rot"` when `0`). `map.html` gained **`Rotate stairs 90°`** button + keyboard `R` shortcut + oriented `3×4`/`4×3` stair glyphs and heading labels.
  - Upward (`"up"`) 3D stairs now render **open-underneath angled treads** (`zBot = max(0, zTop - 0.36) .. zTop` up to `1.98`) instead of solid blocks down to `z = 0`, leaving the raised upper half (`underStairsFreeRect(st)`) visibly open underneath while only `stairEntryKeepoutRect(st)` blocks the low entry steps.
  - Floor shelves/cabinets overlapping an upward staircase automatically cap height (`0.92` with 2 shelf tiers) and depth-sort cleanly beneath the elevated treads; `Inside <Room>` highlights **Under-stairs space** (`.plan-room-understair-zone`) and offers a 1-tap **`Add shelf under stairs`** button when open space overlaps the room.
- **360° Rotatable 3D Map + Lock Button (`frontend/js/minimap.js`)**: Camera yaw (`fmi_map_yaw_deg` in `localStorage`, default `45°`) is **Locked by default** (`Locked` button in `.minimap-actions`) so mobile scrolling never spins the map accidentally. Unlocking (`Lock` + `.minimap-rotate-bar`) enables smooth 360° pointer-drag rotation in place (`populateIsoScene` updates SVG contents without rebuilding `viewportEl` mid-drag) plus accessible `Rotate left` (`-45°`), `Rotate right` (`+45°`), and `Reset angle` buttons. Exterior walls facing the camera smoothly lower to cutaway height (`WALL_CUT_H = 0.56`) so items on all 4 walls (`N/E/S/W`) become unobstructed as you rotate.
- **Manageable Doors, Shelves, Tables, Sofas, Beds & Cabinets (`backend/app/*`, `frontend/js/minimap.js`, `frontend/js/map.js`, `frontend/js/ui.js`)**:
  - `CABINET_TYPES` expanded with `Table`, `Desk`, `Sofa`, `Bed` (alongside `Shelf`, `Wardrobe`, `Cupboard`, `Cabinet`, `Drawer`, `Box`, `Other`) as unified `Location` places inside rooms so they can both render as 3D models and hold searchable items.
  - `RoomDoor` supports optional custom `width` (`Narrow 2`, `Standard 3`, `Wide 4`), and `Location` gained `plan_rot` (`0 | 90 | 180 | 270`) + room-relative `plan_x/y/w/h` for direct room children via `MapLayoutUpdate.containers` (`PUT /api/locations/map-layout`, overlap-checked per `(room, tier)` so `Loft`/`Wall` units can sit above `Floor` sofas/tables).
  - Dedicated miniature 3D builders render open tiered shelves, 4-leg tables/desks, oriented sofas (seat + backrest + armrests), oriented beds (frame + mattress + headboard + pillow), wardrobes, drawers, wall units, and lofts, all clickable to open `location.html?id=...`.
  - `map.html` (`frontend/js/map.js`) gained Door Size pills and a zoomed **"Arrange inside `<Room>`"** 2D room grid (`room.w × room.h`) with drag/resize, `Rotate 90°`, `Auto-place`, `Hide from map`, and `+ Add shelf / furniture`.
- **Mobile-first large 3D map & ground-attached labels**: Tight `viewBox` framing, `Zoom +` / `Fit` toggle, and foreshortened room labels stuck directly onto each room's floor (`z = 0.02`).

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


## Latest: landing page
- Added `frontend/welcome.html`, `js/welcome.js`, `css/welcome.css`; `api.js` treats `welcome` as public and sends signed-out visits of plain `index.html` there; assets bumped to `?v=18`; backend test `test_landing_page_is_public_and_gets_the_strict_headers`.
- Next: fix `make-admin` -> `make-superadmin` in `scripts/e2e/run.sh`, then run the e2e suite; fix the 2 migration test failures.
