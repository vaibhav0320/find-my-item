# Tech Context

- Python 3.13 (`/opt/homebrew/bin/python3.13`), venv at repo root: `.venv/` (always use `.venv/bin/python`).
- Deps in `backend/requirements.txt` (pinned): fastapi, uvicorn[standard], sqlmodel, pydantic-settings,
  python-multipart (uploads), qrcode[pil], pillow, cryptography (HTTPS certs), pytest, httpx.
- `FMI_MEDIA_DIR` (default `backend/media`) holds photos; tests override `settings.media_dir` (autouse fixture).
- Frontend: vanilla HTML/CSS/JS ES modules, no build; served by `scripts/serve_frontend.py` (plain http or https).
- Config via `FMI_*` env vars or `backend/.env` (see `.env.example`).
- Quick start/stop: `scripts/servers.sh start|stop|restart|status|logs [--https]` runs both servers in the background
  (wraps the two run scripts; PIDs/mode/logs in git-ignored `.run/`; `stop` also kills anything listening on 8000/8080/8081).
- Run: `scripts/run_backend.sh` (8000), `scripts/run_frontend.sh` (8080); add `--https` to both for camera scanning on
  phones (also :8081 phone setup page). Certs in `certs/` (git-ignored) from `scripts/make_cert.sh`.
- Tests: `cd backend && ../.venv/bin/python -m pytest` (API) and `scripts/e2e/run.sh` (browser; puppeteer-core 25.12.0 +
  system Chrome at `/Applications/Google Chrome.app` or `CHROME_PATH`; `run.sh --https` for the HTTPS + fake-camera run;
  needs ports 8000/8080 (+8081) free; needs sandbox `all`
  permission to launch Chrome and bind ports; screenshots in `scripts/e2e/screenshots/`). Run it after frontend changes.
- macOS `sed -i ''` has no `\b`; use `perl -i -pe` for regex edits, and never put `$1[...]` in a perl replacement.
- Env notes: the Cursor sandbox blocks `.git` writes and long pip downloads; use `git_write` /
  `full_network` permissions (pip may need `--default-timeout 60 --retries 5`).
- `FMI_PUBLIC_API_URL` / `FMI_PUBLIC_FRONTEND_URL` default to the auto-detected LAN IP (ports 8000/8080);
  they end up inside QR codes and must never be localhost. Tests monkeypatch `settings.public_*`.
- Background servers started from a tool call die when that call's shell exits: start them as their own
  background command (`block_until_ms: 0`) and test from a separate call.
- `backend/tests/test_https.py` opens real local TLS sockets: under the Cursor sandbox run pytest with `all` permission.
- Docker / Cloud PaaS: `Dockerfile` + `docker-compose.yml` + `.dockerignore` run non-root Python 3.13-slim on `${PORT:-8000}` with `FMI_SERVE_FRONTEND=1`, `FMI_MAIL_BACKEND=smtp` (set `FMI_SMTP_*` at run time) and a persistent `/data` volume (`app.db` + `media/`).
- E2E note: in non-interactive shells, prepend `/opt/homebrew/bin` (or NVM node bin) to `PATH` before `scripts/e2e/run.sh`; never name a non-confirmation dialog `.sheet` (E2E's MutationObserver auto-clicks `.sheet`).
- Accounts: tests use fixtures `client` (alice@example.com), `other_client` (bob), `anon`, `outbox` (mail file) from `tests/conftest.py`; passwords hash with `SCRYPT_N=2**10` in tests (2**15 in production). 283 backend tests.
- E2E (`scripts/e2e/run.sh`) creates a throwaway DB, makes `demo@example.com` via `manage_users.py create`, runs the servers with `FMI_MAIL_BACKEND=file` (the node test reads the code from `E2E_MAIL_FILE`) and fails the run on any Content-Security-Policy violation. `scripts/serve_frontend.py --api-port` sets the API origin allowed by the page CSP.
- Never log or print codes/tokens (only the `console` mail backend shows a code, deliberately, for development).

## 3D models
- `frontend/vendor/three-bundle.js` is built from three 0.187 with esbuild (see `frontend/vendor/README.md` and `three-entry.js.txt`; licence in `three.LICENSE`). Node lives in `/opt/homebrew/bin` (put it on PATH for `scripts/e2e/run.sh`).
- Pillow re-encodes uploaded sprite sheets to PNG. Limits: `FMI_MAX_MODEL_MB`, `FMI_MODEL_QUOTA_MB` and friends in `config.py` / `backend/.env.example`.
- Headless Chrome needs `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` for WebGL (set in the e2e launch args).

