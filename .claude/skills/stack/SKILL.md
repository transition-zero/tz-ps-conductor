---
name: stack
description: Move each rung of a PR stack onto its parent after a lower rung changed (backup, rebase --onto or merge, lease push, diff check), collapse several PRs into one with a combined title and description, and run the checks at the top. /stack cascade <lowest changed PR>, /stack collapse <target PR> <PR>..., /stack check <top PR>.
argument-hint: "cascade <pr> | collapse <target> <pr>... | check <pr>"
---

# Stack

A stack is a chain of PRs in which each rung's base is the branch of the rung below. This
skill is the recipe for moving one, and runs it the same way every time, for anyone:
people, `/epic build`, and the PR steward.

`R` is `repos/transition-zero/tz-ps-composer`.

## Cascade

`/stack cascade <n>`: `<n>` is the lowest PR that changed. The rungs above it are moved
onto their parents, lowest first.

- **One writer per stack.** Before moving a rung, read its timeline for a push or merge
  by someone else since you last read it. If there is one, stop: a second cascade leaves
  the rung above on a duplicate of the rewritten line.
- **Scratch files** (`pulls.json` and the diffs) go in one temporary directory, never in a
  worktree. Each Bash call is a fresh shell, so a variable does not survive between calls.
  Run `mktemp -d` once, note the path it prints, and write that literal path wherever this
  section shows `$tmp`. Delete it with `rm -rf <that path>` when the cascade ends.
- **Branch names are data, not shell syntax.** They come from PR data, and a branch name
  may contain `$`. Wherever this section shows `<branch>` or `<parent branch>`, put the
  name inside single quotes, for example `git switch -C 'feat/a$b' <old head sha>`. A name
  that itself contains a single quote is not handled: stop and report it.

1. Fetch the open pulls, then list the rungs above `<n>`:

   ```bash
   bash .claude/skills/nightly/gh-list.sh "$R/pulls?state=open&per_page=100" > "$tmp/pulls.json"
   jq -s '{pulls: add, start: <n>}' "$tmp/pulls.json" | bash .claude/skills/stack/order.sh
   ```

   Each line is `<number>	<branch>	<parent branch>	<head sha>`. Nothing printed
   means there is nothing above `<n>`. Exit status 3 means `<n>` is not open, and
   usually that it has merged: see "After a parent merges" below.
2. **Record the old heads before touching anything.**
   - **`<n>`'s old head** comes from the caller, the one who changed it. It never comes
     from a guess or the reflog, because a rewrite made elsewhere is not in the local
     reflog. If the caller does not know it, it is in the PR's timeline (the
     `head_ref_force_pushed` event's before-commit) or the `backup/<branch>-*` ref that the
     rewrite left. If none of these gives it, stop and ask.
   - **Each rung above:** its current head is its old head.
3. For each rung, in order, work in its worktree. Find it with `git worktree list`, or
   create one under `.claude/worktrees/`, never in the main checkout. Then:
   1. `git fetch origin`.
   2. `git switch -C <branch> <old head sha>`, so the local branch is exactly the old head.
   3. Read the PR: `gh api "$R/pulls/<number>"`.
   4. **If the rung is already on its parent's new head**
      (`git merge-base --is-ancestor <parent's new head> <old head sha>` exits 0), it was
      moved by an earlier run or by GitHub. Skip it. For the next rung, its current head
      is the **new** parent tip, and its head from **before** that move is the **old**
      parent tip. Take that earlier head from the skipped rung's `backup/<branch>-*` ref,
      or from its PR's `head_ref_force_pushed` event's before-commit. Never use the
      current head for both: the rebase would then replay nothing, and the next rung
      would keep the parent's pre-fix lines while the diff check still says `same`. If
      the earlier head cannot be found, stop and ask.

   Then move the rung, according to whether it is a draft:

   - **A draft** is rebased:
     1. `git branch backup/<branch>-<YYYYMMDDHHMM> <old head sha>`
     2. `git rebase --onto <parent's new head> <parent's old head> <branch>`, with no
        `-X` option. Check the exit status. On a conflict, resolve each hunk by hand
        (below), `git add` the file, and `git rebase --continue`. If a hunk cannot keep
        both sides, run `git rebase --abort`, stop the cascade, push nothing, and report
        the rung and its files.
     3. Run the diff check below.
     4. `git push --force-with-lease=<branch>:<old head sha> origin <branch>`
   - **A rung ready for review** is never rebased. A rebase rewrites the commits a
     reviewer read, and detaches their resolved threads.
     1. CodeRabbit must be paused on every rung that is ready for review, before the
        push, because it reviews every push. If there is no "Reviews paused" reply on it yet, post
        `@coderabbitai pause` and wait up to 3 minutes for the reply. If none comes,
        push nothing and report it.
     2. `git merge --no-edit origin/<parent branch>`, with no `-X` option. On a conflict,
        resolve each hunk by hand (below) and commit. If a hunk cannot keep both sides,
        run `git merge --abort`, stop the cascade, push nothing, and report the rung and
        its files. Steps 3 and 4 are only for a merge that completed.
     3. Run the diff check below.
     4. `git push origin <branch>`, with no force.
   - **Resolving a conflict.** Keep both sides. The parent's side often carries a fix
     the child never saw, such as a review finding answered on the parent, and taking
     either side whole drops one of them: an import the parent added, a test, a guard.
     `-X theirs` on a rebase and `-X ours` on a merge do exactly that, silently, so
     neither is used. Combine the hunk so the parent's change and the rung's own change
     both stand, then typecheck and run the tests of each file you resolved before the
     diff check.
   - **The diff check.** Show that the rung's own change is intact:
     1. `git diff --binary <parent's old head> <old head sha> > "$tmp/old.diff"`
     2. `git diff --binary <parent's new head> HEAD > "$tmp/new.diff"`

     `--binary` puts each binary change's patch in the diff. Without it, two different
     binary changes both read "Binary files … differ", and `same-diff.sh` refuses them.
     3. `bash .claude/skills/stack/same-diff.sh "$tmp/old.diff" "$tmp/new.diff"`

     On exit status 2 (a diff came out empty), stop and push nothing. On `changed`,
     compare the lines each diff adds and removes, by file, ignoring their context:

     ```bash
     bash .claude/skills/stack/changed-lines.sh "$tmp/old.diff" > "$tmp/old.lines"
     bash .claude/skills/stack/changed-lines.sh "$tmp/new.diff" > "$tmp/new.lines"
     diff "$tmp/old.lines" "$tmp/new.lines"
     ```

     `changed-lines.sh` takes only the lines inside each file's hunks, so a source line
     shaped like a file header is still compared, and it prefixes each with its file, so
     two files that swapped changes do not compare equal.

     - No output: only the lines around a hunk moved, such as a parent's new lines
       now sitting next to the rung's. Say so in the report, and push.
     - Output: each line must be one of your conflict resolutions keeping the parent's
       change. Name each in the report, then push. A line of the rung's own change that
       went missing, or a parent's line the new diff now deletes, means a side was
       dropped: stop and push nothing.
4. Report each rung: its old and new head, and whether it was rebased, merged or skipped.

### After a parent merges

The repo merges by squash and deletes the merged branch, so a merge leaves its child
retargeted to `main`. The child still carries the parent's pre-squash commits.

- The first rung is the retargeted child: the open PR whose base is now `main` and whose
  commits contain the merged PR's last head. Run
  `git merge-base --is-ancestor <merged head> <child head>`; it exits 0 for that child.
- The merged PR's last head is `gh api "$R/pulls/<merged>" --jq .head.sha`. It is the
  child's `<parent's old head>`. `origin/main` is its `<parent's new head>`. Always name
  it: `git rebase origin/main <child>` replays the parent's pre-squash commits, and
  `git rebase --onto origin/main` with no old head takes the child's configured upstream
  as the range and can drop every commit of the child's.
- Move that child as a rung above, by its draft state. Then cascade from it:
  `/stack cascade <child>`.
- If GitHub has already restacked the child onto `main`, step 3's ancestor check skips it.

## Collapse

`/stack collapse <target> <pr>...` merges each listed PR into `<target>`. That leaves one PR,
with one title and one description, that holds them all.

**When to use it:** to land several small PRs as one, after they have been reviewed one by
one. `<target>` is the PR that survives. Usually it is the lowest rung of a stack, or the one
onto `main`. The others are squashed into it. Collapse never merges anything into `main`:
landing `<target>` is a normal merge, done later by the owner or the PR steward.

Work with the same scratch directory and branch-name quoting as the Cascade section.

1. **Plan.** Read each PR: `gh api "$R/pulls/<n>"` gives `base.ref`, `head.ref`,
   `head.sha` and `draft`. Sort the listed PRs into these groups:
   - **Stacked on the target:** following each PR's base down leads to `<target>`'s
     branch. Collapse them from the top down, so each is squashed into the rung directly
     below it.
   - **Siblings:** a PR whose base is `main`, as `<target>`'s is. A listed PR whose base
     is any other branch that does not lead to `<target>` belongs to another stack: stop,
     and report it rather than fold a stranger's base in.
   - **Children left behind:** every open PR that is not listed but whose base is the
     branch of a listed PR. Only these direct children are re-homed, in step 5. A PR
     stacked on one of them stays on it, and follows it through the cascade that step 5
     runs. Find them from the open pulls, where `base.ref` is a listed PR's `head.ref`.

   Write the plan down, with each PR's number, branch, base and head sha, before
   touching anything.
2. **Pause CodeRabbit** on every ready PR that the collapse pushes to: the target, each
   stacked PR that a squash lands on before its own (step 3), each sibling, which gets a
   merge, and each child re-homed in step 5. Do it as the Cascade section does, before the
   first push. A squash into a branch is a push to that branch.
3. **Squash each stacked PR into the PR below it, from the top down.**
   - If the PR is a draft, mark it ready (`gh pr ready <n>`). A draft cannot be merged.
   - Merge it through the asynchronous API, pinned to its head:

     ```bash
     gh api -X PUT "$R/pulls/<n>/merge-async" -f merge_method=squash -f merge_action=direct_merge -f sha=<head sha>
     gh api "$R/pulls/<n>/merge-async/<uuid>"
     ```

     GitHub refuses `gh pr merge` and `PUT …/merge` for a PR in a stack. Poll the second
     call every few seconds until `status` is no longer `pending`, for at most 5 minutes;
     a request still pending then stops the collapse, as does anything but `merged`.
     The pinned `sha` makes a push that landed in between cancel the merge.
   - **Check what the request merged.** GitHub's REST docs say a merge-async request on a
     stacked PR "includes all open downstack pull requests". On this repo, a request
     pinned with `direct_merge` and `sha` has merged only the named PR, into its own base:
     in a collapse of seven rungs and one of three, every lower PR stayed open until it
     was merged on its own.
     If the documented behaviour applied, a request on a rung above `<target>` would also
     land `<target>` on `main`. So after each request, read every PR in the plan
     (`gh api "$R/pulls/<n>" --jq '{state, merged, base: .base.ref}'`). Since the last
     request, only the named PR may have merged, and `<target>` must still be open.
     Anything else stops the collapse: report each PR that merged and where.
   - The squash commit now sits on the branch below, so that branch's head moves. Read it
     again before the next PR.
4. **Fold each sibling into the target.** A sibling's branch does not hold the target's
   commits, so bring them in first:
   1. In the sibling's worktree, run `git fetch origin`, because each squash moved the
      target. Then run `git merge --no-edit origin/'<target branch>'`. Use a merge and not
      a rebase: a sibling is usually under review. Do not use `-X`.
   2. Resolve each conflict as the Cascade section says: keep both sides. **The
      exception:** where a PR's own description already says which side wins (for
      example, "pointers in files #N also edits: take #N's side at merge"), follow it,
      and name it in the report.
   3. Run `make lint`, and the suites for the files you resolved. Commit, then push with
      no force.
   4. Retarget the sibling onto the target: `gh pr edit <n> --base '<target branch>'`.
   5. Squash it into the target as step 3 does.
5. **Re-home the children left behind.** A child of a collapsed PR still has the old
   branch as its base. In its worktree, run `git fetch origin` first, so that
   `origin/'<target branch>'` is the target after every squash. Then move it onto the
   target's branch:
   - A draft: `git rebase --onto origin/'<target branch>' <its old parent head> '<branch>'`.
   - A PR ready for review: `git merge origin/'<target branch>'`.

   In both cases, back up the branch first, run the diff check, and push with a lease,
   all as the Cascade section does. Then retarget the child with
   `gh pr edit <n> --base '<target branch>'`. Then run `/stack cascade <child>` for each
   re-homed child, with its pre-move head as `<n>`'s old head, so the PRs stacked on it
   move with it.
6. **Write the combined title and description.**
   1. Save the title and body of `<target>` and of each collapsed PR to `$tmp`:
      `gh pr view <n> --json title,body`. The target's own description is a part like the
      others, so its decisions, checks and closing lines carry into the new body.
   2. Write one body that holds:
      - **Description:** what the PR now holds. Name each collapsed PR as "#<n> was squashed
        into #<m>". Each merged PR keeps its own description.
      - **Why.**
      - **What**, part by part.
      - **Every table** the parts carried: tests and the breaks that proved them, false
        claims, and where each deleted rule now lives. A table too large for the 65 KB
        body limit stays on its merged PR, and the body links to it.
      - **The decisions:** the ones already settled, with who settled them and when; then
        every **Needs decision** item from every part, renumbered.
      - **Notes for other PRs.**
      - **Checks.**
      - **Every `Closes #<issue>` line** from the parts, so that landing the target closes
        them all.
      - The Claude Code footer.
   3. Leave out CodeRabbit's generated summary blocks: it writes a new one for the
      combined PR.
   4. Write the title as `ISSUE <first>–<last>: <summary>` when the parts close issues,
      `ISSUE <n>: <summary>` for parts of one issue, or `NO-TICKET: <summary>` when no
      part has an issue. The summary covers the whole.
   5. Set both. The title is data and may hold a quote, so it never goes on the command
      line: write it, on one line, to `$tmp/title.txt` with the Write tool, then
      `jq -n --rawfile t "$tmp/title.txt" --rawfile b "$tmp/combined.md" '{title: ($t | rtrimstr("\n")), body: $b}' > "$tmp/edit.json"`
      and `gh api -X PATCH "$R/pulls/<target>" --input "$tmp/edit.json"`.
7. **Check.** Run `gh pr view <target> --json mergeable,baseRefName,closingIssuesReferences`.
   The target must be mergeable. GitHub links closing issues only for a PR onto the
   default branch, so when `baseRefName` is `main`, `closingIssuesReferences` must list
   every issue; GitHub can take a few seconds to link them, so read it again before
   concluding that one is missing. When the target is onto another branch, check the
   body's `Closes` lines instead. Then report:
   - each PR that was squashed, and the commit it became;
   - each conflict, and how it was resolved;
   - each child, with its old and new head and its new base;
   - the target's new title.

## Check

`/stack check <n>`: `<n>` is the top rung. In its worktree, and in a fresh one after
`make install`, run each check with its output sent to a file and only the tail read:

- `make check`, the root target: lint, the backend, frontend and desktop test suites,
  and the frontend and desktop typecheck and build, as CI runs them.
- `make -C frontend-sdk drift`, which must succeed: the committed SDK matches the
  contract.

Before a failing test counts as a failure, rerun it on its own. Report both results.

## Rules

- One plain command per Bash call: no `&&` chains, and no pipes after `git`.
- Never force-push without a lease pinned to the exact old sha, and never push to `main`.
- Never rebase a rung that is ready for review.
- Collapse squashes only into a feature branch, never into `main`, and only through the
  asynchronous merge API pinned to the PR's head sha.
- A refused command is reported, not worked around.
- Every GitHub comment ends with a blank line, `---`, and
  `_Generated by [Claude Code](https://claude.ai/code)_`.
