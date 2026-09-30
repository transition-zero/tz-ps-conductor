#!/usr/bin/env bash
# same-diff.sh <a> <b>   same|changed, ignoring index and hunk-header lines
set -euo pipefail
[ $# -eq 2 ] || {
	echo "usage: $0 <diff a> <diff b>" >&2
	exit 2
}
strip() { grep -v -E '^(index |@@ )' "$1" || true; }
if cmp -s <(strip "$1") <(strip "$2"); then echo same; else echo changed; fi
