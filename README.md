# Find My Item

A self-hosted home organizer: rooms, cabinets (floor / wall / loft), shelves and the items inside them.
Python API (FastAPI + SQLite) and a separate plain HTML/CSS/JS frontend designed for older and
non-technical users.

## Layout

- `backend/` – JSON REST API (`http://<laptop-ip>:8000`, docs at `/docs`)
- `frontend/` – static web app (`http://<laptop-ip>:8080`), talks to the API with `fetch()` only
- `memory-bank/` – project notes for the AI assistant; `scripts/` – start scripts

## Setup (once)

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
```

## Run

Quickest: one command starts or stops both servers in the background.

```bash
scripts/servers.sh start            # add --https for phone camera scanning
scripts/servers.sh stop
scripts/servers.sh restart [--https]
scripts/servers.sh status           # also: logs
```

Or run each in its own terminal (foreground):

```bash
scripts/run_backend.sh     # terminal 1  -> http://localhost:8000/docs
scripts/run_frontend.sh    # terminal 2  -> http://localhost:8080
```

Open `http://<your-laptop-ip>:8080` on a phone on the same Wi-Fi. The frontend finds the API on
port 8000 of the same host automatically (override in `frontend/js/config.js`).

**Want the phone camera to scan labels inside the app? Use HTTPS mode** (see "Scanning inside the app"):

```bash
scripts/run_backend.sh --https     # terminal 1  -> https://localhost:8000
scripts/run_frontend.sh --https    # terminal 2  -> https://localhost:8080
```

Optional demo data (with the backend running): `.venv/bin/python backend/scripts/seed_demo.py`

## Adding and moving many items

- **Add many items** (Add tab, or "Add many items here" on a place page): choose or scan the place, then
  fill in rows (name, how many, optional photo). Press Enter on a computer keyboard to start the next row,
  or paste a list with one item per line ("Pillow x2", "3 x Cushions"). Everything is saved together or
  not at all, then a confirmation screen appears.
- **Move items** ("Move items to another place", or "Move items into/out of here" on a place page):
  choose where they are now, tick the items (or "Tick all"), choose the new place, confirm. All items move
  together or none do. "Everything inside it too" includes items in shelves and boxes below the place.
- Places can be chosen from the list or by scanning their label (camera scanning works on the laptop only for now).

## Tests

```bash
cd backend && ../.venv/bin/python -m pytest        # API tests (fast)
scripts/e2e/run.sh                                   # real Chrome clicks through the pages
scripts/e2e/run.sh --https                           # HTTPS + a fake camera that films a QR label
```

`scripts/e2e/run.sh` needs Google Chrome (or `CHROME_PATH`), node/npm, and ports 8000 and 8080 free. It starts
a throwaway backend (temporary database and photos, your data is never touched), checks the main screens and
flows, fails on stray "null" / "undefined" text and console errors, saves screenshots to
`scripts/e2e/screenshots/`, and cleans up after itself.

## Search

The **Search** tab finds items and places as you type. Type several words and every one must match, so
`blanket loft` finds blankets that are stored in a loft. It looks at names, notes, tags, label codes
(try `BED-L1`) and the names of the rooms / cabinets an item is inside. Tap **Choose items to move** on the
results to tick items and move them to another place in one go.

## Changing things

- **An item:** open it and press **Change details or move it**. You can fix the name, how many, notes and tags,
  or choose a different place if you have moved it. Photos are changed on the item's own page.
- **A room or cabinet:** open it and press **Change name or details** (name, kind, "how to find it" tip).
  The label code never changes, so labels you have already printed keep working.
- A name cannot be left empty (or just spaces); the app tells you in plain words.

## Bigger text

The three **A** buttons at the top right of every page make the text larger. Your choice is remembered on
that phone or computer (each device has its own setting). Printed labels are not affected.

## Photos

Rooms and cabinets have one photo; items can have up to 10. Add them when creating something, or later
from its page ("Add a photo", "Change the photo", "Remove"). Every upload is turned into a resized JPEG
(max 1600px, phone rotation fixed) plus a 160px square thumbnail, stored in `backend/media/`
(back this folder up together with `backend/data/`). Lists show the thumbnail; detail pages show the big photo.
Files are limited to 20 MB. If an iPhone ever uploads HEIC directly it is rejected with a plain message
(Safari normally converts to JPEG when choosing a photo).

## QR labels

Open **Admin** from the menu (☰), tap **Print labels**, choose a room / cabinet type and press **Print**. Loft cabinets print as
extra-large labels. Scanning a label with any phone camera opens `http://<ip>:8000/l/<code>`
(for example `/l/BED-1.1`; `https://` when the servers run in HTTPS mode), which redirects to that place's page.

**If all data is ever lost you do not need to reprint labels.** The QR holds the printed code, so scanning a label of a
place that is no longer in the app opens "Bring this place back": type its name and it works again under the same code
(rooms first, then cabinets, then shelves; the app guides you). The same button appears on the Scan page. Labels printed
before this change hold a random token instead; they work while the data exists but cannot be rebuilt after a loss, so
reprint those once (or keep a copy: menu > My account > "Download my data").
**Labels remember whether they were made in HTTP or HTTPS mode: after switching, print them again.**
(Scanning inside the app still reads old labels, because it only uses the last part of the address.)

The IP inside the QR is detected automatically. **If your router gives the laptop a new IP, old
labels stop working.** Reserve a fixed IP for the laptop in your router and set
`FMI_PUBLIC_API_URL` / `FMI_PUBLIC_FRONTEND_URL` in `backend/.env` (see `backend/.env.example`).
The Labels page warns you if the QR still points at `localhost`.

## Scanning inside the app

The **Scan** tab (and the big button on Home) opens the camera, reads a place label and jumps to that
place. Under it there is always a place list and a "type the label code" box, so nothing depends on the camera.

Browsers only allow the camera on `http://localhost` or on **HTTPS** pages. On a phone using plain
`http://<laptop-ip>:8080` the camera is blocked; the page says so in plain words and offers two big buttons:
"Open the secure version of this page" and "First time on this phone? Set it up".

### Turn on HTTPS (prototype: your own certificate)

1. Start both servers in HTTPS mode (the first time this makes the certificates in `certs/` for you):
   ```bash
   scripts/run_backend.sh --https
   scripts/run_frontend.sh --https
   ```
   Use the same mode for both: a secure page may only talk to a secure API. Then open
   `https://localhost:8080` on the laptop. (Your browser shows a warning until the laptop trusts the
   certificate too. Either click through it, or trust it once on the Mac with
   `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain certs/rootCA.pem`.)
2. **Once per phone:** on the phone open `http://<laptop-ip>:8081`. That page has three big steps: download
   the certificate, switch it on (iPhone: Settings > General > About > Certificate Trust Settings; Android:
   Settings > search "CA certificate"), then open the secure app.
3. From then on `https://<laptop-ip>:8080` works on that phone with no warning and the camera opens.

How it works: `scripts/make_cert.sh` creates a small private "certificate authority" (`certs/rootCA.pem`) and a
server certificate signed by it (`certs/server.pem`), valid for `localhost`, the laptop's current IP and any
extra names (`scripts/make_cert.sh --host home.example.com`). If the laptop's IP changes, run
`scripts/make_cert.sh` again: only the server certificate is renewed, so phones that already trust the
authority need **nothing new**. Keep `certs/rootCA-key.pem` private (it is git-ignored and readable only by
you); only `rootCA.pem` is ever handed out. `scripts/make_cert.sh --new-ca` starts completely over.

### Later: a real domain and free certificates

When you own a domain, skip the home-made authority so phones need no setup at all:

1. Point a name such as `home.example.com` at the laptop's home IP in your DNS (a private IP such as
   `192.168.1.20` is fine).
2. Get a free [Let's Encrypt](https://letsencrypt.org) certificate with the **DNS challenge** (it does not need the
   laptop reachable from the internet), for example with `certbot` and your DNS provider's plugin, or `acme.sh`.
3. In `backend/.env` set:
   ```
   FMI_HTTPS=1
   FMI_TLS_CERT=/path/to/fullchain.pem
   FMI_TLS_KEY=/path/to/privkey.pem
   FMI_PUBLIC_API_URL=https://home.example.com:8000
   FMI_PUBLIC_FRONTEND_URL=https://home.example.com:8080
   ```
   and start with the same `--https` scripts. They use these files instead of `certs/`. Let's Encrypt
   certificates last 90 days: renew, then restart the two scripts. Reprint labels once (the address inside changes).

The QR reader is [jsQR](https://github.com/cozmo/jsQR) (Apache-2.0), vendored in `frontend/vendor/`.

## Accounts, security & Cloud / Docker deployment

Everyone has their **own account**: places, items and photos are private to the person who made them.

- **Sign up** (`signup.html`): e-mail + password, then a **6-digit code sent by e-mail**. The account is only created after the
  right code is typed (it works for 15 minutes; 5 wrong tries cancel it; a new code can be requested once a minute).
  **Forgot password** works the same way (code by e-mail, then a new password).
- **Sign in** (`login.html`): e-mail + password. "Keep me signed in on this device" lasts 30 days (`FMI_SESSION_DAYS`).
  Changing the password signs every other device out. Printed QR labels still work: signed out, a scan asks you to sign in and then
  opens the place in **your** account.
- **Sharing a home.** Every account has its own home and is its administrator. Menu -> **Sharing** (home administrators only can change
  things there) lets you invite another account by email as an **Editor** (add, change, move, remove) or a **Viewer** (look and search
  only). They get an email, and an **Accept / Decline** card on their Home page (also "Invitations" in the menu). Until they accept they
  cannot see anything of the home; after accepting it joins their list of homes. If the address has no account yet, the card appears
  after they sign up with it. Invitations that are not answered yet still count toward the 4 people. With several homes you can choose
  a **starting home** (the home that opens first when you sign in): under the home switcher ("Make this my starting home") or on
  **My account**. A home holds at most **4 people** (`FMI_MAX_MEMBERS_PER_HOME`, waiting invitations count) and you can send 20 invitations
  an hour. You can promote someone to administrator, remove people, and anyone except the owner can leave. The person who created a home
  owns it: it is always an administrator and its photos count toward *their* storage. Place codes are per home, so two homes can both
  have a `BED`. "Download my data" only includes homes you administer.
  **Handing a home over:** the owner opens Sharing, presses **Make owner** next to someone who has joined, and types their password.
  Its photos and counts are then charged to the new owner (refused, naming the limit, if they could not afford it); the old owner stays
  an administrator, or can tick "Also leave this home". The new owner gets an email. An owner cannot delete their account while other
  people use a home they own: hand it over first, or tick "Delete these homes for everyone too" (CLI: `manage_users.py delete you@x --delete-shared`).
- **Site administrators.** An account can be a *site administrator* (`is_superadmin`). They get **Site administration** in the menu: every account
  with its storage, counts and last sign-in, plus switching an account off/on, changing its storage limit, signing it out everywhere and
  making someone else an administrator (only an administrator can grant or remove that; the server always keeps at least one active
  administrator). Administrators **cannot** see anyone's places, things or photos. The first administrator is made on the server:
  `../.venv/bin/python scripts/manage_users.py make-superadmin you@example.com` (from `backend/`).
- **My account** (burger menu): storage used, counts, change password, **Download my data** (zip), sign out, **delete my account**.
- **Limits so nobody can abuse a public server** (all adjustable, see `backend/.env.example`): photo storage per account
  (`FMI_USER_QUOTA_MB`, default 200 MB), size of one photo, maximum pictures per item, maximum items / places / homes per account,
  uploads per minute, a refusal to fill the server's disk, a cap on sign-ups (`FMI_MAX_USERS`) and on sign-ups per visitor address.
- **Security:** passwords are stored only as scrypt hashes; sessions are signed `HttpOnly` + `SameSite` cookies (`Secure` over HTTPS);
  strict Content-Security-Policy (no inline scripts), `X-Frame-Options`, `nosniff`, HSTS over HTTPS, cross-site request check,
  request-size limits, login / code / sign-up rate limits, no "does this e-mail exist?" hints, and user text is always inserted as text
  (never as HTML). Photos are re-encoded on upload, so a file pretending to be a picture is never served as-is.
- **Sending the codes.** The default (`FMI_MAIL_BACKEND=console`) prints the e-mail in the server window: fine on your own laptop,
  but for real visitors set up SMTP (for Gmail create an "App password" and use `smtp.gmail.com`, port 587). See `backend/.env.example`.
- **Looking after accounts** (no admin web page; run on the server, from `backend/`):
  ```bash
  ../.venv/bin/python scripts/manage_users.py list
  ../.venv/bin/python scripts/manage_users.py create mum@example.com 'a good password'   # skip the e-mail step
  ../.venv/bin/python scripts/manage_users.py make-superadmin mum@example.com              # may open Site administration
  ../.venv/bin/python scripts/manage_users.py disable mum@example.com                      # cannot sign in (enable undoes it)
  ../.venv/bin/python scripts/manage_users.py quota mum@example.com 500                    # 500 MB of photos
  ../.venv/bin/python scripts/manage_users.py signout mum@example.com                      # sign out everywhere
  ../.venv/bin/python scripts/manage_users.py delete mum@example.com                       # account + all data
  ```
- **Upgrading from the single-password version:** the first start archives the old database and photos next to the new ones
  (`app.db.legacy-<date>`, `media.legacy-<date>`) and begins with an empty one. Nothing is deleted.
- **Limits of this build:** the rate limiters live in memory, so run **one** server process (the default). Real e-mail delivery
  depends on your SMTP provider.
- **Deploying to a cloud provider or Docker service provider** (Render, Fly.io, Railway, Cloud Run, DigitalOcean, VPS):
  ```bash
  FMI_SMTP_HOST=smtp.gmail.com FMI_SMTP_USER=you@gmail.com FMI_SMTP_PASSWORD="app-password" docker compose up -d --build
  ```
  `Dockerfile` sets `FMI_SERVE_FRONTEND=1` (serves both `frontend/` and `/api/*` on a single `${PORT:-8000}`) and `FMI_MAIL_BACKEND=smtp`,
  and stores both SQLite (`/data/app.db`) and photos (`/data/media`) in a single `/data` volume. Put it behind HTTPS (a reverse proxy
  such as Caddy), list that proxy in `FMI_TRUSTED_PROXIES`, and set `FMI_ALLOWED_HOSTS` to your domain.

## 3D models for your furniture

Make the 3D map look like your real home: upload your own `.glb` model of a sofa, bed, lamp... (menu -> **3D models** -> Add a 3D model),
turn it so the front faces you, then open a place -> **Change name or details** -> **Choose a 3D look** (or **3D look** on the map editor).
- **My models** are private to your account (administrators of the server can see and delete them). **Share with everyone** asks an administrator to put a copy in the public **Library**.
- Administrators: menu -> **3D models administration** to approve or refuse shares, manage the library, add models straight to it, and clean up.
- Only `.glb` files up to 25 MB with embedded textures (no Draco/Meshopt compression). The browser makes the map pictures, so the server stays light.
- Limits (per-account model space, counts, upload rate) are in `backend/.env.example` (`FMI_MAX_MODEL_MB`, `FMI_MODEL_QUOTA_MB`, ...).

## Cabinet codes

Room `BED` -> floor cabinets `BED-1`, loft `BED-L1`, wall `BED-W1` -> shelf inside `BED-1.1`.
Codes are assigned by the server and never reused after a delete.
