# shellcheck shell=bash
lsb_work=$(mktemp -d)
lsb_root="$lsb_work/backend"
lsb_lib="$lsb_root/libs/a/src/a/x.py"
lsb_app="$lsb_root/src/m.py"

$py - "$lsb_work/.coverage" "$lsb_lib" "$lsb_app" <<'EOF'
import sys

from coverage import CoverageData

database, lib, app = sys.argv[1:]
contexts = {
    "libs/a/tests/test_q.py::test_y[1]|run": {lib: [(1, 2)]},
    "libs/a/tests/test_q.py::test_y[2]|run": {lib: [(2, 3)]},
    "libs/a/tests/test_q.py::test_y[2]|setup": {lib: [(-1, 1)]},
    "libs/a/tests/test_q.py::test_y[2]|teardown": {lib: [(9, 10)]},
    "": {lib: [(20, 21)]},
    "libs/a/tests/test_q.py::test_z|run": {lib: [(1, 2)]},
    "libs/a/tests/test_q.py::test_s|setup": {lib: [(30, 31)]},
    'tests/test_features.py::test_case_raises[a-set_curve(x={"0": 0.0})]|run': {app: [(3, 4)]},
    "tests/test_features.py::test_rename_a_network[git-backed]|run": {app: [(5, 6)]},
    "tests/test_features.py::test_rename_a_network[git-backed]|setup": {app: [(11, 12)]},
    "tests/test_plain.py::TestA::test_b|run": {app: [(7, 8)]},
    "tests/test_plain.py::test_w[a::b[c]]|run": {app: [(9, 10)]},
}
data = CoverageData(basename=database)
for context, arcs in contexts.items():
    data.set_context(context)
    data.add_arcs(arcs)
data.write()
EOF

cat >"$lsb_work/bdd-map.json" <<'EOF'
{"tests/test_features.py::test_rename_a_network": {"feature": "backend/tests/features/n.feature", "scenario": "Rename a network"}}
EOF

cat >"$lsb_work/failures.txt" <<'EOF'
FAILED libs/a/tests/test_q.py::test_y[2] - AssertionError: x - y
ERROR libs/a/tests/test_q.py::test_z
FAILED tests/test_gone.py::test_only_failed - AssertionError
FAILED tests/test_features.py::test_rename_a_network[git-backed] - AssertionError
EOF

$py "$skill/linesets_backend.py" --coverage "$lsb_work/.coverage" --bdd-map "$lsb_work/bdd-map.json" \
	--failures "$lsb_work/failures.txt" --backend-root "$lsb_root" --out "$lsb_work/backend.json" || true

# lsb_query <jq filter>
lsb_query() {
	jq -c "$1" "$lsb_work/backend.json" 2>/dev/null || echo "no output"
}

lsb_y='backend/libs/a/tests/test_q.py::test_y'
lsb_scenario='backend/tests/features/n.feature::Rename a network'

assert_eq '["backend/libs/a/src/a/x.py:1>2","backend/libs/a/src/a/x.py:2>3"]' \
	"$(lsb_query ".\"$lsb_y\".lines")" "linesets_backend: the cases of a test join in one ID, with only the arcs of the test body"
assert_eq '[]' "$(lsb_query '."backend/libs/a/tests/test_q.py::test_s".lines')" \
	"linesets_backend: a test with only setup arcs has an empty line set"
assert_eq '{"file":"backend/libs/a/tests/test_q.py","run":"libs/a/tests/test_q.py::test_y","level":3}' \
	"$(lsb_query ".\"$lsb_y\" | {file, run, level}")" "linesets_backend: a test in backend/libs has level 3"
assert_eq '["backend/src/m.py:3>4"]' \
	"$(lsb_query '."backend/tests/test_features.py::test_case_raises".lines')" "linesets_backend: a parameter that holds [ ends at the first ["
assert_eq '["backend/src/m.py:9>10"]' \
	"$(lsb_query '."backend/tests/test_plain.py::test_w".lines')" "linesets_backend: a parameter that holds :: and [ ends at the first ["
assert_eq '{"file":"backend/tests/features/n.feature","run":"tests/test_features.py::test_rename_a_network","level":1,"lines":["backend/src/m.py:5>6"]}' \
	"$(lsb_query ".\"$lsb_scenario\" | {file, run, level, lines}")" "linesets_backend: a node in the BDD map is a scenario with level 1"
assert_eq '{"file":"backend/tests/test_plain.py","run":"tests/test_plain.py::TestA::test_b","level":2}' \
	"$(lsb_query '."backend/tests/test_plain.py::TestA::test_b" | {file, run, level}')" "linesets_backend: a test in backend/tests has level 2"
assert_eq '[true,true,true,false]' \
	"$(lsb_query "[.\"$lsb_y\", .\"backend/libs/a/tests/test_q.py::test_z\", .\"$lsb_scenario\", .\"backend/tests/test_plain.py::TestA::test_b\"] | map(.failed)")" \
	"linesets_backend: a FAILED or ERROR line marks its test as failed, also for one case or a scenario"
assert_eq '{"lines":[],"failed":true,"level":2}' \
	"$(lsb_query '."backend/tests/test_gone.py::test_only_failed" | {lines, failed, level}')" "linesets_backend: a failed test with no coverage has an empty line set"
assert_eq '8' "$(lsb_query 'length')" "linesets_backend: each test has one entry"

rm -rf "$lsb_work"
