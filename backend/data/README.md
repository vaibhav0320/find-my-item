# Local data files (not in git)

| File / folder | Purpose |
|---------------|---------|
| `app.db` | **Production** household data (default when you run the API without `--staging`). |
| `staging.db` | **Staging** for manual testing (`scripts/servers.sh start --staging`). |
| `staging-media/` | Photos for staging. |
| `../media/` | **Production** photos (sibling of this folder). |

**E2E** (`scripts/e2e/run.sh`) uses a throwaway database in a temp directory — it never reads these files.

Override paths anytime with `FMI_DATABASE_URL` and `FMI_MEDIA_DIR` in `backend/.env`.