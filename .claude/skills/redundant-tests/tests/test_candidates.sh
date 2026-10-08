# shellcheck shell=bash
cand_tree=$(mktemp -d)
mkdir -p "$cand_tree/backend/libs/a/tests" "$cand_tree/backend/libs/b/tests" "$cand_tree/backend/tests/features" \
	"$cand_tree/frontend/src/features/x"
cand_work=$(mktemp -d)
cand_suite=backend/libs/a/tests
cand_in=backend/libs/a/tests/test_a.py
cand_out=backend/libs/b/tests/test_b.py
cand_scenario=backend/tests/features/n.feature
cand_in_other=backend/libs/a/tests/test_other.py
cand_front=frontend/src/features/x/a.test.tsx
cand_front_other=frontend/src/features/x/b.test.tsx

# entry <id> <file> <level> <lines json> [failed]
entry() {
	jq -n --arg id "$1" --arg file "$2" --argjson level "$3" --argjson lines "$4" --argjson failed "${5:-false}" \
		'{($id): {file: $file, run: "run-\($id)", level: $level, failed: $failed, lines: $lines}}'
}

write_linesets() {
	jq -s 'add' >"$cand_work/linesets.json"
}

candidates() {
	$py "$skill/candidates.py" --repo "$cand_tree" --linesets "$cand_work/linesets.json" --suite "$cand_suite" "$@"
}

# A pair prints as [deleted, [kept ids]]. A tie adds "*" to the kept ID.
summarise() {
	jq -c '[.[] | [.deleted, [.kept[] | .id + (if .tie then "*" else "" end)]]]'
}

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x","y"]'
} | write_linesets
assert_eq '[["A",["B"]]]' "$(candidates | summarise)" "candidates: a subset gives a pair"

{
	entry A "$cand_in" 3 '[]'
	entry B "$cand_in" 3 '["x"]'
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: an empty set gives no pair"

{
	entry A "$cand_in" 3 '["x"]'
	entry S "$cand_scenario" 1 '["x"]'
} | write_linesets
assert_eq '[["A",["S"]]]' "$(candidates | summarise)" "candidates: a scenario is the kept test"

{
	entry A "$cand_in" 1 '["x"]'
	entry B "$cand_out" 3 '["x","y"]'
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: a lower level is never the kept test"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_out" 3 '["x","y"]'
} | write_linesets
printf 'A\n' >"$cand_work/rejected.txt"
assert_eq '[]' "$(candidates --rejected "$cand_work/rejected.txt" | summarise)" "candidates: a rejected test ID gives no pair"

printf '# comment\n\nbackend/libs/a/tests/test_*.py\n' >"$cand_work/excluded.txt"
assert_eq '[]' "$(candidates --excluded "$cand_work/excluded.txt" | summarise)" "candidates: an excluded file gives no pair as the deleted test"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_out" 3 '["x","y"]'
} | write_linesets
printf 'backend/libs/b/tests/test_*.py\n' >"$cand_work/excluded.txt"
assert_eq '[["A",["B"]]]' "$(candidates --excluded "$cand_work/excluded.txt" | summarise)" "candidates: an excluded file can be a kept test"

printf '# comment\n\nB\n' >"$cand_work/deleted.txt"
assert_eq '[]' "$(candidates --deleted "$cand_work/deleted.txt" | summarise)" "candidates: a test that another PR deletes is never a kept test"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_out" 3 '["x","y"]'
	entry C "$cand_out" 3 '["x","y","z"]'
} | write_linesets
assert_eq '[["A",["C"]]]' "$(candidates --deleted "$cand_work/deleted.txt" | summarise)" "candidates: a deleted first kept test leaves the second as the kept test"

{
	entry A "$cand_in" 3 '["x"]' true
	entry B "$cand_in" 3 '["x","y"]'
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: a failed test is not a deleted test"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x","y"]' true
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: a failed test is not a kept test"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x"]'
} | write_linesets
assert_eq '[["B",["A*"]]]' "$(candidates | summarise)" "candidates: a tie gives one pair with the larger ID deleted"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_out" 3 '["x"]'
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: a tie with the larger ID in another suite gives no pair"

{
	entry A "$cand_out" 3 '["x"]'
	entry B "$cand_in" 3 '["x"]'
} | write_linesets
assert_eq '[["B",["A*"]]]' "$(candidates | summarise)" "candidates: a tie with the larger ID in the suite gives one pair"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in_other" 3 '["x"]'
} | write_linesets
printf 'backend/libs/a/tests/test_other.py\n' >"$cand_work/excluded.txt"
assert_eq '[["A",["B*"]]]' "$(candidates --excluded "$cand_work/excluded.txt" | summarise)" "candidates: a tie with the larger ID excluded deletes the smaller"

printf 'B\n' >"$cand_work/rejected.txt"
assert_eq '[["A",["B*"]]]' "$(candidates --rejected "$cand_work/rejected.txt" | summarise)" "candidates: a tie with the larger ID rejected deletes the smaller"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x"]'
} | write_linesets
printf 'backend/libs/a/tests/test_a.py\n' >"$cand_work/excluded.txt"
assert_eq '[]' "$(candidates --excluded "$cand_work/excluded.txt" | summarise)" "candidates: a tie between two excluded tests gives no pair"

{
	entry A "$cand_front" 2 '["x"]'
	entry S "$cand_front_other" 1 '["x"]'
} | write_linesets
assert_eq '[["A",["S"]]]' "$(candidates --suite frontend/src/features/x | summarise)" "candidates: equal sets at different levels delete the lower level"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x","y"]'
	entry C "$cand_in" 3 '["x","y","z"]'
} | write_linesets
assert_eq '[["A",["B","C"]],["B",["C"]]]' "$(candidates | summarise)" "candidates: a chain lists both kept tests"

{
	entry A "$cand_in" 3 '["x"]'
	for id in B C D E F G; do entry "$id" "$cand_out" 3 '["x","y"]'; done
} | write_linesets
assert_eq '5' "$(candidates | jq '.[0].kept | length')" "candidates: the kept list holds five"

{
	entry A "$cand_out" 3 '["x"]'
	entry B "$cand_out" 3 '["x","y"]'
} | write_linesets
assert_eq '[]' "$(candidates | summarise)" "candidates: a test outside the suite is never deleted"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x","y"]'
} | write_linesets
assert_eq '[{"id":"B","run":"run-B","tie":false}]' "$(candidates | jq -c '.[0].kept')" "candidates: a kept test carries its run target"

{
	entry A "$cand_in" 3 '["x"]'
	entry B "$cand_in" 3 '["x","y"]'
	entry C "$cand_in" 3 '["z"]'
	entry S "$cand_scenario" 1 '["z","w"]'
} | write_linesets
assert_eq '[["C",["S"]],["A",["B"]]]' "$(candidates | summarise)" "candidates: a pair whose first kept test is a scenario comes first"
assert_eq '[["C",["S"]]]' "$(candidates --limit 1 | summarise)" "candidates: the limit keeps the first pairs"
assert_eq '2' "$(candidates | jq length)" "candidates: no limit prints each pair"

rm -rf "$cand_tree" "$cand_work"
