# shellcheck shell=bash
now=$(date -u -d 2026-09-30T12:00:00Z +%s 2>/dev/null || date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-09-30T12:00:00Z +%s)
cr='coderabbitai[bot]'
walk=$'<!-- walkthrough_start -->\n## Walkthrough\nStuff'
limit=$'<!-- walkthrough_start -->\n> ## Review limit reached\n**Next included review available in 42 minutes.**'
j() { jq -n --arg cr "$cr" --arg w "$walk" --arg l "$limit" "$1"; }

assert_eq free "$(j '{prs:[{reviews:[],comments:[],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: nothing recent is free"
assert_eq "wait 20" "$(j '{prs:[{reviews:[{user:{login:$cr},body:"**Actionable comments posted: 1**",submitted_at:"2026-09-30T11:20:00Z"}],comments:[],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a review 40 minutes ago waits 20"
assert_eq free "$(j '{prs:[{reviews:[{user:{login:$cr},body:"",submitted_at:"2026-09-30T11:50:00Z"}],comments:[],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a reply in a thread is not a review"
assert_eq free "$(j '{prs:[{reviews:[],comments:[{user:{login:$cr},body:$w,created_at:"2026-09-30T09:00:00Z",updated_at:"2026-09-30T11:50:00Z"}],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: an edit to the walkthrough is not a review"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:($w + "\n> ## Review limit reached\navailable in 5 minutes"),updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a summary with a limit note still counts"
assert_eq none "$(j '{reviews:[{user:{login:$cr},body:"",submitted_at:"2026-09-30T11:00:00Z"}],comments:[]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a reply in a thread does not count"
assert_eq "wait 30" "$(j '{prs:[{reviews:[],comments:[{user:{login:$cr},body:$l,updated_at:"2026-09-30T11:48:00Z"}],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a limit notice waits until its named time"
assert_eq free "$(j '{prs:[{reviews:[{user:{login:"jed72"},submitted_at:"2026-09-30T11:59:00Z"}],comments:[],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a person's review uses no slot"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:$w,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a walkthrough alone counts"
assert_eq none "$(j '{reviews:[],comments:[{user:{login:$cr},body:$l,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a limit notice does not count"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:"<details><summary>✅ Action performed</summary>Review finished.",updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: Review finished counts"
new_walk=$'<!-- walkthrough_start -->\n<details>\n<summary><strong>Walkthrough</strong></summary>\nStuff'
assert_eq reviewed "$(jq -n --arg cr "$cr" --arg w "$new_walk" '{reviews:[],comments:[{user:{login:$cr},body:$w,created_at:"2026-09-30T11:00:00Z",updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: the November 2026 walkthrough heading counts (#1596)"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:"<details><summary>✅ Action performed</summary>\n\nFull review finished.",updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: Full review finished counts (#1229, #1408)"
assert_eq none "$(j '{reviews:[],comments:[{user:{login:"notcoderabbitai[bot]x"},body:$w,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: the login must match whole"
assert_eq "wait 30" "$(j '{prs:[{reviews:[],comments:[{user:{login:$cr},body:$w,created_at:"2026-09-30T11:30:00Z",updated_at:"2026-09-30T11:55:00Z"}],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a new walkthrough is a review"
assert_eq free "$(j '{prs:[{reviews:[],comments:[{user:{login:$cr},body:($w + "\n**Next included review available in 46 minutes.**"),created_at:"2026-09-30T09:00:00Z",updated_at:"2026-09-30T11:50:00Z"}],author:"alice"}]}' | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: a stale limit note left in a summary is ignored"

mine='{author:"alice",reviews:[{user:{login:$cr},body:"**Actionable comments posted: 1**",submitted_at:"2026-09-30T11:20:00Z"}],comments:[]}'
theirs='{author:"bob",reviews:[{user:{login:$cr},body:"**Actionable comments posted: 1**",submitted_at:"2026-09-30T11:55:00Z"}],comments:[]}'
theirs_limit='{author:"bob",reviews:[],comments:[{user:{login:$cr},body:$l,updated_at:"2026-09-30T11:58:00Z"}]}'
input="{prs:[$theirs]}"
assert_eq free "$(j "$input" | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: another author's review uses none of the owner's allowance"
input="{prs:[$theirs_limit]}"
assert_eq free "$(j "$input" | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: another author's limit notice does not hold the owner back"
input="{prs:[$mine,$theirs]}"
assert_eq "wait 20" "$(j "$input" | bash "$skill/coderabbit.sh" slot "$now" alice)" "slot: only the owner's own review sets the wait"
input="{prs:[$theirs]}"
assert_eq "wait 55" "$(j "$input" | bash "$skill/coderabbit.sh" slot "$now" bob)" "slot: each owner has an allowance of their own"

j '{prs:[{reviews:[],comments:[]}]}' | bash "$skill/coderabbit.sh" slot "$now" alice >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq 1 "$([ "$rc" -ne 0 ] && echo 1 || echo 0)" "slot: an entry without an author is an error, not a free slot"

# Each input is built in a variable first: bash 3.2 (macOS's /bin/bash) brace-expands
# "{a,b}" inside a double-quoted argument nested in a double-quoted $(...).
ask() { j "$1" | bash "$skill/coderabbit.sh" rerequest "$now" alice; }
notice() { printf '{user:{login:$cr},body:"Review rate limited. available in %s minutes",created_at:"%s",updated_at:"%s"}' "$1" "$2" "$2"; }
asked_by() { printf '{user:{login:"%s"},body:"@coderabbitai review",created_at:"%s",updated_at:"%s"}' "$1" "$2" "$2"; }
me() { asked_by alice "$1"; }
input="{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z)]}"
assert_eq ask "$(ask "$input")" "rerequest: an expired limit with no ask since"
input="{reviews:[],comments:[$(notice 90 2026-09-30T11:00:00Z)]}"
assert_eq none "$(ask "$input")" "rerequest: a limit still running"
input="{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z),$(me 2026-09-30T11:40:00Z)]}"
assert_eq none "$(ask "$input")" "rerequest: already asked since the notice"
input="{reviews:[],comments:[{user:{login:\$cr},body:\$w,created_at:\"2026-09-30T11:00:00Z\",updated_at:\"2026-09-30T11:00:00Z\"},$(notice 30 2026-09-30T10:00:00Z)]}"
assert_eq none "$(ask "$input")" "rerequest: never once it is reviewed"
assert_eq none "$(ask '{reviews:[],comments:[]}')" "rerequest: no limit notice, nothing to do"
input="{reviews:[],comments:[$(me 2026-09-30T08:00:00Z),$(me 2026-09-30T09:00:00Z),$(me 2026-09-30T10:00:00Z),$(notice 30 2026-09-30T10:01:00Z)]}"
assert_eq give-up "$(ask "$input")" "rerequest: gives up after three asks"
input="{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z),$(asked_by bob 2026-09-30T11:40:00Z)]}"
assert_eq ask "$(ask "$input")" "rerequest: another login's ask does not count"
input="{reviews:[],comments:[$(asked_by bob 2026-09-30T08:00:00Z),$(asked_by bob 2026-09-30T09:00:00Z),$(asked_by bob 2026-09-30T10:00:00Z),$(notice 30 2026-09-30T10:01:00Z)]}"
assert_eq ask "$(ask "$input")" "rerequest: another login's asks do not count toward giving up"
