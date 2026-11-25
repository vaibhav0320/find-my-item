# System Patterns

## Architecture
```
frontend/ (static, :8080)  --fetch JSON-->  backend/ FastAPI (:8000)  -->  SQLite (backend/data/app.db)
                                                                     -->  media files (backend/media/)
```
Both bind 0.0.0.0 so phones on the LAN can use them. CORS is open (`FMI_CORS_ORIGINS`).
API base in the frontend = same host, port 8000 (`frontend/js/api.js`, override `js/config.js`).

##Backend (`backend/app/`)
- `models.py` Location (room|container, self-referencing parent_id; rooms also carry `floor_id`, `plan_unplaced`, `plan_x/y/w/h`, `door_side`, `door_offset`, `doors_json` for multiple doors per room; `map_row/map_col` are legacy and unused), Floor (name, level, optional `stairs_x/y` + `stairs_json` for multiple upward/downward staircases), Item, Photo.
- `schemas.py` request/response models (IDs are ints; `MapLayoutUpdate`/`PlanSlotIn`/`RoomDoor` for the floor plan, `Floor*`/`FloorStair` for floors).
- `routers/locations.py`, `routers/items.py`; `services/codes.py` (code generator),
  `services/tree.py` (breadcrumb, descendants), `services/serialize.py`, `services/ai.py` (stub).
- `database.py` `ensure_location_columns` and `ensure_floor_columns` add newer `Location` / `Floor` columns to existing SQLite DBs on startup (idempotent; tests that use the real DB file need `init_db()` run once after a model change).
- `routers/floors.py` + `services/floors.py`: floors CRUD (`GET /api/floors` creates "Ground floor" if none; delete 409 while rooms are on it or if it is the last floor); grid constants GRID_W 40 x GRID_H 28, MIN_ROOM 2, DOOR_LEN 3 (clamped to 2 on narrow 2-unit walls), STAIRS_W 3 x STAIRS_H 4.
- Tests use an in-memory SQLite via dependency override (`tests/conftest.py`); TestClient is used
  WITHOUT `with` so the lifespan never touches the real DB.

## Location codes (server-assigned, never reused: highest+1)
Room `BED`; floor `BED-1`; loft `BED-L1`; wall `BED-W1`; inside a cabinet `PARENT.n` (`BED-1.1`).
Position is only meaningful for direct children of a room and is immutable (baked into the code).

## API notes
- `GET /api/locations?parent_id=null|<id>` (omit = all); `GET /api/locations/next-code?parent_id&position`
  (declared before `/{id}`); delete returns 409 if the place has children or items.
- Location/Item responses include `has_photo` + `thumb_url` (null until Phase 3).

## Search
`routers/search.py`: lower-cased whitespace split of `q`; each term must appear in the thing's own text OR in the
memoized `path_text` (names + codes of the place chain). Sorted by (rank, name); capped with totals returned.
Frontend (`search.js`) debounces input and drops out-of-order answers. Search -> bulk move uses `?items=` ids.

## QR flow
Label QR = `/l/{code}` (the printed code, e.g. `/l/BED-1.1`, with no IP address; labels made earlier with a full URL or `qr_token` are still accepted).
Backend `GET /l/{x}` 302-redirects to `{public_frontend_url}/location.html?id={id}`, or to `restore.html?code=` when x is a
valid code that is not in the database (data loss recovery via `POST /api/locations/restore`; parents first). `GET /api/locations/{id}/qr.png` renders it (qrcode, ECC M).
Labels are laid out and printed by the browser (`labels.html`, print CSS), showing only the QR code and `.label-code` heading; Loft cabinets get `.print-label.xl`.

## Photos
`services/photos.py`: upload -> Pillow verify, EXIF-transpose, RGB -> `<subdir>/<stem>-<token>.jpg` (<=1600px)
+ `.thumb.jpg` (160px square crop). Token in the name means URLs change on replace, so responses are cached
as immutable. Place = one photo (`Location.photo_path`); Item = many (`Photo` rows, first is the thumbnail).
Delete paths (place, item, photo, replace) also delete the files. Frontend uploads after creating the record.

## HTTPS
Optional mode switch (`FMI_HTTPS` / `--https`) applied to BOTH servers (an https page cannot call an http API). Mini-CA in
`services/tls.py`; phones trust the CA once via the plain-http setup page (`scripts/serve_frontend.py`, :8081).
`config.Settings` fills `public_*_url` with the right scheme. Real cert files (Let's Encrypt) plug in through
`FMI_TLS_CERT` / `FMI_TLS_KEY`. Nothing in the frontend is scheme-specific except `scanner.secureAddress()`.

## Scanner flow
`js/scanner.js` decodes frames with vendored jsQR; `parsePlaceToken(text)` extracts `<token>` from any
`.../l/<token>` URL (host ignored); `api.locations.byToken` resolves it. Camera needs a secure context
(`cameraProblem()` explains); every screen that scans must also offer a list/typed-code fallback.

## Frontend (`frontend/`)
Multi-page, ES modules: `js/api.js` (fetch wrapper), `js/ui.js` (h() builder, half-image locationTile, larger-thumb itemRow with full Floor + code path, shell),
`js/minimap.js` (streamlined 3D home map card showing only floor pills + 3D cutaway map + Edit map button; tap room/cabinet opens it; "You are here" on place/item pages),
`js/map.js` (`map.html`: dedicated 2D 40x28 grid editor with Clear all rooms / Remove from map via `plan_unplaced`, exact Width x Length inputs, overlap-tolerant dragging checked on Save, floor CRUD, stairs, undo),
one script per page. User text is only inserted via textContent (no innerHTML).
