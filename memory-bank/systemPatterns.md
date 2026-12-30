# System Patterns

## Architecture
```
frontend/ (static, :8080)  --fetch JSON-->  backend/ FastAPI (:8000)  -->  SQLite (backend/data/app.db)
                                                                     -->  media files (backend/media/)
```
Both bind 0.0.0.0 so phones on the LAN can use them; in Docker / cloud PaaS (`FMI_SERVE_FRONTEND=1`), FastAPI mounts `frontend/` on the same `$PORT` and `frontend/js/api.js` uses same-origin `""` (while `:8080` still points to `:8000`).
CORS: no wildcard. Two-server mode allows localhost / private-LAN origins (or the explicit `FMI_CORS_ORIGINS` list) with credentials; single-port mode needs none.

## Accounts, isolation, quotas, security (`services/auth.py`, `scope.py`, `security.py`, `services/quota.py`, `routers/auth.py`)
- **Accounts only.** `User` (email unique, scrypt `password_hash`, `token_version`, optional `quota_mb`). Old `FMI_AUTH_MODE` / household password / `FMI_HOME_IPS` / `AuthConfig` are gone.
- **Sign-up is two steps:** `POST /api/auth/signup` stores an `EmailCode` (purpose `signup`, password hash, HMAC-hashed 6-digit code, 15 min, 5 attempts, 60 s resend cooldown) and emails it; NO `User` exists yet. `POST /api/auth/verify` creates the `User` + first home and signs in. Forgot password = same code flow (`/forgot`, `/reset`, purpose `reset`). Responses never reveal whether an e-mail exists.
- **Mail** (`services/mail.py`): `FMI_MAIL_BACKEND` = `console` (default; logs the code, dev only) | `smtp` | `file` (JSON lines; used by tests/e2e). Sent via BackgroundTasks; failures are logged without the code. Every message is multipart: the original plain text plus a themed HTML alternative (table layout, inline styles, website colours `#faf6f0`/`#fffdf9`/`#b84a24`, big monospace code panel; invite gets an accent button to login/signup). User-controlled invite fields are HTML-escaped; tests in `tests/test_mail.py`.
- **Sessions:** stateless HMAC tokens `{uid, exp, tv}` (`tv` = `User.token_version`; password change / `signout` bumps it). `fmi_session` cookie (`HttpOnly`, `SameSite=Lax`, `Secure` on https) + `Authorization: Bearer`; `?auth=` only in two-server mode (`serve_frontend` false) for `<img>`/download links. Key from `FMI_SECRET_KEY` or the `ServerSecret` row.
- **Isolation is automatic** (`scope.py`): `get_session` (from `current_user`) calls `scope_session(session, user.id)`, setting `info["owner_id"]`; a `do_orm_execute` listener adds `with_loader_criteria(model.owner_id == owner)` to every SELECT/UPDATE/DELETE on `OWNED_MODELS` (Home, Location, Floor, Item, Photo, AppConfig) and `before_flush` stamps `owner_id` on new rows. Another account's row is a 404. `get_db` is the UNSCOPED session (auth routes, `/l/{code}` before the user is known). `Location (owner_id, code)` is unique per owner; the QR stays `/l/<code>` and resolves in the scanner's account (signed out -> `login.html?scan=CODE`).
- **Quotas** (`services/quota.py`): per-account photo bytes (`Photo.bytes`, `Location.photo_bytes`, default `FMI_USER_QUOTA_MB`=200, override `User.quota_mb`), max items/places/homes, photos per item, per-minute upload limiter, free-disk guard, decompression-bomb (megapixel) check BEFORE decoding, per-user account/pending-signup caps. Photos live in `media/u<id>/...`; deleting an account removes rows + folder (`delete_user_data`).
- **Rate limits** (`services/ratelimit.py`, in-memory, single worker): login per IP and per e-mail, signup per IP, code tries, mail per e-mail, forgot, password change, uploads. Client IP only trusts `FMI_TRUSTED_PROXIES`.
- **HTTP hardening** (`security.py`, pure ASGI middleware): CSP (`default-src 'self'`, no inline script/style; API origin allowed in two-server mode, `serve_frontend.py --api-port`), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, Permissions-Policy (`camera=(self)`), COOP/CORP (COOP only over https), HSTS on https, `Cache-Control: no-store` on `/api/`, Origin/Sec-Fetch-Site check on unsafe methods, body-size limits, CORS without wildcard, optional `FMI_ALLOWED_HOSTS`, `/docs` off unless `FMI_ENABLE_DOCS`.
- **Text hygiene:** `schemas.strip_unsafe` removes control + bidi/zero-width characters from names/hints/tags; tags capped (30 x 40 chars). Frontend: `h()` uses `textContent`; `html:` accepts only static `<svg>` markup (`trustedSvg`); styles via `style.cssText` (CSP forbids `style=""` attributes).
- **Legacy DB:** `archive_legacy_sqlite()` (in `init_db`) renames an old single-user DB + media to `*.legacy-<stamp>` and starts empty.
- **Administrators** (`routers/admin.py`, `require_admin`): `User.is_superadmin` (site administrator, renamed from `is_admin` by `migrations.ensure_user_columns`) / `User.disabled`. `GET /api/admin/overview|users`, `PATCH /api/admin/users/{id}` (`quota_mb`, `use_default_quota`, `disabled`, `is_superadmin`), `POST /api/admin/users/{id}/signout`. Overview only: user rows + per-owner COUNT/SUM, never content (admin still gets 404 on others' places/items/photos). Guards: at least one active admin always remains, no self-disable; disabling bumps `token_version`, `user_from_token` and login refuse disabled users (same generic login error), forgot/reset skip them. Only an admin can grant/remove admin; the first one comes from the CLI. Frontend: `admin-users.html` + `js/admin-users.js`; burger menu shows "Administration" when `/api/auth/status` says `is_superadmin` (menu label "Site administration").
- CLI: `backend/scripts/manage_users.py list|create|make-superadmin|remove-superadmin|disable|enable|quota|signout|delete`.

##Backend (`backend/app/`)
- `models.py` Location (room|container, self-referencing parent_id; rooms carry `floor_id`, `plan_unplaced`, `plan_x/y/w/h`, `door_side`, `door_offset`, `doors_json` with optional door `width`; direct room containers also use room-relative `plan_x/y/w/h`, `plan_rot` 0/90/180/270, and `plan_unplaced`; `map_row/map_col` are legacy and unused), Floor (name, level, optional `stairs_x/y` + `stairs_json` for multiple upward/downward staircases), Item, Photo, User, EmailCode, ServerSecret, AppConfig (one row per account, via `/api/settings` and `admin.html` = "Settings": `map_max_zoom`, `photo_max_px`, `photo_quality`).
- `schemas.py` request/response models (IDs are ints; `MapLayoutUpdate`/`PlanSlotIn`/`ContainerSlotIn`/`RoomDoor` for the floor & room-interior plans, `Floor*`/`FloorStair` for floors).
- `routers/locations.py`, `routers/items.py`; `services/codes.py` (code generator),
  `services/tree.py` (breadcrumb, descendants), `services/serialize.py`, `services/ai.py` (stub).
- `database.py`: `init_db` = archive a legacy DB, then `create_all`. The old `ensure_*` SQLite migrations were removed (no legacy data is migrated). There is no automatic migration for future model changes: add columns by hand or via a new helper, and run `init_db()` once on the real DB after a model change.
- `routers/floors.py` + `services/floors.py`: floors CRUD (`GET /api/floors` creates "Ground floor" if none; delete 409 while rooms are on it or if it is the last floor); grid constants GRID_W 40 x GRID_H 28, MIN_ROOM 2, DOOR_LEN 3 (clamped to 2 on narrow 2-unit walls), STAIRS_W 3 x STAIRS_H 4 (`stair_dims(rot)` swaps to 4 x 3 when `rot` is 90 or 270).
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
`services/photos.py`: upload -> Pillow verify, EXIF-transpose, RGB -> `<subdir>/<stem>-<token>.jpg` (`<= photo_max_px`, default `1600px`, configurable `600..2400px` at `photo_quality` `50..95`, default `85` via `AppConfig` / `/api/settings` / `admin.html`)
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
`js/map.js` (`map.html`: dedicated 2D 40x28 grid editor with Clear all rooms / Remove from map via `plan_unplaced`, exact Width x Length inputs, overlap-tolerant dragging checked on Save, floor CRUD, stairs, undo: `remember()` before each change; furniture removal is kept in the `removed` set and deleted by `deleteRemoved()` before positions are saved; history is cleared on Save and floor removal),
one script per page. User text is only inserted via textContent (no innerHTML). Auth pages: `login`, `signup`, `verify`, `forgot` (public) and `account`; shared helpers in `js/authkit.js`. `api.js` keeps the token in localStorage only in two-server mode, and resets/sets `fmi_active_home_id` on every sign-in (home ids are per account).

## 3D models (`services/modelfiles.py`, `routers/models3d.py`, `routers/admin_models.py`, `frontend/js/model3d.js`)
- Private `Model3D` (owner-scoped like everything else) and global `PublicModel` (no `owner_id`, read with `get_db`). Copy on publish; places point at one or the other (`Location.model_id|public_model_id`, mutually exclusive, no FKs, detach by bulk UPDATE).
- Sprite sheet = N frames (16) x `cols`, drawn in the browser with an OrthographicCamera whose view matrix equals the map projection (`S_X`, `S_Y`, `ISO_Z` from `isoconst.js`). Frame = `round((cam.yawDeg + place.rot) / (360/frames)) % frames`. Scale = fit inside the place rectangle, uniform, optional height cap under stairs.
- Admin routes are the one place `get_db` may read owned rows: Model3D only, always logged. Everything else stays hidden from administrators.
- Frontend never inserts the model name with innerHTML; GLB is parsed in the browser only (blob/data URLs only, WASM-free formats).

## 3D map drawing (`js/minimap.js`)
- Every solid in the scene (walls, partitions, windows, door posts/leaf, stairs, furniture, models) has a 3D box and is ordered by `isosort.sortBoxes`; flat ground (floor, door swing) goes in `floorLayer`. Do not go back to sorting by centre depth; a new solid needs a box.
- Height: `heightScale(cab)` from `plan_height`; built-in shapes stretch through `zAt()`, the pin follows (`interiorItemTopZ`), under-stairs furniture stays capped. Sprites are orthographic and cannot be stretched in 2D: `modelstretch.js` re-renders the GLB at 64 angles (cached per file + percent; the saved 16-angle sheet shows until ready). The same redraw happens when the camera is between saved angles, so turning is fine-grained.
- Camera: no lock. Sideways pointer drag rotates (`touch-action: pan-y` when not zoomed), snaps to 5.625 degrees on release (22.5 if `detailUnavailable()`).

## Shared homes and roles
- `Home.owner_id` = the account that owns/pays for the home. EVERY row inside a home (Location, Floor, Item, Photo) carries `home_id` and an `owner_id` equal to the HOME OWNER (not the uploader), so quotas/counts stay per owner (`services/quota.py`, counts use `fmi_unscoped`).
- `HomeMember(home_id, user_id|None, email, role admin|editor|viewer, status invited|active, invited_by)`; `user_id` is NULL while an invitation waits for that address to sign up (`services/members.attach_pending_invites` runs in `/api/auth/verify` and leaves the row `invited`). `scope.reload_scope` loads ONLY `status == "active"` rows, so an invited person sees nothing; they answer through `routers/invitations.py` (`GET /api/invitations`, `POST /{id}/accept`, `DELETE /{id}` = decline; only the invitee, others get 404). Invited rows count toward the 4-person limit and the admin can cancel them with the normal remove route.
- Default home: `User.default_home_id` (no FK), `PUT /api/homes/default {home_id}` (active members only, else 404), `HomeOut.is_default`; `services/homes.default_home_id()` = chosen home if still reachable, else first owned, else first joined (also what `default_home()` uses when a request names no home). Frontend: `api.js` sign-in sets the active home to the default, `homes.js` falls back to it, `ui.js` switcher shows a star + "Make this my starting home", `account.js` has a "Starting home" card, `js/invitations.js` renders the Accept/Decline cards on `home.js`, menu shows "Invitations (n)". Unique per (home, email). Max people per home = `FMI_MAX_MEMBERS_PER_HOME` (4), pending included.
- `scope.py`: a session is scoped to a person; it loads `{home_id: role}` and `{home_id: owner}` into `session.info` and filters every query by `home_id IN (my homes)`. `before_flush` stamps new rows with the home's owner and refuses writes unless admin/editor (403 viewer, 404 non-member). Renaming a home needs admin; deleting one needs the owner. `HomeMember` is NOT auto-filtered: `routers/members.py` checks the caller's role itself. After changing memberships call `scope.reload_scope(session)`.
- Routes: `GET/POST /api/homes/{id}/members`, `PATCH/DELETE /api/homes/{id}/members/{member_id}`, `DELETE .../members/me` (leave). Owner can't be demoted/removed/leave. Invite reply is identical for known and unknown addresses (rate limited, `FMI_INVITES_PER_HOUR`); the admin's own list does show "waiting to sign up".
- Place codes unique per `(home_id, code)`; photos live in `media/h<home_id>/...`; `migrations.upgrade()` (called by `init_db`) converts old databases (renames `is_admin`, adds `photo.home_id`, backfills `home_id`, makes owners admins, rebuilds `location` for the new unique key, moves `u<id>/` photo folders). Tested in `tests/test_migrations.py`.
- Frontend: `home-members.html` / `js/home-members.js` (Sharing page), `homes.js` `syncReadOnly()` sets `html.read-only` for viewers (CSS hides `.needs-edit`; `button()` auto-tags links to add/edit/bulk/restore pages; write pages show `html.view-only-page` + a note). The server still enforces.
- Ownership transfer: `POST /api/homes/{id}/transfer {member_id, password, leave}` (`members.owner_router`, `services/transfer.py`): owner only, password (rate-limited like other password checks), target must be an active member with an account; `ensure_new_owner_can_afford` refuses (409, names the limit: storage, items, places, homes owned); one transaction: `Home.owner_id`, `restamp_owner` (Location/Floor/Item/Photo `owner_id`), target -> admin, optional removal of the old owner's membership; `send_transfer_notice` email. Photo files are per home so nothing moves. Account deletion (`DELETE /api/auth/account`) returns 409 naming owned homes that others use unless `delete_shared`; CLI `delete --delete-shared`. UI: "Make owner" on the Sharing page, shared homes listed in the delete-account dialog.
- Not built yet: scan "Which home?" chooser (a label code found in several homes opens the first), site-settings caps editable by the site administrator, hiding the floor-plan edit controls for viewers.
