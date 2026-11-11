#!/usr/bin/env bash
# Exits 0 when the issue on stdin (gh issue view <n> --json labels,body) was raised by
# /walkthrough: it has the walkthrough label and the marker line the skill writes.
# Only such an issue may be closed by a refresh.
set -euo pipefail
jq -e '((.labels // []) | map(.name) | index("walkthrough")) != null
	and ((.body // "") | split("\n") | index("<!-- raised-by: /walkthrough -->")) != null' >/dev/null
