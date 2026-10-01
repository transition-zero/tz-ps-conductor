# shellcheck shell=bash
now=$(date -u -d 2026-09-30T12:00:00Z +%s 2>/dev/null || date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-09-30T12:00:00Z +%s)
cr='coderabbitai[bot]'
walk=$'<!-- walkthrough_start -->\n## Walkthrough\nStuff'
limit=$'<!-- walkthrough_start -->\n> ## Review limit reached\n**Next included review available in 42 minutes.**'
j() { jq -n --arg cr "$cr" --arg w "$walk" --arg l "$limit" "$1"; }

assert_eq free "$(j '{reviews:[],comments:[]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: nothing recent is free"
assert_eq "wait 20" "$(j '{reviews:[{user:{login:$cr},body:"**Actionable comments posted: 1**",submitted_at:"2026-09-30T11:20:00Z"}],comments:[]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a review 40 minutes ago waits 20"
assert_eq free "$(j '{reviews:[{user:{login:$cr},body:"",submitted_at:"2026-09-30T11:50:00Z"}],comments:[]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a reply in a thread is not a review"
assert_eq free "$(j '{reviews:[],comments:[{user:{login:$cr},body:$w,created_at:"2026-09-30T09:00:00Z",updated_at:"2026-09-30T11:50:00Z"}]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: an edit to the walkthrough is not a review"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:($w + "\n> ## Review limit reached\navailable in 5 minutes"),updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a summary with a limit note still counts"
assert_eq none "$(j '{reviews:[{user:{login:$cr},body:"",submitted_at:"2026-09-30T11:00:00Z"}],comments:[]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a reply in a thread does not count"
assert_eq "wait 30" "$(j '{reviews:[],comments:[{user:{login:$cr},body:$l,updated_at:"2026-09-30T11:48:00Z"}]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a limit notice waits until its named time"
assert_eq free "$(j '{reviews:[{user:{login:"jed72"},submitted_at:"2026-09-30T11:59:00Z"}],comments:[]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a person's review uses no slot"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:$w,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a walkthrough alone counts"
assert_eq none "$(j '{reviews:[],comments:[{user:{login:$cr},body:$l,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: a limit notice does not count"
assert_eq reviewed "$(j '{reviews:[],comments:[{user:{login:$cr},body:"<details><summary>✅ Action performed</summary>Review finished.",updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: Review finished counts"
assert_eq none "$(j '{reviews:[],comments:[{user:{login:"notcoderabbitai[bot]x"},body:$w,updated_at:"2026-09-30T11:00:00Z"}]}' | bash "$skill/coderabbit.sh" reviewed)" "reviewed: the login must match whole"
assert_eq "wait 30" "$(j '{reviews:[],comments:[{user:{login:$cr},body:$w,created_at:"2026-09-30T11:30:00Z",updated_at:"2026-09-30T11:55:00Z"}]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a new walkthrough is a review"
assert_eq free "$(j '{reviews:[],comments:[{user:{login:$cr},body:($w + "\n**Next included review available in 46 minutes.**"),created_at:"2026-09-30T09:00:00Z",updated_at:"2026-09-30T11:50:00Z"}]}' | bash "$skill/coderabbit.sh" slot "$now")" "slot: a stale limit note left in a summary is ignored"

ask() { j "$1" | bash "$skill/coderabbit.sh" rerequest "$now" alice; }
notice() { printf '{user:{login:$cr},body:"Review rate limited. available in %s minutes",created_at:"%s",updated_at:"%s"}' "$1" "$2" "$2"; }
asked_by() { printf '{user:{login:"%s"},body:"@coderabbitai review",created_at:"%s",updated_at:"%s"}' "$1" "$2" "$2"; }
me() { asked_by alice "$1"; }
assert_eq ask "$(ask "{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z)]}")" "rerequest: an expired limit with no ask since"
assert_eq none "$(ask "{reviews:[],comments:[$(notice 90 2026-09-30T11:00:00Z)]}")" "rerequest: a limit still running"
assert_eq none "$(ask "{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z),$(me 2026-09-30T11:40:00Z)]}")" "rerequest: already asked since the notice"
assert_eq none "$(ask "{reviews:[],comments:[{user:{login:\$cr},body:\$w,created_at:\"2026-09-30T11:00:00Z\",updated_at:\"2026-09-30T11:00:00Z\"},$(notice 30 2026-09-30T10:00:00Z)]}")" "rerequest: never once it is reviewed"
assert_eq none "$(ask '{reviews:[],comments:[]}')" "rerequest: no limit notice, nothing to do"
assert_eq give-up "$(ask "{reviews:[],comments:[$(me 2026-09-30T08:00:00Z),$(me 2026-09-30T09:00:00Z),$(me 2026-09-30T10:00:00Z),$(notice 30 2026-09-30T10:01:00Z)]}")" "rerequest: gives up after three asks"
assert_eq ask "$(ask "{reviews:[],comments:[$(notice 30 2026-09-30T11:00:00Z),$(asked_by bob 2026-09-30T11:40:00Z)]}")" "rerequest: another login's ask does not count"
assert_eq ask "$(ask "{reviews:[],comments:[$(asked_by bob 2026-09-30T08:00:00Z),$(asked_by bob 2026-09-30T09:00:00Z),$(asked_by bob 2026-09-30T10:00:00Z),$(notice 30 2026-09-30T10:01:00Z)]}")" "rerequest: another login's asks do not count toward giving up"
