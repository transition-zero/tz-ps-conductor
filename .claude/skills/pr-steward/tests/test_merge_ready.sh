# shellcheck shell=bash
bundle() { # author base labels(csv) mergeable_state reviews-json checks-json
	jq -n --arg a "$1" --arg b "$2" --arg l "$3" --arg m "$4" --argjson r "$5" --argjson c "$6" \
		'{pr:{state:"open",draft:false,user:{login:$a},base:{ref:$b},labels:($l|split(",")|map(select(.!=""))|map({name:.})),mergeable_state:$m},reviews:$r,checks:$c}'
}
green='[{"name":"lint","status":"completed","conclusion":"success"},{"name":"test (windows-latest, 3.13)","status":"completed","conclusion":"success"}]'
approved='[{"user":{"login":"jed72"},"state":"APPROVED"}]'
mr() { bash "$skill/merge-ready.sh"; }

assert_eq ready "$(bundle jdunkerley main 'coderabbit done' clean "$approved" "$green" | mr)" "merge: approved, green, reviewed and clean"
assert_eq "not-ready: base is not main" "$(bundle jdunkerley issue-1 'coderabbit done' clean "$approved" "$green" | mr)" "merge: a stacked rung never merges"
assert_eq "not-ready: no coderabbit done" "$(bundle jdunkerley main '' clean "$approved" "$green" | mr)" "merge: owner PR needs its CodeRabbit review"
assert_eq "not-ready: mergeable_state is blocked" "$(bundle jdunkerley main 'coderabbit done' blocked "$approved" "$green" | mr)" "merge: a stale approval leaves it blocked"
assert_eq "not-ready: changes requested" "$(bundle jdunkerley main 'coderabbit done' clean '[{"user":{"login":"jed72"},"state":"APPROVED"},{"user":{"login":"thomaschristopherking"},"state":"CHANGES_REQUESTED"}]' "$green" | mr)" "merge: any change request blocks"
assert_eq ready "$(bundle jdunkerley main 'coderabbit done' clean '[{"user":{"login":"jed72"},"state":"CHANGES_REQUESTED"},{"user":{"login":"jed72"},"state":"APPROVED"}]' "$green" | mr)" "merge: a later approval supersedes a change request"
assert_eq ready "$(bundle jdunkerley main 'coderabbit done' clean '[{"user":{"login":"jed72"},"state":"APPROVED"},{"user":{"login":"jed72"},"state":"COMMENTED"}]' "$green" | mr)" "merge: a later comment does not hide an approval"
assert_eq "not-ready: no approval" "$(bundle jdunkerley main 'coderabbit done' clean '[{"user":{"login":"coderabbitai[bot]"},"state":"APPROVED"}]' "$green" | mr)" "merge: a bot's approval does not count"
assert_eq "not-ready: no approval" "$(bundle jdunkerley main 'coderabbit done' clean '[{"user":{"login":"jdunkerley"},"state":"APPROVED"}]' "$green" | mr)" "merge: the author's own approval does not count"
assert_eq "not-ready: held for the owner" "$(bundle jdunkerley main 'coderabbit done,hold' clean "$approved" "$green" | mr)" "merge: hold blocks"
assert_eq "not-ready: checks not green" "$(bundle jdunkerley main 'coderabbit done' clean "$approved" '[{"name":"test (windows-latest, 3.13)","status":"in_progress","conclusion":null}]' | mr)" "merge: Windows still running blocks"
assert_eq "not-ready: checks not green" "$(bundle jdunkerley main 'coderabbit done' clean "$approved" '[]' | mr)" "merge: no checks at all blocks"
assert_eq "not-ready: author not allowed" "$(bundle jed72 main 'coderabbit done' clean '[{"user":{"login":"jdunkerley"},"state":"APPROVED"}]' "$green" | mr)" "merge: someone else's PR is not ours to merge"
assert_eq ready "$(bundle 'dependabot[bot]' main '' clean '[{"user":{"login":"jdunkerley"},"state":"APPROVED"}]' "$green" | mr)" "merge: green Dependabot approved by the owner"
assert_eq "not-ready: needs owner review" "$(bundle 'dependabot[bot]' main 'needs owner review' clean '[{"user":{"login":"jdunkerley"},"state":"APPROVED"}]' "$green" | mr)" "merge: a fixed Dependabot PR waits for the owner"
