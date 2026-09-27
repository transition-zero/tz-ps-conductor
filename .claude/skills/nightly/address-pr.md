# Addressing one PR's bot findings

Adapted from the team's `/pr-address` skill for an unattended run: nothing here asks a
question, and nothing here answers a person.

## 1. Collect the findings

```bash
gh pr view <pr> --json number,headRefName,baseRefName,headRefOid
gh api "repos/transition-zero/tz-ps-composer/pulls/<pr>/comments" --paginate
gh api "repos/transition-zero/tz-ps-composer/pulls/<pr>/reviews" --paginate
gh pr checks <pr>
```

- **Bots** are exactly these logins: `coderabbitai[bot]`, `Copilot`,
  `copilot-pull-request-reviewer[bot]` and `claude[bot]`. Match the whole login, never a
  substring: a person's login can contain a bot's name. Everyone else except `jdunkerley`
  is a person, handled by the nightly skill's drafts.
- A thread is open when no reply by `jdunkerley` follows the bot's last message in it.
- **Read the review bodies too.** Copilot lists findings under
  `### Suppressed comments (N)`; CodeRabbit puts findings about unchanged lines in a
  `> [!CAUTION]` block headed `⚠️ Outside diff range comments (N)`. These never reach
  the inline-comments endpoint and are often the most serious ones.
- A failed check is a finding: read its log (`gh run view <run> --log-failed`) and find
  the root cause, a platform-specific or flaky test included, before changing anything.

## 2. Verify each finding before acting

Read the code it points at and run whatever settles the claim. Bots are confidently wrong
often enough that "the bot said so" is not a reason to change code, and right often enough
that "it looks fine" is not a reason to decline. Classify each as:

- **fix** — valid; change the code.
- **decline** — does not hold; the reply says why, briefly and technically.
- **defer** — valid but outside this PR, or it touches a path the skill's hard limits
  exclude; list it under "For your local session".

## 3. Fix

In a worktree on the PR's branch:

1. For a behaviour bug, write the failing test first and watch it fail for the finding's
   reason.
2. Make the smallest change that fixes it.
3. Prove the test with `prove-the-test.md`: a test that stays green without the fix does
   not pin it.
4. Run the full check of each subproject the change touches (`make -C backend check`,
   `make -C frontend check`), not only the scoped tests.

**Then check the round as a whole.** Most follow-up review rounds exist only to fix the
previous fix. Re-read the whole PR diff against its base (`git diff <base>...HEAD`) and
confirm every invariant that an earlier round's thread established still holds: list those
threads and tick each off. When the round changed more than a line or two, give the full
diff and that list to a fresh sub-agent and ask only for regressions the fixes introduced
(ordering, delete and data-loss paths, list-style config files). Act on what it finds.

## 4. Commit and push

Commit with the nightly trailers (the skill's "Run identity"), then check the commit
landed before using its SHA: a pre-commit hook that reformats aborts the commit and leaves
the change unstaged.

```bash
git status --short     # must be empty
git log --oneline -1   # must be your commit
git push
```

## 5. Reply

On each inline thread acted on, reply on its root comment:

```bash
gh api -X POST "repos/transition-zero/tz-ps-composer/pulls/<pr>/comments/<root id>/replies" \
  -f body="Fixed in <sha>. <one line on the change>"
```

A decline gets a short technical reason on the same endpoint. Findings from review bodies
have no thread: answer them in one PR comment (`gh pr comment`) naming each and what was
done. Resolve a bot's thread once it is fixed; never resolve a person's.
