#!/usr/bin/env bash
# Give up on one run whose results were never stored, and delete what it left behind.
#
# WARNING: this deletes the parquet the solve wrote, so the run can never be published
# without solving again. Run `make republish-results` first if the storage failure is
# one you can fix.
#
# Usage: scripts/give-up-on-run.sh <run-id>
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -z "${TZ_PS_COMPOSER_CONFIG:-}" ]]; then
  export TZ_PS_COMPOSER_CONFIG="{\"storage\": {\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\"}}"
fi

exec uv run python -m tz_ps_composer.give_up_on_run "$@"
