# Deploy Find My Item on Windows (home laptop)

Step-by-step guide for running the app on a Windows laptop so phones on the same Wi‑Fi can use it.

Replace `C:\find-my-item` with the folder where you put the project.

**Home server with a domain on ports 80 and 443 (self-signed HTTPS):** use the dedicated copy-paste guide
[deploy-windows-domain.md](deploy-windows-domain.md) (Caddy + single-port app).

---

## 1. What you will run

| Piece | Port | Purpose |
|-------|------|---------|
| API (FastAPI) | **8000** | Data, photos, QR redirects (`/l/...`) |
| Web app | **8080** | The pages you tap on the phone |
| Phone setup (HTTPS only) | **8081** | Plain HTTP page to install the home certificate on a phone |

On Windows you can use **`scripts\servers.ps1`** (like `servers.sh` on Mac/Linux) or start the API and web app in **two separate terminals**.

---

## 2. One-time setup

### 2.1 Install Python

1. Install **Python 3.13** from [python.org](https://www.python.org/downloads/windows/).
2. On the installer, turn on **“Add python.exe to PATH”**.
3. Open **PowerShell** and check:

```powershell
python --version
```

You should see Python 3.13.x.

### 2.2 Get the project

Clone or copy the repo, for example:

```powershell
cd C:\
git clone https://github.com/YOUR_USER/find-my-item.git find-my-item
cd C:\find-my-item
```

(If you only have a ZIP, unzip it and `cd` into that folder.)

### 2.3 Virtual environment and dependencies

```powershell
cd C:\find-my-item
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

### 2.4 Optional: `backend\.env`

```powershell
copy backend\.env.example backend\.env
notepad backend\.env
```

For most home setups you can leave defaults. Set these when you know them:

- **Fixed Wi‑Fi IP** (recommended so printed QR labels keep working after reboot):

```ini
FMI_PUBLIC_API_URL=http://192.168.1.20:8000
FMI_PUBLIC_FRONTEND_URL=http://192.168.1.20:8080
```

Use your laptop’s real address from step 4.2 below — not `localhost`.

- **Accounts.** Everybody signs in with an e-mail address and password (sign-up needs a 6-digit code by e-mail). On your own laptop the
  default `FMI_MAIL_BACKEND=console` just prints that e-mail in the backend window, so you can copy the code from there. Or skip the
  e-mail step for family: `cd backend` then `..\.venv\Scripts\python scripts\manage_users.py create mum@example.com "a good password"`.
  To send real e-mail (needed before inviting anyone else) see **Accounts, e-mail codes & limits** in `backend/.env.example`.

---

## 3. Run every day (HTTP — quick start)

### One command (recommended)

```powershell
cd C:\find-my-item
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 start
```

Stop, restart, HTTPS, status, and logs:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 stop
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 restart
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 start -Https
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 status
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 logs
```

(`reload` is the same as `restart`. Logs and PIDs live in `.run\`.)

### Or: two terminals — API

```powershell
cd C:\find-my-item\backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Leave this window open. API docs on the laptop: [http://localhost:8000/docs](http://localhost:8000/docs)

### Terminal 2 — Web app

```powershell
cd C:\find-my-item
.\.venv\Scripts\python.exe scripts\serve_frontend.py
```

Leave this window open. On the laptop: [http://localhost:8080](http://localhost:8080)

---

## 4. Phones on the same Wi‑Fi

### 4.1 Allow Windows Firewall (once)

Run **PowerShell as Administrator**:

```powershell
New-NetFirewallRule -DisplayName "Find My Item API"     -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow
New-NetFirewallRule -DisplayName "Find My Item Web"     -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
New-NetFirewallRule -DisplayName "Find My Item Setup"   -Direction Inbound -Protocol TCP -LocalPort 8081 -Action Allow
```

### 4.2 Find the laptop’s IP

```powershell
ipconfig
```

Under your Wi‑Fi adapter, note **IPv4 Address** (example: `192.168.1.20`).

### 4.3 Open the app on the phone

In the phone browser:

```text
http://192.168.1.20:8080
```

(Use your IP.)

**Note:** On plain HTTP the **Scan** tab camera is blocked on phones. QR codes printed from the app still work with the phone’s **camera app**. For in-app scanning on a phone, use HTTPS (section 5).

### 4.4 Stable IP (recommended)

In your router, set a **DHCP reservation** for the laptop, then put that IP in `backend\.env` as `FMI_PUBLIC_*` (section 2.4).

---

## 5. HTTPS on phones (in-app camera scanning)

Browsers only allow the camera on `https://` or `http://localhost`. Use the same mode for **both** servers.

### 5.1 Create certificates (first time)

```powershell
cd C:\find-my-item
.\.venv\Scripts\python.exe backend\scripts\make_cert.py
```

If the laptop’s Wi‑Fi IP changes later, run the same command again (phones that already trusted the CA usually need no extra step).

Extra hostname or IP:

```powershell
.\.venv\Scripts\python.exe backend\scripts\make_cert.py --host 192.168.1.20
```

### 5.2 Start both servers with HTTPS

**One command:**

```powershell
cd C:\find-my-item
powershell -ExecutionPolicy Bypass -File scripts\servers.ps1 start -Https
```

Certificates in `certs\` are created automatically on first start if missing (same as `make_cert.py`).

**Or two terminals — API**

```powershell
cd C:\find-my-item\backend
$env:FMI_HTTPS = "1"
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --ssl-certfile "..\certs\server.pem" --ssl-keyfile "..\certs\server-key.pem"
```

**Terminal 2 — Web app + setup page on 8081**

```powershell
cd C:\find-my-item
$env:FMI_HTTPS = "1"
.\.venv\Scripts\python.exe scripts\serve_frontend.py --https
```

On the laptop you may see a certificate warning until you trust the CA locally (optional for home use).

### 5.3 One-time setup on each phone

1. On the phone (same Wi‑Fi), open: `http://YOUR_LAPTOP_IP:8081`
2. Follow the three steps: download the certificate, enable trust (iPhone: Certificate Trust Settings), open the secure app.
3. Then use: `https://YOUR_LAPTOP_IP:8080`

After switching to HTTPS, set in `backend\.env` (with your IP):

```ini
FMI_PUBLIC_API_URL=https://192.168.1.20:8000
FMI_PUBLIC_FRONTEND_URL=https://192.168.1.20:8080
```

Restart both terminals. **Reprint labels** once so QR codes use `https://`.

---

## 6. Keep your data safe

Back up these folders regularly (copy to USB or cloud):

```text
C:\find-my-item\backend\data\     (SQLite database)
C:\find-my-item\backend\media\    (photos)
```

Each person can also use **menu → My account → Download my data** (a zip of their own places, items and photos; the folders above hold everyone's).

Do **not** share or upload:

```text
C:\find-my-item\certs\rootCA-key.pem
C:\find-my-item\certs\server-key.pem
```

---

## 7. Optional: demo data

With the API running:

```powershell
cd C:\find-my-item
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py
```

---

## 8. Optional: start when you log in

1. Open **Task Scheduler** → **Create Task**.
2. Triggers: **At log on**.
3. Actions: **Start a program**
   - Program: `C:\find-my-item\.venv\Scripts\python.exe`
   - Arguments (API example): `-m uvicorn app.main:app --host 0.0.0.0 --port 8000`
   - Start in: `C:\find-my-item\backend`
4. Create a second task for the frontend:

   - Program: `C:\find-my-item\.venv\Scripts\python.exe`
   - Arguments: `scripts\serve_frontend.py`
   - Start in: `C:\find-my-item`

For HTTPS tasks, add the same `$env:FMI_HTTPS` / `--ssl-certfile` / `--https` flags as in section 5.

---

## 9. Later: move to a cloud provider

The repo is ready for Docker (single port, accounts with e-mail codes). On the cloud machine (Linux is usual):

```bash
FMI_SMTP_HOST=smtp.gmail.com FMI_SMTP_USER=you@gmail.com FMI_SMTP_PASSWORD="app-password" docker compose up -d --build
```

See the main [README](../README.md) section **Accounts, security & Cloud / Docker deployment**. Use **My account › Download my data**
first to keep a copy of what you have (the new server starts with an empty database and you create a fresh account there).

**Free access from outside without moving data:** run on this laptop and add a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or Tailscale — first set up real e-mail (`FMI_MAIL_BACKEND=smtp`) so people can finish signing up.

---

## 10. Troubleshooting

| Problem | What to try |
|---------|-------------|
| Phone cannot connect | Same Wi‑Fi as laptop? Firewall rules (section 4.1)? Correct IP? |
| QR label wrong address | Set `FMI_PUBLIC_*` in `backend\.env`; reserve a fixed IP on the router |
| `ModuleNotFoundError` | Run pip install again (section 2.3); use `.\.venv\Scripts\python.exe`, not bare `python` |
| Port already in use | Close old terminals; `netstat -ano \| findstr :8000` to find the process |
| Camera blocked on phone | Use HTTPS (section 5), not `http://` on the phone |

### API tests (on the laptop)

```powershell
cd C:\find-my-item\backend
..\.venv\Scripts\python.exe -m pytest
```

---

## 11. Optional: Git Bash / WSL

If you install **Git for Windows** or **WSL**, you can use the Bash scripts as on macOS/Linux:

```bash
scripts/servers.sh start
scripts/servers.sh start --https
```

On native PowerShell, prefer `scripts\servers.ps1` (section 3).

Paths and the venv still live under `C:\find-my-item` (or your WSL home if you clone inside WSL).