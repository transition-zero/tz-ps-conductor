#!/usr/bin/env bash
# Edits one walkthrough's section of the "Walkthrough videos" issue body. A section is
# the lines between "<!-- walkthrough:<slug> -->" and "<!-- /walkthrough:<slug> -->".
#
#   bash video-section.sh put <body.md> <slug> <section.md>
#     prints the body with the section replaced by <section.md>, or, when it has none,
#     added before the closing "---" footer line
#   bash video-section.sh url <body.md> <slug>
#     prints the video URL in the section
set -euo pipefail
mode=$1
body=$2
slug=$3
open="<!-- walkthrough:$slug -->"
close="<!-- /walkthrough:$slug -->"
case $mode in
put)
	awk -v opening="$open" -v closing="$close" -v file="$4" '
		function section(   line) {
			print opening
			while ((getline line < file) > 0) print line
			close(file)
			print closing
		}
		{ sub(/\r$/, "") }
		$0 == opening { lines[++n] = "\001"; found = 1; skip = 1; next }
		skip { if ($0 == closing) skip = 0; next }
		{ lines[++n] = $0 }
		END {
			footer = 0
			if (!found) for (i = n; i > 0; i--) if (lines[i] == "---") { footer = i; break }
			for (i = 1; i <= n; i++) {
				if (lines[i] == "\001") { section(); continue }
				if (i == footer) { section(); print "" }
				print lines[i]
			}
			if (!found && footer == 0) section()
		}
	' "$body"
	;;
url)
	awk -v opening="$open" -v closing="$close" '
		{ sub(/\r$/, "") }
		$0 == opening { inside = 1; next }
		$0 == closing { inside = 0 }
		inside && match($0, /https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9-]+/) {
			print substr($0, RSTART, RLENGTH)
			exit
		}
	' "$body"
	;;
*)
	echo "usage: bash video-section.sh put <body> <slug> <section> | url <body> <slug>" >&2
	exit 2
	;;
esac
