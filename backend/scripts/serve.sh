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

# Store under this checkout rather than the shared default in the home directory: two
# checkouts on either side of a change to a stored vocabulary cannot read each other's
# records, and every worktree on this machine would otherwise write the same folder.
if [[ -z "${TZ_PS_COMPOSER_CONFIG:-}" ]]; then
  export TZ_PS_COMPOSER_CONFIG="{\"storage\": {\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\"}}"
fi

# --package selects the API member; its pypsa extra adds the solver and its calliope extra
# the Calliope framework. The DBOS runtime is a core dependency.
uv sync --package tz-ps-http --extra pypsa --extra calliope
# --no-sync: the sync above is authoritative, and a plain `uv run` would sync again
# without the extras.
exec uv run --no-sync tz-ps-http
