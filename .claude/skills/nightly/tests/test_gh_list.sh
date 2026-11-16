# shellcheck shell=bash
# A fake `gh` on PATH serves pages from $pages_dir: `gh api <path>` prints the file named by
# the path's page number, logs the path it was asked for, and fails for a missing page.
fake=$(mktemp -d)
pages_dir="$fake/pages"
mkdir -p "$pages_dir"
cat >"$fake/gh" <<'EOF'
#!/usr/bin/env bash
[ "$1" = api ] || exit 9
printf '%s\n' "$2" >>"$GH_FAKE_LOG"
page=$(printf '%s\n' "$2" | sed -n 's/.*[?&]page=\([0-9]*\).*/\1/p')
[ -f "$GH_FAKE_PAGES/$page.json" ] || { echo "HTTP 403: Numeric-ID repository paths are not supported" >&2; exit 1; }
cat "$GH_FAKE_PAGES/$page.json"
EOF
chmod +x "$fake/gh"
export GH_FAKE_PAGES="$pages_dir" GH_FAKE_LOG="$fake/log"

items() { # first last: a JSON array of {n} objects
	jq -cn --argjson a "$1" --argjson b "$2" '[range($a; $b + 1) | {n: .}]'
}
list() { PATH="$fake:$PATH" bash "$skill/gh-list.sh" "$@"; }
reset() {
	rm -f "$pages_dir"/*.json "$GH_FAKE_LOG"
	: >"$GH_FAKE_LOG"
}

reset
items 1 100 >"$pages_dir/1.json"
items 101 130 >"$pages_dir/2.json"
assert_eq 130 "$(list 'repos/o/r/pulls?state=open&per_page=100' | jq -s 'add | length')" "gh-list: reads every page until a short one"
assert_eq "repos/o/r/pulls?state=open&per_page=100&page=1
repos/o/r/pulls?state=open&per_page=100&page=2" "$(cat "$GH_FAKE_LOG")" "gh-list: asks for page=N on the path as written"

reset
items 1 100 >"$pages_dir/1.json"
items 101 200 >"$pages_dir/2.json"
echo '[]' >"$pages_dir/3.json"
assert_eq 200 "$(list 'repos/o/r/labels' '.[].n' | wc -l | tr -d ' ')" "gh-list: a filter runs on each page, and an exact multiple ends on an empty page"
assert_eq "repos/o/r/labels?per_page=100&page=1" "$(head -1 "$GH_FAKE_LOG")" "gh-list: a path without a query gets per_page=100"

reset
items 1 100 >"$pages_dir/1.json"
list 'repos/o/r/issues?state=open&per_page=100' >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 1 "$rc" "gh-list: a page that fails fails the listing, never a short list (#941)"

reset
echo '{"message":"Not Found"}' >"$pages_dir/1.json"
list 'repos/o/r/pulls/1/reviews' >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 1 "$rc" "gh-list: a page that is not a list fails"

reset
list 'repos/o/r/pulls?page=2' >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 2 "$rc" "gh-list: a path that names a page is refused"

reset
items 1 2 >"$pages_dir/1.json"
items 3 4 >"$pages_dir/2.json"
items 5 6 >"$pages_dir/3.json"
GH_LIST_MAX_PAGES=2 list 'repos/o/r/pulls?per_page=2' >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 3 "$rc" "gh-list: stops with an error past the page cap"

rm -rf "$fake"
