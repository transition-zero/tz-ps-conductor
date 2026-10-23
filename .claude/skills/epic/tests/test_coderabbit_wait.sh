# shellcheck shell=bash
head=abc1234def5678abc1234def5678abc1234def56
since=2026-10-23T01:00:00Z
c() { printf '{"user":{"login":"%s"},"updated_at":"%s","body":%s}' "$1" "$2" "$(jq -Rn --arg b "$3" '$b')"; }
cr() { c 'coderabbitai[bot]' "$1" "$2"; }
covers() { printf '<!-- walkthrough_start -->\n## Walkthrough\n<!-- {"coveredCommitId":"%s"} -->' "$1"; }
limit=$'> ## Review limit reached\n**Next included review available in 42 minutes.**'
wait_state() { echo "[$1]" | bash "$skill/coderabbit-wait.sh" state "$head" "$since"; }

assert_eq "reviewed abc1234def5678abc1234def5678abc1234def56" "$(wait_state "$(cr 2026-10-23T01:05:00Z "$(covers "$head")")")" "wait: a walkthrough covering the head is reviewed"
assert_eq "reviewed abc1234" "$(wait_state "$(cr 2026-10-23T01:05:00Z "$(covers abc1234)")")" "wait: a short covered id that prefixes the head"
assert_eq waiting "$(wait_state "$(cr 2026-10-23T01:05:00Z "$(covers 0000000aaaa)")")" "wait: coverage of an older commit"
assert_eq waiting "$(wait_state "$(cr 2026-10-23T00:55:00Z "$(covers "$head")")")" "wait: coverage from before the request"
assert_eq waiting "$(wait_state "$(cr 2026-10-23T01:05:00Z "$(covers "$head") Review in progress by CodeRabbit")")" "wait: a review in progress is no answer"
assert_eq waiting "$(wait_state "$(c 'notcoderabbitai[bot]x' 2026-10-23T01:05:00Z "$(covers "$head")")")" "wait: the login must match whole"
assert_eq "reviewed abc1234" "$(wait_state "$(cr 2026-10-23T01:05:00Z "$(covers 0000000aaaa)"),$(cr 2026-10-23T01:10:00Z "$(covers abc1234)")")" "wait: the latest coverage counts"
assert_eq "limited 42" "$(wait_state "$(cr 2026-10-23T01:02:00Z "$limit")")" "wait: a limit reply names its minutes"
assert_eq "limited 15" "$(wait_state "$(cr 2026-10-23T01:02:00Z "Rate limit exceeded")")" "wait: a limit reply without a time waits 15"
assert_eq waiting "$(wait_state "$(cr 2026-10-23T00:58:00Z "$limit")")" "wait: a limit reply from before the request"
assert_eq "reviewed abc1234" "$(wait_state "$(cr 2026-10-23T01:02:00Z "$limit"),$(cr 2026-10-23T01:05:00Z "$(covers abc1234)")")" "wait: coverage of the head beats a limit reply"
assert_eq waiting "$(wait_state '')" "wait: no comments"
