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

# --package selects the API member; its pypsa extra adds the solver and its durable
# extra the DBOS runtime. Matches the image, so `durable.enabled` behaves the same here.
uv sync --package tz-ps-http --extra pypsa --extra durable
# --no-sync: the sync above is authoritative, and a plain `uv run` would sync again
# without the extras.
exec uv run --no-sync tz-ps-http
