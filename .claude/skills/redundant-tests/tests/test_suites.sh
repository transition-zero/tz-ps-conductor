# shellcheck shell=bash
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
mkdir -p "$tree/backend/libs/a/tests" "$tree/backend/libs/b/tests" "$tree/backend/tests/features" \
	"$tree/frontend/src/features/x" "$tree/frontend/src/ui" "$tree/frontend/src/lib" "$tree/frontend/src/sdk"

suite_of() {
	$py -c 'import sys; sys.path.insert(0, sys.argv[1]); from suites import suite_of; print(suite_of(sys.argv[2], sys.argv[3:]))' "$skill" "$1" \
		backend/libs/a/tests backend/libs/b/tests backend/tests backend/tests/features \
		frontend/src frontend/src/features/x frontend/src/lib frontend/src/sdk frontend/src/ui
}

assert_eq "backend/libs/a/tests
backend/libs/b/tests
backend/tests
backend/tests/features
frontend/src
frontend/src/features/x
frontend/src/lib
frontend/src/sdk
frontend/src/ui" "$($py "$skill/suites.py" "$tree")" "suites: the CLI lists each suite in sorted order"
assert_eq "backend/libs/a/tests" "$(suite_of backend/libs/a/tests/test_q.py)" "suites: a lib test belongs to its lib suite"
assert_eq "backend/tests/features" "$(suite_of backend/tests/features/n.feature)" "suites: the longest matching suite wins"
assert_eq "backend/tests" "$(suite_of backend/tests/test_q.py)" "suites: a backend test outside features belongs to backend/tests"
assert_eq "frontend/src" "$(suite_of frontend/src/router.test.tsx)" "suites: frontend/src takes a file directly in it"
assert_eq "None" "$(suite_of frontend/src/test/stack.test.tsx)" "suites: frontend/src takes no file in a nested directory"
assert_eq "frontend/src/features/x" "$(suite_of frontend/src/features/x/sub/a.test.tsx)" "suites: a nested file belongs to its feature suite"

empty=$(mktemp -d)
mkdir -p "$empty/backend/libs/c/tests"
assert_eq "backend/libs/c/tests" "$($py "$skill/suites.py" "$empty")" "suites: a directory that does not exist is not a suite"
rm -rf "$empty"
