#!/usr/bin/env bash
# same-diff.sh <a> <b>   same|changed, ignoring index and hunk-header lines
set -euo pipefail
[ $# -eq 2 ] || {
	echo "usage: $0 <diff a> <diff b>" >&2
	exit 2
}
for f in "$1" "$2"; do
	[ -s "$f" ] || {
		echo "same-diff: $f is missing or empty; a failed git diff must not pass as same" >&2
		exit 2
	}
done
strip() { grep -v -E '^(index |@@ )' "$1" || true; }
if cmp -s <(strip "$1") <(strip "$2"); then echo same; else echo changed; fi
