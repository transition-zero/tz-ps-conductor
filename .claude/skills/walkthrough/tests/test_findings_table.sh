# shellcheck shell=bash
d=$(mktemp -d)
issue() { jq -n --argjson n "$1" --arg t "$2" --arg s "$3" '{number: $n, title: $t, state: $s, url: "https://x/issues/\($n)"}'; }
{ issue 1 "Closed one" CLOSED; issue 2 "Hit once" OPEN; issue 3 "Hit | twice" OPEN; } >"$d/issues.json"
t=$'\t'
rows="Q1${t}Hard to do${t}1
Q1${t}Hard to do${t}2
Q1${t}Missing feature${t}3
Q2${t}Missing feature${t}3"
assert_eq "| Issue | Finding | Kind | State | Hit in |
|---|---|---|---|---|
| [#3](https://x/issues/3) | Hit \| twice | Missing feature | open | Q1, Q2 |
| [#2](https://x/issues/2) | Hit once | Hard to do | open | Q1 |
| [#1](https://x/issues/1) | Closed one | Hard to do | closed | Q1 |" "$(printf '%s\n' "$rows" | bash "$skill/findings-table.sh" "$d/issues.json")" "findings-table: open first, then by walkthroughs hit, a pipe in a title escaped"
printf 'Q1\tBug\t9\n' | bash "$skill/findings-table.sh" "$d/issues.json" >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 1 "$([ "$rc" -ne 0 ] && echo 1 || echo 0)" "findings-table: an issue missing from the JSON is an error, not a dropped row"
issue 4 "Comma name" OPEN | jq -s . >"$d/comma.json"
assert_eq "| [#4](https://x/issues/4) | Comma name | Bug | open | Capacity expansion, three nodes; Q2 |" "$(printf 'Capacity expansion, three nodes\tBug\t4\nQ2\tBug\t4\n' | bash "$skill/findings-table.sh" "$d/comma.json" | tail -1)" "findings-table: a walkthrough name with a comma is not split by the list's separator"
rm -rf "$d"
rows=$(grep 'page-issues.sh' "$skill/SKILL.md" | sed 's/^.*page-issues.sh[^|]*| *//')
name="Quickstart A/B & C"
assert_eq "Quickstart A/B & C	a	b" "$(printf 'a\tb\n' | eval "$rows")" "SKILL.md: the rows loop prefixes each row with the name and a tab"
