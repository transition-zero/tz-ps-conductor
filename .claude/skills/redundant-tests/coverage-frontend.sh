#!/usr/bin/env bash
set -euo pipefail
skill=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$skill/../../.." && pwd)
frontend=$(cd "$repo/frontend" && pwd -P)
mkdir -p "$1"
out=$(cd "$1" && pwd)
prefix=${2:-}
cd "$frontend"
shopt -s nullglob

parallel_runs=4
# A test name pattern that matches no name: the baseline run imports the file and runs no test.
no_test='(?!)'

run_target() {
	local number=$1 target=$2 run="$out/runs/$1" filter=() status=0
	[[ "$target" == *:* ]] || filter=(-t "$no_test")
	pnpm exec vitest run "$target" "${filter[@]}" --coverage --coverage.reporter=json \
		--coverage.reportOnFailure --coverage.reportsDirectory="$run" >"$out/logs/$number" 2>&1 || status=$?
	mkdir -p "$run"
	echo "$target" >"$run/target"
	echo "$status" >"$run/exit"
}
export -f run_target
export out no_test

rm -rf "$out/runs" "$out/logs"
mkdir -p "$out/runs" "$out/logs"
pnpm exec vitest list ${prefix:+"$prefix"} --json="$out/list.json" >"$out/list.log" 2>&1 || {
	tail -n 40 "$out/list.log" >&2
	exit 1
}

jq -r --arg root "$frontend/" '[.[] | (.file | ltrimstr($root)) as $file | $file, "\($file):\(.location.line)"]
	| unique | to_entries[] | "\(.key) \(.value)"' "$out/list.json" >"$out/targets.txt"
xargs -P "$parallel_runs" -L 1 bash -c 'run_target "$1" "$2"' _ <"$out/targets.txt"

for run in "$out"/runs/*; do
	[ -f "$run/coverage-final.json" ] && continue
	echo "No coverage-final.json for the target $(cat "$run/target"). The end of its log:" >&2
	tail -n 40 "$out/logs/$(basename "$run")" >&2
	exit 1
done

uv run --project "$repo/backend" python "$skill/linesets_frontend.py" --list "$out/list.json" \
	--runs "$out/runs" --frontend-root "$frontend" --out "$out/frontend.json"
