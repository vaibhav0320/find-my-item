FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend

RUN useradd --create-home --shell /bin/bash appuser \
    && mkdir -p /data/media \
    && chown -R appuser:appuser /data /app

# Cloud / container defaults:
# - Serve frontend + API together on a single $PORT (`FMI_SERVE_FRONTEND=1`)
# - Real e-mail for the sign-up codes (`FMI_MAIL_BACKEND=smtp`): set FMI_SMTP_HOST / _USER / _PASSWORD at run time.
#   Without them nobody can finish signing up (the code could not be delivered).
ENV FMI_SERVE_FRONTEND=1 \
    FMI_MAIL_BACKEND=smtp \
    FMI_TRUSTED_PROXIES="127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,::1/128,fc00::/7" \
    FMI_DATABASE_URL="sqlite:////data/app.db" \
    FMI_MEDIA_DIR="/data/media" \
    PORT=8000

VOLUME ["/data"]
EXPOSE 8000

USER appuser
WORKDIR /app/backend

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; p = os.environ.get('PORT', '8000'); urllib.request.urlopen(f'http://127.0.0.1:{p}/api/health', timeout=4)"

CMD ["sh", "-c", "exec python -m uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
