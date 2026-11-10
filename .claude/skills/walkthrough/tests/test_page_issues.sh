# shellcheck shell=bash
d=$(mktemp -d)
cat >"$d/page.md" <<'PAGE'
## Steps

See [#5](https://github.com/o/r/issues/5) in a step.

## Missing features

- [#12](https://github.com/o/r/issues/12) No congestion rent statistic (open)

## Hard to do

- [#30](https://github.com/o/r/issues/30) Output columns are off screen (closed)
- [#31](https://github.com/o/r/issues/31) The run dialog speaks of linopy (open)

## Bugs

- [#40](https://github.com/o/r/issues/40) A crash (open)
PAGE
t=$'\t'
assert_eq "Missing feature${t}12
Hard to do${t}30
Hard to do${t}31
Bug${t}40" "$(bash "$skill/page-issues.sh" "$d/page.md")" "page-issues: each finding section's issues with their kind, and no step's link"
rm -rf "$d"
