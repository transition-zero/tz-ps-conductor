#!/usr/bin/env bash
# coderabbit.sh slot <now_epoch>   free|wait <minutes>, from {reviews, comments} across open PRs
# coderabbit.sh reviewed           reviewed|none, from {reviews, comments} for one PR
set -euo pipefail

# A review with nothing to fix posts no review object, only its "## Walkthrough" summary
# or a "Review finished" notice. A rate-limit notice replaces the summary. An empty-bodied
# review is a reply in a thread. The walkthrough is edited on pauses and replies, so its
# updated_at is never a review time.
events='
	def cr: .user.login == "coderabbitai[bot]";
	[.reviews[] | select(cr) | select((.body // "") != "") | .submitted_at | fromdateiso8601] as $reviews
	| [.comments[] | select(cr) | select(.body | test("Review finished")) | .created_at // .updated_at | fromdateiso8601] as $finished
	| [.comments[] | select(cr) | select(.body | contains("## Walkthrough"))] as $summaries
	| [.comments[] | select(cr) | (.body | capture("available in (?<m>[0-9]+) minute")?) as $c
	   | select($c != null) | (.updated_at | fromdateiso8601) + (($c.m | tonumber) * 60)] as $limits
	| {reviews: ($reviews + $finished), summaries: ($summaries | length), limits: $limits}'

case "${1:-}" in
slot)
	jq -r --argjson now "${2:?now}" "$events"'
		| ([(.reviews | max // 0) + 3600] + .limits | max) as $until
		| if $until <= $now then "free" else "wait \((($until - $now) / 60) | ceil | if . < 1 then 1 else . end)" end'
	;;
reviewed)
	jq -r "$events"' | if (.reviews | length) + .summaries > 0 then "reviewed" else "none" end'
	;;
*)
	echo "usage: $0 slot <now_epoch> | reviewed" >&2
	exit 2
	;;
esac
