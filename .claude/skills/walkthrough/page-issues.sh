#!/usr/bin/env bash
# Prints "<kind>\t<issue number>" for each issue a walkthrough page lists under its
# "## Bugs", "## Missing features" and "## Hard to do" sections.
#
#   bash page-issues.sh <page.md>
set -euo pipefail
awk '
	/^## / {
		kind = ""
		if ($0 == "## Bugs") kind = "Bug"
		if ($0 == "## Missing features") kind = "Missing feature"
		if ($0 == "## Hard to do") kind = "Hard to do"
		next
	}
	kind != "" && match($0, /\/issues\/[0-9]+/) {
		print kind "\t" substr($0, RSTART + 8, RLENGTH - 8)
	}
' "$1"
