# shellcheck shell=bash
lsf_work=$(mktemp -d)
lsf_root="$lsf_work/frontend"
lsf_page="src/features/a/page.test.tsx"
lsf_plain="src/features/a/plain.test.tsx"
lsf_lib="src/lib/x.test.ts"
mkdir -p "$lsf_root/src/features/a" "$lsf_root/src/lib" "$lsf_work/runs"
echo 'renderWithRouter(<Page />);' >"$lsf_root/$lsf_page"
echo 'render(<Plain />);' >"$lsf_root/$lsf_plain"
echo 'expect(x()).toBe(1);' >"$lsf_root/$lsf_lib"

jq -n --arg root "$lsf_root" '[
	["renders the page", "src/features/a/page.test.tsx", 5],
	["case 1", "src/features/a/page.test.tsx", 9],
	["case 2", "src/features/a/page.test.tsx", 9],
	["same name", "src/features/a/plain.test.tsx", 3],
	["same name", "src/lib/x.test.ts", 3],
	["fails", "src/lib/x.test.ts", 7]
] | map({name: .[0], file: "\($root)/\(.[1])", location: {line: .[2], column: 1}})' >"$lsf_work/list.json"

# lsf_file <relative path> <statement counts> [branches]: prints the coverage of one file.
# Each branch is "<id>": {"at": <start line>, "counts": [<count of each path>]}.
lsf_file() {
	local branches='{}'
	[ $# -lt 3 ] || branches=$3
	jq -n --arg key "$lsf_root/$1" --argjson s "$2" --argjson branches "$branches" '{($key): {
		statementMap: {
			"0": {start: {line: 1, column: 0}, end: {line: 1, column: null}},
			"1": {start: {line: 2, column: 4}, end: {line: 2, column: null}},
			"2": {start: {line: 3, column: 0}, end: {line: 3, column: null}}
		},
		s: $s,
		branchMap: ($branches | map_values({type: "if", loc: {start: {line: .at, column: 2}, end: {line: .at, column: 9}}, locations: []})),
		b: ($branches | map_values(.counts))
	}}'
}

# lsf_run <n> <target> <exit code> <coverage of each file...>
lsf_run() {
	local run="$lsf_work/runs/$1"
	mkdir -p "$run"
	echo "$2" >"$run/target"
	echo "$3" >"$run/exit"
	shift 3
	printf '%s\n' "$@" | jq -s 'add // {}' >"$run/coverage-final.json"
}

lsf_shared=$(lsf_file src/lib/grid.ts '{"0":1,"1":0,"2":0}')
lsf_run 1 "$lsf_page:5" 0 \
	"$(lsf_file src/features/a/page.tsx '{"0":1,"1":0,"2":1}' '{"0":{"at":10,"counts":[0,2]},"1":{"at":20,"counts":[3,0]}}')" \
	"$(lsf_file "$lsf_page" '{"0":1,"1":0,"2":0}')" \
	"$(lsf_file "$lsf_lib" '{"0":1,"1":0,"2":0}')" \
	"$(lsf_file src/test/setup.ts '{"0":1,"1":0,"2":0}')" \
	"$lsf_shared"
lsf_run 2 "$lsf_page:9" 0 "$(lsf_file src/features/a/page.tsx '{"0":0,"1":1,"2":1}' '{"0":{"at":20,"counts":[0,0]}}')"
lsf_run 3 "$lsf_page" 0 "$(lsf_file src/features/a/page.tsx '{"0":0,"1":0,"2":1}' '{"0":{"at":20,"counts":[1,0]}}')"
lsf_run 4 "$lsf_plain:3" 0 "$lsf_shared"
lsf_run 5 "$lsf_plain" 0
lsf_run 6 "$lsf_lib:3" 0 "$(lsf_file src/lib/x.ts '{"0":1,"1":1,"2":0}')"
lsf_run 7 "$lsf_lib:7" 1 "$(lsf_file src/lib/x.ts '{"0":1,"1":0,"2":0}')"
lsf_run 8 "$lsf_lib" 0 "$(lsf_file src/lib/x.ts '{"0":1,"1":0,"2":0}')"
lsf_run global global 0 "$lsf_shared"

$py "$skill/linesets_frontend.py" --list "$lsf_work/list.json" --runs "$lsf_work/runs" \
	--frontend-root "$lsf_root" --out "$lsf_work/frontend.json" || true

# lsf_query <jq filter>
lsf_query() {
	jq -c "$1" "$lsf_work/frontend.json" 2>/dev/null || echo "no output"
}

lsf_rendered="frontend/$lsf_page::renders the page"

assert_eq "{\"file\":\"frontend/$lsf_page\",\"run\":\"$lsf_page:5\",\"level\":1,\"failed\":false}" \
	"$(lsf_query ".\"$lsf_rendered\" | {file, run, level, failed}")" \
	"linesets_frontend: the ID holds the file and the name, and a file that holds renderWithRouter has level 1"
assert_eq '["frontend/src/features/a/page.tsx:b10:2.1","frontend/src/features/a/page.tsx:s1:0"]' \
	"$(lsf_query ".\"$lsf_rendered\".lines")" \
	"linesets_frontend: a counted statement or branch path adds a line, and a count of 0 adds none"
assert_eq '[]' "$(lsf_query ".\"$lsf_rendered\".lines | map(select(contains(\":b20:2.\")))")" \
	"linesets_frontend: a branch path has the label of its position, so another branch ID at that position is the same line"
assert_eq '[]' "$(lsf_query ".\"frontend/$lsf_plain::same name\".lines")" \
	"linesets_frontend: the lines of the global baseline run do not count for any test"
assert_eq '[]' "$(lsf_query '[.[].lines[] | select(test("\\.test\\.|/src/test/"))]')" \
	"linesets_frontend: the coverage of a test file or of src/test adds no line"
assert_eq "{\"run\":\"$lsf_page:9\",\"lines\":[\"frontend/src/features/a/page.tsx:s2:4\"]}" \
	"$(lsf_query ".\"frontend/$lsf_page::case 1\" | {run, lines}")" \
	"linesets_frontend: the lines of the baseline run of the file do not count"
assert_eq 'false' "$(lsf_query "has(\"frontend/$lsf_page::case 2\")")" \
	"linesets_frontend: two tests at the same line give one ID, from the first name"
assert_eq '[2,3]' "$(lsf_query "[.\"frontend/$lsf_plain::same name\", .\"frontend/$lsf_lib::same name\"] | map(.level)")" \
	"linesets_frontend: the same name in two files gives two IDs, with level 2 in src/features and 3 elsewhere"
assert_eq '["frontend/src/lib/x.ts:s2:4"]' "$(lsf_query ".\"frontend/$lsf_lib::same name\".lines")" \
	"linesets_frontend: a test keeps the lines that its baseline does not run"
assert_eq '{"failed":true,"lines":[]}' "$(lsf_query ".\"frontend/$lsf_lib::fails\" | {failed, lines}")" \
	"linesets_frontend: a non-zero exit code marks the test as failed, and a set with only baseline lines is empty"
assert_eq '5' "$(lsf_query 'length')" "linesets_frontend: each test has one entry, and a baseline has none"

jq --arg file "$lsf_root/$lsf_plain" '. + [{name: "same name", file: $file, location: {line: 8, column: 1}}]' \
	"$lsf_work/list.json" >"$lsf_work/clash.json"
lsf_run 9 "$lsf_plain:8" 0
assert_eq "Two tests have the ID frontend/$lsf_plain::same name, at $lsf_plain:3 and $lsf_plain:8" \
	"$($py "$skill/linesets_frontend.py" --list "$lsf_work/clash.json" --runs "$lsf_work/runs" \
		--frontend-root "$lsf_root" --out "$lsf_work/clash-out.json" 2>&1)" \
	"linesets_frontend: two tests with one name in one file stop the script"

rm -rf "$lsf_work"
