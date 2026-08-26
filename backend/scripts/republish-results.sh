#!/usr/bin/env bash
# Ask every run whose storage failed to publish its results again.
#
# The solve is not repeated: each workflow is forked from its publish step, so the
# expensive step reads its checkpoint. Run this once the reason the storage failed is
# fixed.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -z "${TZ_PS_COMPOSER_CONFIG:-}" ]]; then
  export TZ_PS_COMPOSER_CONFIG="{\"storage\": {\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\"}}"
fi

exec uv run python -m tz_ps_composer.republish_results
