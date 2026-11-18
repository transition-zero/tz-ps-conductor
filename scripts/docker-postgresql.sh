#!/usr/bin/env bash
# Serve the PostgreSQL image on :8080 against a PostgreSQL container, or stop that container.
set -euo pipefail

# Made absolute before the cd, because docker reads a bare `-v name:` as a named volume.
data="${POSTGRES_DATA:-}"
if [[ -n "$data" && "$data" != /* ]]; then
  data="$PWD/$data"
fi

cd "$(dirname "$0")/.."

data="${data:-$PWD/.context/postgres}"
network=composer-net
database=composer-db
image=tz-ps-conductor:postgresql
# The test suite's embedded-postgres is 18, and from 18 the image keeps its files under
# /var/lib/postgresql/<major>, so a mount at the older /var/lib/postgresql/data fails.
postgres_image=postgres:18
password="${POSTGRES_PASSWORD:-composer}"
readiness_attempts=60

main() {
  case "${1:-start}" in
    start) start ;;
    stop) stop ;;
    *)
      echo "The command must be 'start' or 'stop', not '$1'" >&2
      exit 64
      ;;
  esac
}

start() {
  start_network
  start_database
  wait_for_database
  docker build --build-arg DATABASE=postgresql -t "$image" "$PWD"
  serve_app
}

start_network() {
  if ! docker network inspect "$network" >/dev/null 2>&1; then
    docker network create "$network" >/dev/null
  fi
}

start_database() {
  if docker container inspect "$database" >/dev/null 2>&1; then
    echo "Starting the existing $database. Run 'make docker-postgresql-stop' to change POSTGRES_DATA or POSTGRES_PASSWORD." >&2
    docker start "$database" >/dev/null
    return
  fi
  docker run -d --name "$database" --network "$network" \
    -e POSTGRES_USER=composer -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=composer \
    -v "$data:/var/lib/postgresql" "$postgres_image" >/dev/null
}

# Over TCP, because the first start's initdb runs a server on the socket alone, then restarts.
wait_for_database() {
  local attempt
  for ((attempt = 1; attempt <= readiness_attempts; attempt++)); do
    if docker exec "$database" pg_isready -q -h 127.0.0.1 -U composer -d composer; then
      return
    fi
    sleep 1
  done
  echo "$database was not ready after $readiness_attempts seconds. See 'docker logs $database'." >&2
  exit 1
}

serve_app() {
  local url="postgresql+asyncpg://composer@$database:5432/composer"
  local config="{\"storage\": {\"kind\": \"local\", \"root_path\": \"/data\", \"warehouse_kind\": \"POSTGRESQL\", \"warehouse_settings\": {\"url\": \"$url\"}}, \"http_server\": {\"host\": \"0.0.0.0\", \"port\": 8080}}"
  exec docker run --rm --name composer-app --network "$network" -p 8080:8080 \
    -v composer-data:/data -e PGPASSWORD="$password" -e TZ_PS_COMPOSER_CONFIG="$config" "$image"
}

stop() {
  if docker container inspect "$database" >/dev/null 2>&1; then
    docker rm -f "$database" >/dev/null
  fi
  if docker network inspect "$network" >/dev/null 2>&1; then
    docker network rm "$network" >/dev/null
  fi
}

main "$@"
