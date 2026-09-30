# shellcheck shell=bash
now=$(date -u -d 2026-09-30T12:00:00Z +%s 2>/dev/null || date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-09-30T12:00:00Z +%s)
marker=$'<!-- pr-steward:working -->\nrun started'
comments() { jq -n --arg m "$marker" "$1"; }

assert_eq free "$(comments '[]' | bash "$skill/lock.sh" state "$now")" "lock: no comments is free"
assert_eq held "$(comments '[{id:1,body:$m,created_at:"2026-09-30T11:10:00Z"}]' | bash "$skill/lock.sh" state "$now")" "lock: a 50-minute marker holds"
assert_eq free "$(comments '[{id:1,body:$m,created_at:"2026-09-30T11:05:00Z"}]' | bash "$skill/lock.sh" state "$now")" "lock: a 55-minute marker has expired"
assert_eq free "$(comments '[{id:1,body:"not a marker <!-- pr-steward:working -->",created_at:"2026-09-30T11:59:00Z"}]' | bash "$skill/lock.sh" state "$now")" "lock: the marker must be the first line"
assert_eq 7 "$(comments '[{id:7,body:$m,created_at:"2026-09-30T10:00:00Z"},{id:8,body:$m,created_at:"2026-09-30T11:50:00Z"}]' | bash "$skill/lock.sh" stale "$now")" "lock: stale lists only expired markers"
assert_eq held "$(comments '[{id:1,body:$m,created_at:"2026-09-30T12:00:30Z"}]' | bash "$skill/lock.sh" state "$now")" "lock: a marker posted after now holds"
assert_eq "" "$(comments '[{id:1,body:$m,created_at:"2026-09-30T12:00:30Z"}]' | bash "$skill/lock.sh" stale "$now")" "lock: a marker posted after now is not stale"
