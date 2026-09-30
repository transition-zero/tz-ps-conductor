# shellcheck shell=bash
d=$(mktemp -d)
printf 'diff --git a/x b/x\nindex 111..222 100644\n@@ -1,3 +1,4 @@ def f\n ctx\n+new\n' >"$d/a"
printf 'diff --git a/x b/x\nindex 333..444 100644\n@@ -9,3 +9,4 @@ def f\n ctx\n+new\n' >"$d/b"
printf 'diff --git a/x b/x\nindex 333..444 100644\n@@ -9,3 +9,4 @@ def f\n ctx\n+newer\n' >"$d/c"
assert_eq same "$(bash "$skill/same-diff.sh" "$d/a" "$d/b")" "same-diff: moved hunks and new blob ids are the same change"
assert_eq changed "$(bash "$skill/same-diff.sh" "$d/a" "$d/c")" "same-diff: a changed added line is a change"
assert_eq same "$(bash "$skill/same-diff.sh" "$d/a" "$d/a")" "same-diff: a diff equals itself"
rm -rf "$d"
