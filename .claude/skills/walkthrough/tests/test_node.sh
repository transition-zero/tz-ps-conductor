# shellcheck shell=bash
out=$(node "$here/node.test.ts" 2>&1) && rc=0 || rc=$?
echo "$out"
assert_eq 0 "$rc" "node: compose.ts and runner.ts"
