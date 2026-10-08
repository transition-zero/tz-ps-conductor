# shellcheck shell=bash
bdd_work=$(mktemp -d)
(cd "$repo/backend" && REDUNDANT_TESTS_BDD_MAP="$bdd_work/bdd-map.json" PYTHONPATH="$skill" \
	uv run --quiet pytest tests/test_features.py --collect-only -q -p bdd_map >"$bdd_work/log" 2>&1) || cat "$bdd_work/log"

assert_eq '{"feature":"backend/tests/features/component_renames.feature","scenario":"A rename is titled as a rename of the component"}' \
	"$(jq -c '."tests/test_features.py::test_a_rename_is_titled_as_a_rename_of_the_component"' "$bdd_work/bdd-map.json" 2>/dev/null)" \
	"bdd_map: a scenario test maps to its feature file and its scenario name"

rm -rf "$bdd_work"
