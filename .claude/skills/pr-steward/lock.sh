#!/usr/bin/env bash
# lock.sh state <now_epoch>   held|free, from the tracker's comments on stdin
# lock.sh stale <now_epoch>   the id of each expired marker, one per line
set -euo pipefail
expiry=3300

markers() {
	jq -r --argjson now "$1" '
		.[] | select((.body | split("\n")[0]) == "<!-- pr-steward:working -->")
		| {id, age: ($now - (.created_at | fromdateiso8601))}
		| select(.age >= 0) | "\(.id)\t\(.age)"'
}

case "${1:-}" in
state)
	markers "${2:?now}" | awk -F'\t' -v e="$expiry" '$2 < e {h=1} END {print (h ? "held" : "free")}'
	;;
stale)
	markers "${2:?now}" | awk -F'\t' -v e="$expiry" '$2 >= e {print $1}'
	;;
*)
	echo "usage: $0 state|stale <now_epoch>" >&2
	exit 2
	;;
esac
