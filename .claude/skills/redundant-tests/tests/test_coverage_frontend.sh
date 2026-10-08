# shellcheck shell=bash
cf_work=$(mktemp -d)
cf_skill="$cf_work/.claude/skills/redundant-tests"
mkdir -p "$cf_skill" "$cf_work/frontend" "$cf_work/bin"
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
	jq -n --arg root "$(pwd -P)" '[["a", "src/a.test.ts", 3], ["b 1", "src/a.test.ts", 9], ["b 2", "src/a.test.ts", 9],
		["c", "src/b/c.test.tsx", 4]] | map({name: .[0], file: "\($root)/\(.[1])", location: {line: .[2], column: 1}})' >"$list"
	;;
run)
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
assert_eq "exec vitest list src/b --json=$cf_work/one/list.json" "$(head -n 1 "$cf_work/one.pnpm")" \
	"coverage-frontend: the path prefix limits the list of tests"
assert_eq 'src/a.test.ts src/a.test.ts:3 src/a.test.ts:9 src/b/c.test.tsx src/b/c.test.tsx:4' \
	"$(cat "$cf_work"/one/runs/*/target | sort | xargs)" \
	"coverage-frontend: each file and line is one target, and each file has one baseline target"
assert_eq "src/a.test.ts -t (?!) --coverage --coverage.reporter=json --coverage.reportOnFailure" \
	"$(cf_vitest_run src/a.test.ts | cut -d ' ' -f 1-6)" "coverage-frontend: the baseline run runs no test"
assert_eq "src/a.test.ts:3 --coverage --coverage.reporter=json --coverage.reportOnFailure" \
	"$(cf_vitest_run src/a.test.ts:3 | cut -d ' ' -f 1-4)" \
	"coverage-frontend: a test run has no name pattern and writes coverage also when the test fails"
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

rm -rf "$cf_work"
