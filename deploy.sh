#!/usr/bin/env bash
# Private Linux deployment. Keep the previous image and database backup.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
docker compose version >/dev/null
if [[ ! -e .env.private ]]; then
  python3 - <<'PY'
import secrets
with open(".env.private", "x") as f:
    for kind in ("API", "ADMIN"):
        print(f"CAPTCHA_AUTH__{kind}_KEY={secrets.token_hex(32)}", file=f)
PY
fi
chmod 600 .env.private
if [[ ! -d data ]]; then
  install -d -m 700 -o 10001 -g 10001 data
fi
docker compose config --quiet
if ! docker network inspect xiaochucaptcha-edge >/dev/null 2>&1; then
  docker network create --internal xiaochucaptcha-edge >/dev/null
fi
[[ "$(docker network inspect -f '{{.Internal}}' xiaochucaptcha-edge)" == true ]]
previous=$(docker compose ps -q api)
if [[ -n "$previous" ]]; then
  docker tag "$(docker inspect -f '{{.Image}}' "$previous")" xiaochucaptcha:previous
fi
docker compose build api
# Validate the new image with ephemeral storage before touching the running container.
docker compose run --no-deps --rm -T -e CAPTCHA_STORAGE__SQLITE_PATH=/tmp/check.db api python - <<'PY'
from app import settings, store, ocr_engine, slider_engine
from app.main import app
cfg = settings.get()
if cfg["storage"]["enabled"] and not store.healthy():
    raise RuntimeError("Database unavailable")
if cfg["ocr"]["provider"] != "none" and not ocr_engine.warmup():
    raise RuntimeError("OCR unavailable")
if not slider_engine.available() or not app.openapi()["paths"]:
    raise RuntimeError("Invalid service image")
print(app.title, app.version, "preflight passed")
PY
schema=$(docker compose run --rm --no-deps -T -e CAPTCHA_STORAGE__SQLITE_PATH=/tmp/check.db -e EXPECTED_VERSION="${VERSION:-3.2.0}" api python -m app.upgrade)
[[ "$schema" =~ ^(0|2|3)$ ]] || { echo 'Upgrade preflight failed' >&2; exit 1; }
if ! docker compose up -d --wait --wait-timeout 120 --no-build api || ! docker compose exec -T api python -m app.probe; then
  docker compose logs --tail 30 api >&2
  if [[ -n "$previous" ]]; then
    docker compose stop api
    if [[ "$schema" == 2 ]]; then
      docker compose run --rm --no-deps -T api python -m app.upgrade restore-v2
    fi
    VERSION=previous docker compose up -d --no-build --wait --wait-timeout 120 api
    VERSION=previous docker compose exec -T api python -m app.probe
  fi
  exit 1
fi
docker compose exec -T api python -c 'from app import store; print(store.prune_backups("/app/data/backups", keep=7))'
docker compose ps
