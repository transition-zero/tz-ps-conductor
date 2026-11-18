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
network=conductor-net
database=conductor-db
app=conductor-app
image=tz-ps-conductor:postgresql
volume=conductor-data
# The script's names before the rename to Conductor.
former_volume=composer-data
former_network=composer-net
former_database=composer-db
former_app=composer-app
former_role=composer
# The test suite's embedded-postgres is 18, and from 18 the image keeps its files under
# /var/lib/postgresql/<major>, so a mount at the older /var/lib/postgresql/data fails.
postgres_image=postgres:18
password="${POSTGRES_PASSWORD:-conductor}"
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
  validate_no_former_database
  validate_former_volume_copied
  start_network
  start_database
  wait_for_database
  validate_role
  docker build --build-arg DATABASE=postgresql -t "$image" "$PWD"
  serve_app
}

# Two servers on one data folder can corrupt it.
validate_no_former_database() {
  if docker container inspect "$former_database" >/dev/null 2>&1; then
    echo "$former_database, from before the rename to Conductor, still holds the database folder. Stop it and its app first: make docker-postgresql-stop" >&2
    exit 1
  fi
}

# A folder made before the rename holds the role and database composer, and the image's
# POSTGRES_USER takes effect only on an empty folder. A session cannot rename its own role,
# so a second superuser does it. The renames share one transaction, so a refused one (a
# session still on composer) leaves both names as they were, and the commands can run again.
validate_role() {
  if docker exec "$database" psql -U conductor -d postgres -tAc 'SELECT 1' >/dev/null 2>&1 \
    || ! docker exec "$database" psql -U "$former_role" -d postgres -tAc 'SELECT 1' >/dev/null 2>&1; then
    return
  fi
  echo "$data holds the role and database $former_role from before the rename to Conductor. Rename them, then start again; when psql asks for conductor's password, give the one POSTGRES_PASSWORD holds: docker exec -it $database sh -c \"psql -v ON_ERROR_STOP=1 -U $former_role -d postgres -c 'DROP ROLE IF EXISTS conductor_rename' -c 'CREATE ROLE conductor_rename SUPERUSER LOGIN' && psql -v ON_ERROR_STOP=1 -1 -U conductor_rename -d postgres -c 'ALTER ROLE $former_role RENAME TO conductor' -c 'ALTER DATABASE $former_role RENAME TO conductor' && psql -v ON_ERROR_STOP=1 -U conductor -d postgres -c 'DROP ROLE conductor_rename' -c '\\password conductor'\"" >&2
  exit 1
}

# Docker would create the new volume empty when the app mounts it, and its existence would
# then hide the old one's data.
validate_former_volume_copied() {
  if docker volume inspect "$former_volume" >/dev/null 2>&1 && ! docker volume inspect "$volume" >/dev/null 2>&1; then
    echo "$volume replaces $former_volume. Copy its data, then start again: docker run --rm -v $former_volume:/from -v $volume:/to alpine cp -a /from/. /to/" >&2
    exit 1
  fi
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
    -e POSTGRES_USER=conductor -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=conductor \
    -v "$data:/var/lib/postgresql" "$postgres_image" >/dev/null
}

# Over TCP, because the first start's initdb runs a server on the socket alone, then restarts.
wait_for_database() {
  local attempt
  for ((attempt = 1; attempt <= readiness_attempts; attempt++)); do
    if docker exec "$database" pg_isready -q -h 127.0.0.1 -U conductor -d conductor; then
      return
    fi
    sleep 1
  done
  echo "$database was not ready after $readiness_attempts seconds. See 'docker logs $database'." >&2
  exit 1
}

serve_app() {
  local url="postgresql+asyncpg://conductor@$database:5432/conductor"
  local config="{\"storage\": {\"kind\": \"local\", \"root_path\": \"/data\", \"warehouse_kind\": \"POSTGRESQL\", \"warehouse_settings\": {\"url\": \"$url\"}}, \"http_server\": {\"host\": \"0.0.0.0\", \"port\": 8080}}"
  exec docker run --rm --name "$app" --network "$network" -p 8080:8080 \
    -v "$volume:/data" -e PGPASSWORD="$password" -e TZ_PS_CONDUCTOR_CONFIG="$config" "$image"
}

stop() {
  local container
  # An app still attached to its network makes the network's removal fail.
  for container in "$app" "$database" "$former_app" "$former_database"; do
    if docker container inspect "$container" >/dev/null 2>&1; then
      docker rm -f "$container" >/dev/null
    fi
  done
  local named
  for named in "$network" "$former_network"; do
    if docker network inspect "$named" >/dev/null 2>&1; then
      docker network rm "$named" >/dev/null
    fi
  done
}

main "$@"
