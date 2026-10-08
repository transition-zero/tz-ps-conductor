# shellcheck shell=bash
cf_work=$(mktemp -d)
cf_skill="$cf_work/.claude/skills/redundant-tests"
cf_global="src/redundant-tests-baseline.test.ts"
mkdir -p "$cf_skill" "$cf_work/frontend/src/b" "$cf_work/bin"
cp "$skill/coverage-frontend.sh" "$cf_skill/"

cat >"$cf_work/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_LOG"
for argument in "$@"; do
	case "$argument" in
	--json=*) list=${argument#--json=} ;;
	--coverage.reportsDirectory=*) reports=${argument#--coverage.reportsDirectory=} ;;
	esac
done
case "$3" in
list)
	jq -n --arg root "$(pwd -P)" --arg clash "${STUB_CLASH:-}" '[["a", "src/a.test.ts", 3], ["b 1", "src/a.test.ts", 9],
		["b 2", "src/a.test.ts", 9], ["c", "src/b/c.test.tsx", 4], ["d", "src/b/it'"'"'s d.test.ts", 2]]
		+ (if $clash == "" then [] else [["e", $clash, 1]] end)
		| map({name: .[0], file: "\($root)/\(.[1])", location: {line: .[2], column: 1}})' >"$list"
	;;
run)
	[ ! -f "$4" ] || echo "the file $4 exists" >>"$STUB_LOG"
	[ "$4" != "${STUB_KILL:-}" ] || kill -TERM "$PPID"
	if [ "$4" = "${STUB_NO_COVERAGE:-}" ]; then
		echo "Error: no test found"
		exit 1
	fi
	mkdir -p "$reports"
	echo '{}' >"$reports/coverage-final.json"
	[ "$4" != "${STUB_FAILED:-}" ] || exit 1
	;;
esac
STUB
printf '#!/usr/bin/env bash\necho "$*" >"$STUB_UV_LOG"\n' >"$cf_work/bin/uv"
chmod +x "$cf_work/bin/pnpm" "$cf_work/bin/uv"

# cf_run <out dir> [arguments...]: prints the exit status of coverage-frontend.sh.
cf_run() {
	local status=0 out=$1
	shift
	STUB_LOG="$out.pnpm" STUB_UV_LOG="$out.uv" PATH="$cf_work/bin:$PATH" \
		bash "$cf_skill/coverage-frontend.sh" "$out" "$@" >/dev/null 2>"$out.stderr" || status=$?
	echo "$status"
}

# cf_vitest_run <target>: prints the arguments of the vitest run of one target.
cf_vitest_run() {
	grep -F "exec vitest run $1 " "$cf_work/one.pnpm" | cut -d ' ' -f 4-
}

assert_eq '0' "$(STUB_FAILED=src/a.test.ts:9 cf_run "$cf_work/one" src/b)" "coverage-frontend: a failed test does not stop the script"
assert_eq "exec vitest list src/b/ --json=$cf_work/one/list.json" "$(head -n 1 "$cf_work/one.pnpm")" \
	"coverage-frontend: a directory prefix limits the list of tests to that directory"
assert_eq "global|src/a.test.ts|src/a.test.ts:3|src/a.test.ts:9|src/b/c.test.tsx|src/b/c.test.tsx:4|src/b/it's d.test.ts|src/b/it's d.test.ts:2" \
	"$(cat "$cf_work"/one/runs/*/target | sort | paste -sd '|')" \
	"coverage-frontend: each file and line is one target, each file has one baseline target, and a space or a quote is safe"
assert_eq "src/a.test.ts -t (?!) --coverage --coverage.reporter=json --coverage.reportOnFailure" \
	"$(cf_vitest_run src/a.test.ts | cut -d ' ' -f 1-6)" "coverage-frontend: the baseline run of a file runs no test"
assert_eq "src/a.test.ts:3 --coverage --coverage.reporter=json --coverage.reportOnFailure" \
	"$(cf_vitest_run src/a.test.ts:3 | cut -d ' ' -f 1-4)" \
	"coverage-frontend: a test run has no name pattern and writes coverage also when the test fails"
assert_eq "$cf_global --coverage --coverage.reporter=json --coverage.reportOnFailure" \
	"$(cf_vitest_run "$cf_global" | cut -d ' ' -f 1-4)" "coverage-frontend: the global baseline run runs its empty test"
assert_eq "the file $cf_global exists" "$(grep -F "the file $cf_global exists" "$cf_work/one.pnpm")" \
	"coverage-frontend: the empty test file exists during the global baseline run"
assert_eq 'no' "$([ -e "$cf_work/frontend/$cf_global" ] && echo yes || echo no)" \
	"coverage-frontend: the empty test file is gone after the run"
assert_eq "exec vitest list src/b/ --json=$cf_work/one/list.json" "$(grep -m 1 -B 1 -F "run $cf_global " "$cf_work/one.pnpm" | head -n 1)" \
	"coverage-frontend: the list step runs before the empty test file exists"
assert_eq '1 0' "$(for target in src/a.test.ts:9 src/a.test.ts:3; do
	cat "$(dirname "$(grep -lx "$target" "$cf_work"/one/runs/*/target)")/exit"
done | xargs)" "coverage-frontend: the exit file holds the exit code of the run"
assert_eq "--list $cf_work/one/list.json --runs $cf_work/one/runs" "$(grep -o -- '--list [^ ]* --runs [^ ]*' "$cf_work/one.uv")" \
	"coverage-frontend: linesets_frontend.py reads the list and the runs"

assert_eq '1' "$(STUB_NO_COVERAGE=src/b/c.test.tsx:4 cf_run "$cf_work/two")" \
	"coverage-frontend: a run with no coverage file stops the script"
assert_eq 'No coverage-final.json for the target src/b/c.test.tsx:4. The end of its log:
Error: no test found' "$(cat "$cf_work/two.stderr")" "coverage-frontend: a run with no coverage file prints its target and its log"
assert_eq 'exec vitest list --json=' "$(head -n 1 "$cf_work/two.pnpm" | grep -o 'exec vitest list --json=')" \
	"coverage-frontend: with no path prefix, the list holds all tests"

assert_eq '143 no' "$(STUB_KILL=$cf_global cf_run "$cf_work/three") $([ -e "$cf_work/frontend/$cf_global" ] && echo yes || echo no)" \
	"coverage-frontend: the empty test file is gone also when the script stops during its run"

assert_eq '1' "$(STUB_CLASH=src/b/C.test.ts cf_run "$cf_work/four")" \
	"coverage-frontend: a test file path that holds another stops the script"
assert_eq 'The test file path src/b/c.test.tsx holds src/b/C.test.ts, so Vitest runs both for one target. Rename one of the two files.' \
	"$(cat "$cf_work/four.stderr")" "coverage-frontend: the stop message names both files"
assert_eq '0' "$(grep -c 'vitest run' "$cf_work/four.pnpm")" "coverage-frontend: a clash of paths stops the script before the runs"

rm -rf "$cf_work"
