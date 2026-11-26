#!/usr/bin/env bash
# Install the workspace and start the HTTP API outside Docker.
set -euo pipefail

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required but not on PATH." >&2
  echo "Install it: https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi

# Run from the backend workspace root regardless of where the script is invoked.
cd "$(dirname "$0")/.."

# The warehouse's database, and the only one installed: git (the default) or postgresql.
database="${DATABASE:-git}"
case "$database" in
  git | postgresql) ;;
  *)
    echo "DATABASE must be 'git' or 'postgresql', not '$database'" >&2
    exit 64
    ;;
esac

# Store under this checkout rather than the shared default in the home directory: two
# checkouts on either side of a change to a stored vocabulary cannot read each other's
# records, and every worktree on this machine would otherwise write the same folder.
if [[ -z "${TZ_PS_COMPOSER_CONFIG:-}" ]]; then
  storage="\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\""
  if [[ "$database" == postgresql ]]; then
    if [[ -z "${WAREHOUSE_URL:-}" ]]; then
      echo "DATABASE=postgresql needs WAREHOUSE_URL=postgresql+asyncpg://user@host/name" >&2
      exit 64
    fi
    storage="$storage, \"warehouse_kind\": \"POSTGRESQL\", \"warehouse_settings\": {\"url\": \"$WAREHOUSE_URL\"}"
  fi
  export TZ_PS_COMPOSER_CONFIG="{\"storage\": {$storage}}"
fi

# --package selects the API member; its pypsa extra adds the solver, and the database's
# extra its driver. Calliope (`CALLIOPE=1`) and Sienna (`SIENNA=1`) are opt-in: each extra
# adds that framework. uv's sync is exact, so a run without an extra uninstalls its package
# and its framework entry point is not found. The DBOS runtime is a core dependency.
# --no-dev, because the member's test packages install both databases.
if [[ "${CALLIOPE:-}" == "1" && "${SIENNA:-}" == "1" ]]; then
  uv sync --package tz-ps-http --no-dev --extra pypsa --extra "$database" --extra calliope --extra sienna
elif [[ "${CALLIOPE:-}" == "1" ]]; then
  uv sync --package tz-ps-http --no-dev --extra pypsa --extra "$database" --extra calliope
elif [[ "${SIENNA:-}" == "1" ]]; then
  uv sync --package tz-ps-http --no-dev --extra pypsa --extra "$database" --extra sienna
else
  uv sync --package tz-ps-http --no-dev --extra pypsa --extra "$database"
fi
# --no-sync: the sync above is authoritative, and a plain `uv run` would sync again
# without the extras.
exec uv run --no-sync tz-ps-http
