#!/usr/bin/env bash
set -euo pipefail
skill=$(cd "$(dirname "$0")" && pwd)
backend=$(cd "$skill/../../../backend" && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
cd "$backend"

REDUNDANT_TESTS_BDD_MAP="$out/bdd-map.json" PYTHONPATH="$skill" \
	uv run pytest tests/test_features.py --collect-only -q -p bdd_map >"$out/bdd-map.log" 2>&1 || {
	cat "$out/bdd-map.log" >&2
	exit 1
}

rm -f .coverage .coverage.*
pytest_status=0
uv run pytest -n auto -q -rfE --cov --cov-context=test --cov-report= >"$out/pytest.log" 2>&1 || pytest_status=$?
# Status 1 means only that tests failed, and the line-set file marks them.
if [ "$pytest_status" -gt 1 ]; then
	tail -n 40 "$out/pytest.log" >&2
	exit "$pytest_status"
fi
grep -E '^(FAILED|ERROR) ' "$out/pytest.log" >"$out/failures.txt" || true

uv run python "$skill/linesets_backend.py" --coverage .coverage --bdd-map "$out/bdd-map.json" \
	--failures "$out/failures.txt" --backend-root "$backend" --out "$out/backend.json"
