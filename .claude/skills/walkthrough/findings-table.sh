#!/usr/bin/env bash
# Prints the index's findings table. Stdin holds "<walkthrough>\t<kind>\t<number>"
# lines, one per issue a page lists; <issues.json> holds JSON objects, or arrays of them,
# {number, title, state, url}, as `gh issue view <n> --json number,title,state,url`
# gives each. Open issues come first, then those hit in more walkthroughs. "Hit in"
# separates names with "; " when any name holds a comma, so the list reads unambiguously.
#
#   bash findings-table.sh <issues.json>
set -euo pipefail
jq -rn --rawfile rows /dev/stdin --slurpfile issues "$1" '
	($issues | flatten | map({key: (.number | tostring), value: .}) | from_entries) as $by
	| [$rows | split("\n")[] | select(length > 0) | split("\t") | {walkthrough: .[0], kind: .[1], number: .[2]}]
	| group_by(.number)
	| map({
		issue: ($by[.[0].number] // error("issue #\(.[0].number) is not in \($ARGS.positional)")),
		kind: .[0].kind,
		hit: (map(.walkthrough) | unique)
	})
	| sort_by([(.issue.state != "OPEN"), -(.hit | length), .issue.number])
	| "| Issue | Finding | Kind | State | Hit in |",
	  "|---|---|---|---|---|",
	  (.[] | "| [#\(.issue.number)](\(.issue.url)) | \(.issue.title | gsub("\\|"; "\\|")) | \(.kind) | \(.issue.state | ascii_downcase) | \(.hit | join(if any(.[]; contains(",")) then "; " else ", " end)) |")
'
