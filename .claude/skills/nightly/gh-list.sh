#!/usr/bin/env bash
# gh-list.sh <api path> [jq filter]   every page of one GitHub REST list, in place of
#                                      `gh api --paginate <path> [--jq <filter>]`
#
# `gh api --paginate` follows the Link header, whose next-page URLs name the repository by
# its numeric id (`repositories/<id>/…`). The cloud sessions' proxy refuses those with a 403,
# so a listing stopped after its first page, or broke partway, on nearly every routine run
# since 10 Oct, and a lookup that missed the tracker issue made a duplicate of it (#941).
# This asks for `&page=N` on the path as written, and stops at the first page shorter than
# `per_page` (100 unless the path sets it).
#
# Output is what --paginate prints: each page's JSON array on its own, or, with a filter,
# the filter's raw output for each page (`jq -r`). A page that fails to load, or is not an
# array, fails the whole listing (exit non-zero), so a caller never reads a short list as
# the whole one.
set -euo pipefail

path=${1:?usage: gh-list.sh <api path> [jq filter]}
filter=${2:-}
max_pages=${GH_LIST_MAX_PAGES:-50}

case "$path" in
*[?\&]page=*)
	echo "gh-list: the path must not name a page: $path" >&2
	exit 2
	;;
esac
case "$path" in
*[?\&]per_page=*) ;;
*\?*) path="$path&per_page=100" ;;
*) path="$path?per_page=100" ;;
esac
per_page=$(printf '%s\n' "$path" | sed -n 's/.*[?&]per_page=\([0-9][0-9]*\).*/\1/p')

page=1
while :; do
	body=$(gh api "$path&page=$page")
	count=$(printf '%s\n' "$body" | jq 'if type == "array" then length else error("not a list") end') || {
		echo "gh-list: page $page of $path is not a JSON array" >&2
		exit 1
	}
	if [ -n "$filter" ]; then
		printf '%s\n' "$body" | jq -r "$filter"
	else
		printf '%s\n' "$body"
	fi
	[ "$count" -lt "$per_page" ] && exit 0
	page=$((page + 1))
	if [ "$page" -gt "$max_pages" ]; then
		echo "gh-list: $path has more than $max_pages pages" >&2
		exit 3
	fi
done
