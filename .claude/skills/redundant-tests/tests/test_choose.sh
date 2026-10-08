# shellcheck shell=bash
choose() {
	$py "$skill/choose.py"
}

# run_choose <suites json> <examined json> <locked json> <last_change json> <cap>
run_choose() {
	jq -n --argjson suites "$1" --argjson examined "$2" --argjson locked "$3" \
		--argjson last_change "$4" --argjson cap "$5" \
		'{suites: $suites, examined: $examined, locked: $locked, last_change: $last_change, cap: $cap}' | choose
}

choose_stderr=$(mktemp)
choose_changed='{"backend":"2026-10-07T09:00:00Z","frontend":"2026-10-07T09:00:00Z"}'

assert_eq '["backend/b","backend/c","backend/a"]' \
	"$(run_choose '["backend/a","backend/b","backend/c"]' '{"backend/a":"2026-10-01T00:00:00Z"}' '[]' "$choose_changed" 3 |
		jq -c '.chosen')" \
	"choose: a suite with no date comes before a suite with a date"

assert_eq '["backend/c","backend/b","backend/a"]' \
	"$(run_choose '["backend/a","backend/b","backend/c"]' \
		'{"backend/a":"2026-09-03T00:00:00Z","backend/b":"2026-09-02T00:00:00Z","backend/c":"2026-09-01T00:00:00Z"}' \
		'[]' "$choose_changed" 3 | jq -c '.chosen')" \
	"choose: suites with dates come oldest first"

assert_eq '["backend/a","backend/b"]' \
	"$(run_choose '["backend/a","backend/b"]' '{}' '[]' '{}' 3 | jq -c '.chosen')" \
	"choose: two suites with no date keep the order of suites"

assert_eq '["backend/a","backend/b"]' \
	"$(run_choose '["backend/a","backend/b","backend/c"]' \
		'{"backend/a":"2026-09-01T00:00:00Z","backend/b":"2026-09-01T00:00:00Z","backend/c":"2026-09-01T00:00:00Z"}' \
		'[]' "$choose_changed" 2 | jq -c '.chosen')" \
	"choose: equal dates keep the order of suites"

assert_eq '{"chosen":["backend/a"],"locked":["frontend/ui"],"unchanged":[],"left_by_cap":[]}' \
	"$(run_choose '["backend/a","frontend/ui"]' '{}' '["frontend/ui"]' "$choose_changed" 3 | jq -c '.')" \
	"choose: a locked suite goes in locked, not chosen"

assert_eq '{"chosen":["backend/b"],"locked":[],"unchanged":["frontend/ui"],"left_by_cap":[]}' \
	"$(run_choose '["frontend/ui","backend/b"]' '{"frontend/ui":"2026-09-01T00:00:00Z"}' '[]' \
		'{"backend":"2026-10-07T09:00:00Z","frontend":"2026-08-31T00:00:00Z"}' 3 | jq -c '.')" \
	"choose: a suite whose side changed before its date is unchanged"

assert_eq '["frontend/ui"]' \
	"$(run_choose '["frontend/ui"]' '{"frontend/ui":"2026-09-01T00:00:00Z"}' '[]' \
		'{"frontend":"2026-09-01T00:00:00Z"}' 3 | jq -c '.unchanged')" \
	"choose: a suite whose side changed at its date is unchanged"

assert_eq '["frontend/ui"]' \
	"$(run_choose '["frontend/ui"]' '{"frontend/ui":"2026-09-01T00:00:00Z"}' '[]' \
		'{"frontend":"2026-09-01T00:00:01Z"}' 3 | jq -c '.chosen')" \
	"choose: a suite whose side changed after its date is chosen"

assert_eq '["frontend/ui"]' \
	"$(run_choose '["frontend/ui"]' '{"frontend/ui":"2026-09-01T02:00:00+02:00"}' '[]' \
		'{"frontend":"2026-08-31T23:30:00Z"}' 3 | jq -c '.unchanged')" \
	"choose: an offset timestamp compares as an instant"

assert_eq '["frontend/ui"]' \
	"$(run_choose '["frontend/ui"]' '{}' '[]' '{"frontend":"2026-01-01T00:00:00Z"}' 3 | jq -c '.chosen')" \
	"choose: a suite with no date is never unchanged"

assert_eq '["frontend/ui"]' \
	"$(run_choose '["frontend/ui"]' '{"frontend/ui":"2026-09-01T00:00:00Z"}' '[]' \
		'{"backend":"2026-01-01T00:00:00Z"}' 3 | jq -c '.chosen')" \
	"choose: a side missing from last_change counts as changed"

assert_eq '{"chosen":["backend/a","backend/b"],"locked":[],"unchanged":[],"left_by_cap":["backend/c","backend/d"]}' \
	"$(run_choose '["backend/a","backend/b","backend/c","backend/d"]' '{}' '[]' "$choose_changed" 2 | jq -c '.')" \
	"choose: the cap leaves the rest in order"

assert_eq '{"chosen":["backend/c"],"locked":["backend/a"],"unchanged":["backend/b"],"left_by_cap":["backend/d"]}' \
	"$(run_choose '["backend/a","backend/b","backend/c","backend/d"]' \
		'{"backend/b":"2026-10-08T00:00:00Z"}' '["backend/a"]' "$choose_changed" 1 | jq -c '.')" \
	"choose: a locked or unchanged suite does not use a cap place"

assert_eq '[]' \
	"$(run_choose '["backend/a"]' '{}' '[]' "$choose_changed" 0 | jq -c '.chosen')" \
	"choose: a cap of zero chooses nothing"

if printf 'not json' | choose 2>"$choose_stderr" >/dev/null; then
	assert_eq "non-zero" "zero" "choose: input that is not JSON exits non-zero"
else
	assert_eq "yes" "$([ -s "$choose_stderr" ] && echo yes || echo no)" "choose: input that is not JSON exits non-zero with a message"
fi

if printf '{"cap":3}' | choose 2>"$choose_stderr" >/dev/null; then
	assert_eq "non-zero" "zero" "choose: a missing suites key exits non-zero"
else
	assert_eq "yes" "$([ -s "$choose_stderr" ] && echo yes || echo no)" "choose: a missing suites key exits non-zero with a message"
fi

if printf '{"suites":[]}' | choose 2>"$choose_stderr" >/dev/null; then
	assert_eq "non-zero" "zero" "choose: a missing cap exits non-zero"
else
	assert_eq "yes" "$([ -s "$choose_stderr" ] && echo yes || echo no)" "choose: a missing cap exits non-zero with a message"
fi

if printf '{"suites":["backend/a"],"examined":{"backend/a":"2026-09-01T00:00:00"},"cap":3}' | choose 2>"$choose_stderr" >/dev/null; then
	assert_eq "non-zero" "zero" "choose: a timestamp with no time zone exits non-zero"
else
	assert_eq "yes" "$([ -s "$choose_stderr" ] && echo yes || echo no)" "choose: a timestamp with no time zone exits non-zero with a message"
fi

rm -f "$choose_stderr"
