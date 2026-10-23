#!/usr/bin/env bash
# coderabbit-wait.sh state <head sha> <since ISO>   reviewed <sha>|limited <minutes>|waiting,
#                                                   from one PR's issue comments (a JSON array)
# coderabbit-wait.sh <pr> <head sha> <since ISO>    polls every minute until the same answer is
#                                                   not waiting; timeout after 150 polls
set -euo pipefail

R=repos/transition-zero/tz-ps-composer

# Only comments CodeRabbit wrote or edited after the request count. Its walkthrough is edited
# in place and names the commit it covers; while a review runs, the body still carries the
# previous coverage, so an in-progress body is never an answer. A limit reply without a time
# is retried after 15 minutes.
state() {
	jq -r --arg head "$1" --arg since "$2" '
		($since | fromdateiso8601) as $t
		| [.[] | select(.user.login == "coderabbitai[bot]")
		   | select((.updated_at | fromdateiso8601) > $t)
		   | select(.body | test("review in progress by coderabbit"; "i") | not)]
		| sort_by(.updated_at) as $new
		| ([$new[] | .body | capture("\"coveredCommitId\":\"(?<s>[0-9a-f]{7,40})\"")?.s] | last) as $covered
		| ([$new[] | select(.body | test("review limit (is currently )?reached|rate limit"; "i"))] | last) as $limit
		| if $covered != null and ($head | startswith($covered)) then "reviewed \($covered)"
		  elif $limit != null then "limited \($limit.body | capture("available in (?<m>[0-9]+) minute")?.m // "15")"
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
	for _ in $(seq 1 150); do
		answer=$(gh api --paginate "$R/issues/$pr/comments?per_page=100" | jq -s add | state "$head" "$since") || answer=waiting
		[ "$answer" = waiting ] || {
			echo "$answer"
			exit 0
		}
		sleep 60
	done
	echo timeout
	;;
esac
