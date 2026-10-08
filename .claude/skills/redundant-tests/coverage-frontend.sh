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
# Vitest runs each file whose path holds the filter, so no other test path may hold this name.
global_file=src/redundant-tests-baseline.test.ts

run_vitest() {
	local run=$1 log=$2 status=0
	shift 2
	pnpm exec vitest run "$@" --coverage --coverage.reporter=json --coverage.reportOnFailure \
		--coverage.reportsDirectory="$run" >"$log" 2>&1 || status=$?
	mkdir -p "$run"
	echo "$status" >"$run/exit"
}

run_target() {
	local number=${1%%$'\t'*} target=${1#*$'\t'} filter=()
	[[ "$target" == *:* ]] || filter=(-t "$no_test")
	run_vitest "$out/runs/$number" "$out/logs/$number" "$target" "${filter[@]}"
	echo "$target" >"$out/runs/$number/target"
}
export -f run_vitest run_target
export out no_test

list_tests() {
	[ ! -d "$prefix" ] || prefix="${prefix%/}/"
	pnpm exec vitest list ${prefix:+"$prefix"} --json="$out/list.json" >"$out/list.log" 2>&1 || {
		tail -n 40 "$out/list.log" >&2
		exit 1
	}
}

check_paths() {
	local clash
	clash=$(jq -r --arg root "$frontend/" '[.[].file | ltrimstr($root)] | unique | . as $files
		| [$files[] as $long | $files[] as $short | select($long != $short)
			| select($long | ascii_downcase | contains($short | ascii_downcase))
			| "The test file path \($long) holds \($short), so Vitest runs both for one target. Rename one of the two files."]
		| .[0] // empty' "$out/list.json")
	[ -z "$clash" ] || {
		echo "$clash" >&2
		exit 1
	}
}

write_targets() {
	jq -r --arg root "$frontend/" '[.[] | (.file | ltrimstr($root)) as $file | $file, "\($file):\(.location.line)"]
		| unique | to_entries[] | "\(.key)\t\(.value)"' "$out/list.json" >"$out/targets.txt"
}

run_global_baseline() {
	trap 'rm -f "$frontend/$global_file"' EXIT
	printf 'import { test } from "vitest";\n\ntest("redundant-tests baseline", () => {});\n' >"$global_file"
	run_vitest "$out/runs/global" "$out/logs/global" "$global_file"
	rm -f "$global_file"
	echo global >"$out/runs/global/target"
}

check_coverage() {
	for run in "$out"/runs/*; do
		[ -f "$run/coverage-final.json" ] && continue
		echo "No coverage-final.json for the target $(cat "$run/target"). The end of its log:" >&2
		tail -n 40 "$out/logs/$(basename "$run")" >&2
		exit 1
	done
}

rm -rf "$out/runs" "$out/logs" "$global_file"
mkdir -p "$out/runs" "$out/logs"
list_tests
check_paths
write_targets
run_global_baseline
tr '\n' '\0' <"$out/targets.txt" | xargs -0 -n 1 -P "$parallel_runs" bash -c 'run_target "$1"' _
check_coverage
uv run --project "$repo/backend" python "$skill/linesets_frontend.py" --list "$out/list.json" \
	--runs "$out/runs" --frontend-root "$frontend" --out "$out/frontend.json"
