#!/usr/bin/env bash
# coderabbit-wait.sh state <head sha> <since ISO>   reviewed <sha>|limited <minutes>|waiting,
#                                                   from one PR's issue comments (a JSON array)
# coderabbit-wait.sh <pr> <head sha> <since ISO>    polls every minute until the same answer is
#                                                   not waiting; timeout after 150 polls; exit 1
#                                                   when the fetch fails three polls running or
#                                                   the comments cannot be read
set -euo pipefail

R=repos/transition-zero/tz-ps-composer
here=$(cd "$(dirname "$0")" && pwd)

# Only comments CodeRabbit wrote or edited after the request count. Its walkthrough is edited
# in place and names the commit it covers; while a review runs, the body still carries the
# previous coverage, so an in-progress body is never an answer. A limit reply without a time
# is retried after 15 minutes. The filter must parse on jq 1.6, which CI runs: no `f(x)?.field`,
# and every `if` has an `else`.
state() {
	jq -r --arg head "$1" --arg since "$2" '
		($since | fromdateiso8601) as $t
		| [.[] | select(.user.login == "coderabbitai[bot]")
		   | select((.updated_at | fromdateiso8601) > $t)
		   | select(.body | test("review in progress by coderabbit"; "i") | not)]
		| sort_by(.updated_at) as $new
		| ([$new[] | .body | capture("\"coveredCommitId\":\"(?<s>[0-9a-f]{7,40})\"").s] | last) as $covered
		| ([$new[] | select(.body | test("review limit (is currently )?reached|rate limit"; "i"))] | last) as $limit
		| if $covered != null and ($head | startswith($covered)) then "reviewed \($covered)"
		  elif $limit != null then "limited \(($limit.body | capture("available in (?<m>[0-9]+) minute").m) // "15")"
		  else "waiting" end'
}

case "${1:-}" in
state)
	state "${2:?head}" "${3:?since}"
	;;
'' | -*)
	echo "usage: $0 state <head> <since> | $0 <pr> <head> <since>" >&2
	exit 2
	;;
*)
	pr=$1
	head=${2:?head}
	since=${3:?since}
	failed=0
	for _ in $(seq 1 150); do
		if ! comments=$(bash "$here/../nightly/gh-list.sh" "$R/issues/$pr/comments?per_page=100" | jq -s add); then
			failed=$((failed + 1))
			[ "$failed" -lt 3 ] || {
				echo "coderabbit-wait: could not fetch the comments of #$pr three times running" >&2
				exit 1
			}
			sleep 60
			continue
		fi
		failed=0
		answer=$(state "$head" "$since" <<<"$comments")
		[ "$answer" = waiting ] || {
			echo "$answer"
			exit 0
		}
		sleep 60
	done
	echo timeout
	;;
esac
