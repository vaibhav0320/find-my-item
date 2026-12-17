# Windows home server: domain name on ports 80 and 443 (self-signed)

Copy-paste guide for serving Find My Item at **`https://YOUR-DOMAIN/`** (port 443) with a **self-signed** certificate from this project. Plain HTTP on **port 80** is only for the **one-time phone setup** page.

Replace every `YOUR-DOMAIN` with your real name (example: `fmi.home.lan`) and `C:\find-my-item` with your project folder.

**Prerequisite:** finish [deploy-windows.md](deploy-windows.md) sections 2.1–2.3 (Python, venv, dependencies) first.

---

## What runs where

| Process | Port | Purpose |
|---------|------|---------|
| **Caddy** | **443** | HTTPS → forwards to the app on localhost |
| **Caddy** | **80** | Setup URLs only → forwards to setup helper; everything else → redirect to HTTPS |
| **uvicorn** (app) | **8000** | API + web UI together (`FMI_SERVE_FRONTEND=1`) |
| **serve_setup.py** | **8081** (localhost) | Instructions + `ca.crt` download (Caddy exposes this on port 80) |

---

## Step 1 — Local DNS so phones find YOUR-DOMAIN

Phones must resolve `YOUR-DOMAIN` to this PC’s **Wi‑Fi IPv4** (example `192.168.1.20`).

**On the server (sanity check):** edit hosts as Administrator:

```powershell
notepad C:\Windows\System32\drivers\etc\hosts
```

Add a line (use your IP):

```text
192.168.1.20    YOUR-DOMAIN
```

**For every phone on Wi‑Fi:** set the same name in your router:

- DHCP **static lease** for this PC + **local DNS** / hostname, **or**
- Pi-hole / AdGuard “local DNS” → `YOUR-DOMAIN` → `192.168.1.20`, **or**
- Router feature like “Local domain” / mDNS if it matches your chosen name.

Find the PC IP:

```powershell
ipconfig
```

---

## Step 2 — Certificate for YOUR-DOMAIN

```powershell
cd C:\find-my-item
.\.venv\Scripts\python.exe backend\scripts\make_cert.py --host YOUR-DOMAIN
```

If the Wi‑Fi IP changes often, include it too:

```powershell
.\.venv\Scripts\python.exe backend\scripts\make_cert.py --host YOUR-DOMAIN --host 192.168.1.20
```

---

## Step 3 — `backend\.env`

```powershell
cd C:\find-my-item
copy backend\.env.example backend\.env
notepad backend\.env
```

Paste (edit domain and paths):

```ini
FMI_SERVE_FRONTEND=1
FMI_HTTPS=0

FMI_PUBLIC_API_URL=https://YOUR-DOMAIN
FMI_PUBLIC_FRONTEND_URL=https://YOUR-DOMAIN

FMI_ALLOWED_HOSTS=YOUR-DOMAIN
FMI_TRUSTED_PROXIES=127.0.0.1/32,::1/128

# Sign-up codes are sent by e-mail (see backend/.env.example, "Accounts, e-mail codes & limits")
FMI_MAIL_BACKEND=smtp
FMI_MAIL_FROM=Find My Item <no-reply@YOUR-DOMAIN>
FMI_SMTP_HOST=smtp.gmail.com
FMI_SMTP_PORT=587
FMI_SMTP_USER=you@gmail.com
FMI_SMTP_PASSWORD=your-app-password
```

TLS is terminated by **Caddy**, so `FMI_HTTPS=0` here. `FMI_TRUSTED_PROXIES` lists Caddy so the real visitor address is used for the sign-in limits.
Everyone signs up with e-mail + password and a 6-digit e-mailed code.

---

## Step 4 — Point “phone setup” buttons to port 80

```powershell
notepad C:\find-my-item\frontend\js\config.js
```

Uncomment or add **before** any `type="module"` scripts load (the file is included first from each HTML page):

```javascript
window.FMI_SETUP_PORT = 80;
```

Save.

---

## Step 5 — Install Caddy

**winget:**

```powershell
winget install Caddy.Caddy
```

Close and reopen PowerShell, then:

```powershell
caddy version
```

If `winget` is unavailable, download the Windows zip from [caddyserver.com](https://caddyserver.com/download) and put `caddy.exe` on your PATH.

---

## Step 6 — Caddyfile

```powershell
mkdir C:\find-my-item\caddy -Force
notepad C:\find-my-item\caddy\Caddyfile
```

Paste (fix domain and certificate paths — use **forward slashes** in paths):

```text
YOUR-DOMAIN {
	tls C:/find-my-item/certs/server.pem C:/find-my-item/certs/server-key.pem
	reverse_proxy 127.0.0.1:8000
}

http://YOUR-DOMAIN {
	@setup path / /index.html /ca.crt
	handle @setup {
		reverse_proxy 127.0.0.1:8081
	}
	handle {
		redir https://YOUR-DOMAIN{uri} permanent
	}
}
```

---

## Step 7 — Firewall (once, Administrator)

```powershell
New-NetFirewallRule -DisplayName "Find My Item HTTP"  -Direction Inbound -Protocol TCP -LocalPort 80  -Action Allow
New-NetFirewallRule -DisplayName "Find My Item HTTPS" -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow
```

You do **not** need to expose port 8000 or 8081 to the LAN (localhost only).

---

## Step 8 — Start everything (three terminals)

Run **PowerShell as Administrator** so Caddy can bind **80** and **443**.

### Terminal A — app

```powershell
cd C:\find-my-item\backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### Terminal B — phone setup (localhost only)

```powershell
cd C:\find-my-item
.\.venv\Scripts\python.exe scripts\serve_setup.py --port 8081 --secure-port 443 --bind 127.0.0.1
```

### Terminal C — Caddy

```powershell
cd C:\find-my-item\caddy
caddy run --config Caddyfile
```

Leave all three windows open.

---

## Step 9 — Test on the server PC

```powershell
curl.exe -k https://YOUR-DOMAIN/api/health
```

Expect: `{"status":"ok"}`

Browser on the PC: `https://YOUR-DOMAIN/` (you may need to trust `certs\rootCA.pem` once on Windows, or click through the warning).

---

## Step 10 — One-time setup on each phone

1. Same Wi‑Fi as the server.
2. Open: `http://YOUR-DOMAIN/` (port **80**, not https).
3. Download the certificate → install → trust the CA (iPhone: **Settings → General → About → Certificate Trust Settings**).
4. Open: `https://YOUR-DOMAIN/` — the **Scan** camera should work.

---

## Step 11 — Reprint labels (once)

After moving from `http://IP:8080` or `:8000` to `https://YOUR-DOMAIN`, print labels again so household workflows match the new URL (QR paths `/l/...` still work on the same host).

---

## Run Caddy at logon (optional)

Task Scheduler → Create Task → **Run with highest privileges**:

| Field | Value |
|-------|--------|
| Program | `caddy.exe` |
| Arguments | `run --config C:\find-my-item\caddy\Caddyfile` |
| Start in | `C:\find-my-item\caddy` |

Create two more tasks for Terminal A and B (without highest privileges is fine for 8000 and 8081).

---

## Troubleshooting

| Problem | What to try |
|---------|-------------|
| `bind: permission denied` on 80/443 | Run Caddy terminal **as Administrator** |
| Phone cannot resolve YOUR-DOMAIN | Fix router local DNS; try `http://192.168.1.20/` to confirm Wi‑Fi works |
| Phone setup button goes to `:8081` | Set `window.FMI_SETUP_PORT = 80` in `frontend/js/config.js` |
| `502` from Caddy | Start Terminal A (uvicorn on 8000) and B (setup on 8081) |
| Certificate warning after setup | Trust **root CA** on the phone (step 10), not only the profile install |

---

## Simpler Wi‑Fi setup (no domain, no 80/443)

See [deploy-windows.md](deploy-windows.md) sections 3–5 (`:8000` + `:8080` or HTTPS on those ports).