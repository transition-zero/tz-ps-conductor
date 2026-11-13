# shellcheck shell=bash
raised() { printf '%s' "$1" | bash "$skill/raised.sh" && echo yes || echo no; }
marker='<!-- raised-by: /walkthrough -->'
assert_eq yes "$(raised "$(jq -n --arg m "$marker" '{labels: [{name: "walkthrough"}], body: ("Problem.\n\n" + $m + "\n---")}')")" "raised: the label and the marker line"
assert_eq no "$(raised "$(jq -n '{labels: [{name: "walkthrough"}], body: "Also hit in Quickstart 1."}')")" "raised: the label alone is an issue the skill only commented on"
assert_eq no "$(raised "$(jq -n --arg m "$marker" '{labels: [{name: "type:bug"}], body: ("x\n" + $m)}')")" "raised: the marker without the label"
assert_eq no "$(raised "$(jq -n --arg m "$marker" '{labels: [{name: "walkthrough"}], body: ("quoting " + $m + " inline")}')")" "raised: the marker quoted inside a line does not count"
