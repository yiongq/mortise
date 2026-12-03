#!/usr/bin/env bash
set -euo pipefail

PG_IMAGE="postgres:18.6"
PG_TEST_CONTAINER="${PG_TEST_CONTAINER:-mortise-pg-test}"
PG_TEST_PORT="${PG_TEST_PORT:-55432}"

if docker container inspect "$PG_TEST_CONTAINER" >/dev/null 2>&1; then
  echo "Container $PG_TEST_CONTAINER already exists. Remove it explicitly or choose PG_TEST_CONTAINER." >&2
  exit 1
fi
PG_TEST_PASSWORD="$(openssl rand -hex 24)"
docker run --detach --name "$PG_TEST_CONTAINER" \
  --publish "127.0.0.1:$PG_TEST_PORT:5432" \
  --env "POSTGRES_PASSWORD=$PG_TEST_PASSWORD" \
  --health-cmd 'pg_isready -U postgres -d postgres' \
  --health-interval 1s --health-timeout 5s --health-retries 60 \
  "$PG_IMAGE" >/dev/null
for ((attempt = 0; attempt < 60; attempt++)); do
  if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$PG_TEST_CONTAINER")" == healthy ]]; then
    printf 'TEST_DATABASE_URL=postgresql://postgres:%s@127.0.0.1:%s/postgres\n' "$PG_TEST_PASSWORD" "$PG_TEST_PORT"
    exit 0
  fi
  sleep 1
done
echo "Postgres did not become healthy. Inspect container $PG_TEST_CONTAINER." >&2
exit 1
