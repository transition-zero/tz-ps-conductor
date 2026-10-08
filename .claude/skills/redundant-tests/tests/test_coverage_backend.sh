# shellcheck shell=bash
cb_work=$(mktemp -d)
cb_skill="$cb_work/.claude/skills/redundant-tests"
mkdir -p "$cb_skill" "$cb_work/backend" "$cb_work/bin"
cp "$skill/coverage-backend.sh" "$cb_skill/"

cat >"$cb_work/bin/uv" <<'STUB'
#!/usr/bin/env bash
case "$*" in
*--collect-only*) exit 0 ;;
*"pytest -n"*)
	echo "FAILED tests/test_x.py::test_a - AssertionError"
	exit "$STUB_PYTEST_STATUS"
	;;
esac
STUB
chmod +x "$cb_work/bin/uv"

# cb_run <pytest status>: prints the exit status of coverage-backend.sh.
cb_run() {
	local status=0
	STUB_PYTEST_STATUS=$1 PATH="$cb_work/bin:$PATH" bash "$cb_skill/coverage-backend.sh" "$cb_work/out" \
		>/dev/null 2>"$cb_work/stderr" || status=$?
	echo "$status"
}

assert_eq '2' "$(cb_run 2)" "coverage-backend: a pytest status above 1 stops the script with that status"
assert_eq 'FAILED tests/test_x.py::test_a - AssertionError' "$(tail -n 1 "$cb_work/stderr")" \
	"coverage-backend: a pytest status above 1 prints the end of the pytest log"
assert_eq '0' "$(cb_run 1)" "coverage-backend: a pytest status of 1 continues"
assert_eq 'FAILED tests/test_x.py::test_a - AssertionError' "$(cat "$cb_work/out/failures.txt")" \
	"coverage-backend: the failed tests go in the failures file"

rm -rf "$cb_work"
