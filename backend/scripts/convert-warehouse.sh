#!/usr/bin/env bash
# Write a git warehouse's current versions where the NON_VERSIONED backend reads them.
#
# The history stays in git: this adds the other form, it does not remove anything. Set
# storage.warehouse_kind to NON_VERSIONED afterwards to read what it wrote.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -z "${TZ_PS_COMPOSER_CONFIG:-}" ]]; then
  export TZ_PS_COMPOSER_CONFIG="{\"storage\": {\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\"}}"
fi

exec uv run python -m tz_ps_composer.convert_warehouse
