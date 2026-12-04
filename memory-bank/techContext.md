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
- Docker / Cloud PaaS: `Dockerfile` + `docker-compose.yml` + `.dockerignore` run non-root Python 3.13-slim on `${PORT:-8000}` with `FMI_SERVE_FRONTEND=1`, `FMI_AUTH_MODE=always`, and persistent `/data` volume (`app.db` + `media/`).
- E2E note: in non-interactive shells, prepend `/opt/homebrew/bin` (or NVM node bin) to `PATH` before `scripts/e2e/run.sh`; never name a non-confirmation dialog `.sheet` (E2E's MutationObserver auto-clicks `.sheet`).
