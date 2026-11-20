#!/usr/bin/env bash
# Install the workspace and start `tz-ps-conductor serve` outside Docker. It serves the API,
# and /api/mcp too when the config's mcp.enabled is true.
set -euo pipefail

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required but not on PATH." >&2
  echo "Install it: https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi

# Run from the backend workspace root regardless of where the script is invoked.
cd "$(dirname "$0")/.."

# The warehouse's database: git (the default) or postgresql. tz-ps-app always installs git.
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
if [[ -z "${TZ_PS_CONDUCTOR_CONFIG:-}" ]]; then
  storage="\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\""
  if [[ "$database" == postgresql ]]; then
    if [[ -z "${WAREHOUSE_URL:-}" ]]; then
      echo "DATABASE=postgresql needs WAREHOUSE_URL=postgresql+asyncpg://user@host/name" >&2
      exit 64
    fi
    storage="$storage, \"warehouse_kind\": \"POSTGRESQL\", \"warehouse_settings\": {\"url\": \"$WAREHOUSE_URL\"}"
  fi
  export TZ_PS_CONDUCTOR_CONFIG="{\"storage\": {$storage}}"
fi

# --package selects the app member; its pypsa extra adds the solver and the demo data, and
# the database's extra its driver. Calliope is opt-in (`CALLIOPE=1`): its
# extra adds the Calliope framework. uv's sync is exact, so a run without the extra
# uninstalls tz-ps-calliope and its framework entry point is not found. The DBOS runtime is a
# core dependency. --no-dev, because the member's test packages install both databases.
# tz-highspy and tz-highspy-extras write the same files as highspy and highspy-extras, so
# the sync that removes them deletes those files and keeps the locked wheels' metadata.
# Without the reinstall, uv takes the locked wheels as installed and HiGHS is gone.
# TZ_HIGHSPY=1 skips it, because the install below writes those files again.
venv="${UV_PROJECT_ENVIRONMENT:-.venv}"
locked_highs=()
if [[ "${TZ_HIGHSPY:-}" != "1" ]] &&
  compgen -G "$venv/lib/python*/site-packages/tz_highspy*.dist-info" >/dev/null; then
  locked_highs=(--reinstall-package highspy --reinstall-package highspy-extras)
fi
# Each extra is spelled out on the line, because tests/test_import_contracts.py reads these
# lines to check that every framework is installed.
# bash 3.2, macOS's, refuses an empty array under `set -u` without the `+` form.
if [[ "${CALLIOPE:-}" == "1" ]]; then
  uv sync --package tz-ps-app --no-dev --extra pypsa --extra "$database" --extra calliope \
    ${locked_highs[@]+"${locked_highs[@]}"}
else
  uv sync --package tz-ps-app --no-dev --extra pypsa --extra "$database" \
    ${locked_highs[@]+"${locked_highs[@]}"}
fi
# After the sync. The sync is exact, so it removes these wheels. The username has to be
# in the URL: uv only asks the keyring for this index when it is. --no-deps, because this
# index is the only one this command searches, and it does not hold the wheels' dependencies.
# --python, because uv pip installs into an active VIRTUAL_ENV, which the sync ignores.
if [[ "${TZ_HIGHSPY:-}" == "1" ]]; then
  uv pip install --no-deps \
    --python "$venv" \
    --reinstall-package tz-highspy \
    --reinstall-package tz-highspy-extras \
    --keyring-provider subprocess \
    --default-index "https://oauth2accesstoken@europe-west4-python.pkg.dev/tz-ml-dev/tz-python/simple/" \
    tz-highspy tz-highspy-extras
fi
# --no-sync: the sync above is authoritative, and a plain `uv run` would sync again
# without the extras. --no-open, because the dev frontends serve the app. No --root or
# --port: serve refuses them while TZ_PS_CONDUCTOR_CONFIG is set, and it always is here.
exec uv run --no-sync tz-ps-conductor serve --no-open
