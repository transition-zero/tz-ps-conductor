#!/usr/bin/env bash
# order.sh   the rungs above {start} in {pulls, start}, depth-first, oldest child first:
#            <number>\t<branch>\t<parent branch>\t<head sha>
set -euo pipefail

jq -r '
	.start as $start | .pulls as $p
	| def above($ref): [$p[] | select(.base.ref == $ref)] | sort_by(.created_at)
		| .[] | ., above(.head.ref);
	([$p[] | select(.number == $start)] | first) as $s
	| if $s == null then error("#\($start) is not open: after a merge, cascade from the retargeted child") else above($s.head.ref) end
	| "\(.number)\t\(.head.ref)\t\(.base.ref)\t\(.head.sha)"' || exit 3
