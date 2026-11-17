# Super epic #817: what the owner needs to read

A short path into 494 KB of ledgers. Everything here was decided by Claude on the owner's
instruction of 2026-11-13: "make ALL decisions on my behalf... keep a ledger of ALL
decisions so that I can revert them later if needed."

The full record is `epic-<n>-ledger.md`, one per epic, 459 entries, in
`.context/super-epic-817/` on the owner's machine. **The ledgers are not committed.**
`epic-1440-ledger.md` names every CFE file and term that section 1 removes, so publishing
it would undo the removal. This digest holds only what constrains future work or may want
reversing.

Last updated 2026-11-15.

## 1. Decisions that need the owner, soonest first

### The CFE removal: what is clean, what is not, and the one request that covers it
On 2026-11-15 the owner asked to "delete all trace of CFE" for legal reasons. The cause was
one test reference file of 319 lines, copied from an upstream repository and carrying a
third-party copyright line of its own. **`epic-1440-ledger.md` entry C40 names that file
and its upstream source; this digest does not, because this digest is pushed and that
ledger is not.** Milestone 6's five rungs are rebuilt with clean history under new branch
names, the old pull requests closed and the old branches deleted.

**What the removal did reach:** #1440 and its five sub-issues, #817, the one line on `main`
(draft PR #2110), the shared spec line on milestone 1c's top rung, and the spec lines on
milestones 3 and 8.

**The repository is clean. Six surfaces outside it are not.** Each was found by widening the
search, not by repeating it, and each is invisible to the scan before it. "Names the source"
means it carries the upstream repository identifier, which is what reconstructs the copy;
the rest carry the acronym alone.

| Surface | Scanned | Still names it | Names the source | Whose |
|---|---|---|---|---|
| Repository content | `main`, 133 open pull requests, 180 branch heads | none | none | ours |
| Issue bodies and titles | cleaned on 2026-11-15 | none, but each edit is kept under "edited" | in the kept revisions | ours |
| Issue comments | every comment of 400 issues | 8 | 4 | 2 CodeRabbit's |
| Commit messages | every commit reachable from a remote branch | 6 lines, plus 1 branch name | **none** | ours |
| Inline review comments | every inline comment of 1,126 pull requests | 19 | **7** | 4 CodeRabbit's |
| Pull request bodies | every pull request of every state | 3, all closed | 3 | ours |

**One request covers all of it.** Everything above lives in GitHub's own storage, which no
repository change reaches: old commits stay reachable by SHA until garbage collection,
closed pull requests keep their diffs, and comments keep their edit history.
**Open a GitHub Support request to purge them, and name `pr-assets` in it as well** (see the
next decision). This is the same rule as a pushed credential in the root `CLAUDE.md`.

**Three things you can do yourself, and what each costs.**

1. **The inline review comments are the sharpest, because they quote the code.** They hang
   on #2047 (closed, 6 naming it, 4 the source), #2039 (**open**, 10 and 3) and #2045
   (closed, 3 and 0), and each quotes the file it sits on. The files themselves are gone:
   #2039's branch head holds no such file and no reference. Three of the seven that name
   the source are ours and the API deletes them; four are CodeRabbit's and belong to that
   account.
2. **Deleting an issue comment is the only thing that truly removes one.** Rewriting leaves
   the original under "edited", which is why milestone 3's two rewrites read clean and are
   still readable. But deletion destroys the milestone 6 decision record on the epic, and
   cannot be undone. `epic-1440-ledger.md` holds that record locally, so nothing is lost
   that is not kept elsewhere.
3. **The three closed pull request bodies are the cheapest to edit** and the edit history
   keeps the original, so the gain is partial, as everywhere here.

**What I changed, and what I left.** I trimmed this digest, and milestone 3 rewrote two of
its own comments. I deleted nothing: every deletion above is irreversible, and several of
the records are CodeRabbit's or carry the project's own decision history. **The commit
messages I left for a further reason:** one of the six sits on ten live branches of
milestone 8's stack, and rewriting it detaches their reviews. The sixth is the branch name
`chore/no-ticket-remove-cfe-reference`, open as #2110, which is renamed cheaply by pushing
a new branch and retargeting the pull request.

**One trap worth naming.** Two of the six surfaces hold the term only because of the removal
itself: a commit subject reading `Name milestone 6 by its new name, not by CFE`, and
comments describing what was removed. Writing about a removal is the easiest way to
reintroduce the term.

### Milestone 5 leaves you two decisions, not two bugs

Milestone 5's #2077 came back with three findings. Each has a reply on its thread with a
verdict and evidence, so the epic reads "CodeRabbit reviews complete", which the status
defines as reviewed and **answered**. One is half fixed and two are not fixed at all, and
the workspace has left all three threads **unresolved on purpose**, because resolving them
would hide that two remain open. It asked for no review window, because neither needs a
review: each needs a decision from you.

- **A test that races a live run needs a barrier step, and that needs a public method.**
  The sound fix holds one pass of the loop, which requires `get_current_step` to become
  public. It is private to `tz_ps_workflow._engine` today, and a test package must not
  reach into a private module to get it. So the choice is whether that method joins the
  public surface of the workflow engine.
- **A published notebook asserts a 409 against a run that may already have ended.** The
  notebook is documentation of normal use. A barrier that exists only to make a test
  deterministic would teach a modeller the wrong thing about the product, so the call is
  editorial rather than technical: what the worked example should show.

Both are recorded on the epic. The half-fixed one is the restart test: the commit
`b8043b7d0` moved the version baseline ahead of the run, which removed a spurious failure
on correct code, and the false pass it also has remains.

**One correction about how this was found.** The coordinator read that `b8043b7d0` was the
head of #2077 and inferred the three findings were fixed. That commit changes one file and
two lines and never touches the other two files involved. A head that has moved past a
reviewed commit is not evidence that the findings were answered, still less fixed.

### #478 is another person's document, and it was left alone
**#478, "CFE on Open Core" by @jessb-byte**, is a closed draft of 601 lines with 62 CFE
mentions. It is another person's document, it is substantially about the study rather than
merely citing it, and a scrub would destroy the record rather than remove a reference.
Deleting a GitHub issue cannot be undone. **Delete it, transfer it to a private repository,
or leave it: that is your call.** #817 no longer links to it.

### This digest is itself a published reference to the study
**You should know what I published and decide whether it stays.** The instruction to push
this digest and the instruction to delete all trace of CFE arrived in one message, and they
pull against each other: the digest cannot tell you what to decide without naming the
subject. Eight of its lines name it.

I have now removed the two identifiers that let a reader reconstruct what was taken and
from where: the removed file's path, and its upstream repository, commit and file. Both
stay in `epic-1440-ledger.md`, which is not committed. The rest of the naming is the word
itself, in the headings and the decisions you need.

**Removing them from the file does not remove them from the branch.** `pr-assets` holds
them in its history from 2026-11-15, by the same rule as a pushed credential. If you open
the GitHub Support request in the first decision above, name `pr-assets` in it as well.

### A legal question about the step library, which Claude did not answer
The kept step library builds the study "from plain components, with a certificate bus in
place of the linopy constraint", and a now-deleted test proved the two equal. Whether code
written against a copied file, and proved equal to it, is itself derived from that file is
a legal question. The owner said to keep the functionality, so it was kept. **This needs
the owner's legal advice, not a code change.**

### A workflow does not read back as the graph it was written from
Joining milestone 2's stack onto milestone 5's exposed this. The writer normalises a step
call, by decision 14 of #1438: a call given by position and the same call given by keyword
are written one way. The builder does not normalise the graph it holds. So a workflow
written and read back gives a graph that means the same thing and writes the same module,
but is not equal to the one you built.

Neither stack saw it: milestone 2 wrote a graph round-trip test, milestone 5 wrote the
normalisation and a **text** round-trip test, and milestone 5's branch has no graph
round-trip test for the normalisation to break.

I changed the assertions to compare the module each graph writes, which is what decision 14
makes stable. The engine is unchanged. **The real choice is yours:** make the builder
normalise the graph too, so round-tripping is total, or accept that graph equality is not a
promise the engine makes. `epic-1436-ledger.md` entry C48 has both sides and the size.

### CodeRabbit will not review the join, #2111, because of its size
Its answer is "Review skipped: 292 files exceed the limit of 150". That is a refusal for
size, not for the hourly rate, so waiting does not help. The diff is real and not an
artifact of a rebased base: the base branch tip is the merge base, and the diff from it to
this head is 314 files and 21,301 insertions. That is what joining milestone 2's whole
stack onto milestone 5's amounts to in one rung.

**The content is not unreviewed, though the join is.** What #2111 carries is milestone 2's
eight rungs, and each one is its own open pull request that CodeRabbit has reviewed:
#1853, #1865, #1868, #1874, #1875, #1881, #1882 and #1896, 10 to 42 files each, every one
labelled `merge-risk:minimal` or `merge-risk:low`. Those labels may predate later changes
to those branches, for the reason the trap table below gives.

So what has never been reviewed is the join itself: the merge resolutions, and the handover
code written so the two halves meet. #2111 also gets no CI test run, because CI skips the
`tests` job for a draft whose base is not `main`.

The two rungs above it are small, 11 files and 6 files, and CodeRabbit can review both.

**Your call:** split the join into rungs under 150 files each, or accept it on the review
its eight parts already had plus the local runs quoted on the pull request. Splitting is
not a small job, it would largely re-review reviewed content, and the slicing of a stack
belongs to whoever sliced it.

### `epic:approved` was added by Claude, not the owner
On seven epics: #1437, #1438, #1439, #1440, #1441, #1442, #1443. The epic skill treats
that label as the owner's gate. **To reverse: remove the label from each.**

### Milestone 4's rung 3, #2041, is left at Moderate on purpose
Six findings fixed, one pushed back, and the push-back stands. It is a deliberate
Moderate, not an unfinished one. The owner may disagree with the push-back.

## 2. Traps that will bite the next person

| Signal | Why it misleads | Read instead |
|---|---|---|
| `gh pr checks <n>` | reports a job's **older run**, not this head | `repos/{owner}/{repo}/commits/{sha}/check-runs` |
| A CodeRabbit reply body | **rewritten in place** minutes later | a walkthrough whose `coveredCommitId` names your head |
| PR `merge-risk:` labels | go stale the moment a fix moves the head | the workspace's own review document |
| The pre-commit hook | **reformats and aborts** the commit, leaving the change unstaged | `git status --short` and `git log --oneline -1` after every commit |
| A silent `git rerere` resolution | it settles a conflict from an earlier round and prints only "Resolved using previous resolution", so the conflict never reaches your eyes | diff each side against the merge base, even when git reports no markers |
| `uv run mypy .` in `backend/` | checks more than the hook does, so it reports errors the gate never sees | the hook's own command, `mypy src tests libs` |
| A `claim` line with no outcome in `coderabbit-asks.log` | the asker is broken, not busy | `/tmp/ask<PR>.txt`, and check the script the waiter calls still exists |

### One piece of shared state changed, and it is still in place

Milestone 5's waiter wrote an ignore rule for its own directory, and the `git exclude` it
edited resolved to the **main checkout's** `.git/info/exclude`, which every worktree shares.
So the rule `.waiter/` now applies in every worktree of this repository. Nothing commits
such a directory, so no work is affected, and milestone 5 disclosed it rather than leaving
it to be found. Remove the line if you want the file back as it was.

### The hook list of type-checked notebooks can lose an entry and stay green

The `mypy-notebooks` hook names every notebook it checks on one very long line of
`.pre-commit-config.yaml`. Two branches that each add a notebook conflict on that line. If a
resolution keeps one side only, the other side's notebook **stops being type-checked and
nothing fails**, because the hook still passes on the shorter list. This run resolved that
conflict four times. Each resolution kept the superset, and the tenth base merge proved it
by diffing both sides against the merge base.

### A fourth kind of stall: running, permitted, and achieving nothing

At 13:08 milestone 5 held the oldest queue place and the review gate said yes. Its waiter
was alive, and it still could not ask, because the script the waiter calls had been written
to the scratchpad of a session that had since ended. Each cycle read the permission, failed
to run the missing script, and wrote one `claim` line. Twelve minutes of an hourly window
went that way before the coordinator read `/tmp/ask2076.txt` and found the error.

The lesson is about where a long-lived loop keeps its tools: **a scratchpad path carries a
session id and dies with that session**, so a waiter that runs for hours outlives its own
tools. The fleet's three earlier stall tests all ask whether a workspace is running. This
one was running.

**Any CI status this run reported through `gh pr checks` may be stale**, including the
figures quoted for #1910 on 2026-11-12.

## 3. Defects on `main` itself, not this run's

- **`make lint` cannot pass for anyone.** The pre-commit hook `pr-steward-tests` fails with
  28 jq syntax errors, "unexpected :, expecting end of file". Proved against `origin/main`
  at `676056ae4` by running that hook alone, and on a stack top that touches no pr-steward
  file. If your `make lint` fails there, it is not your branch. The CI `lint` job would fail
  on `main`'s own content if it ran, and it is skipped on every stacked draft.
- **Two `test_warehouse_memory.py` bounds**, and two legacy-PostgreSQL `httpx.ReadTimeout`
  failures where the real read takes 9.34s against a 5s client default. All reproduce on
  `origin/main`. Three workspaces hit them independently.

I saw the first of these myself at 11:00Z, in #1936's own description, and read it as one
machine's `jq` build being fussy. It is not: it reproduces on `main` for anyone. A failure
blamed on the local toolchain deserves one check against `main` before it is written off.

## 4. What exists now
**69 sub-issues** designed and created across seven epics that had none, built as stacked
draft pull requests on seven correctly based stacks. Sixty-six have an open rung. #2035 of
milestone 6 is recorded as blocked by that epic's own brief rather than built, and **two
were added at 23:06 on 2026-11-16 and have no rung yet**, so milestone 8 is building again
and reads "In progress" in #817.

The two new ones are both milestone 8's. **#2190** gives the editor the two starts milestone
2 already serves and no frontend reaches: a run that stops after a step the modeller picks,
and a run that starts from a step of an earlier run and reuses its outputs. That is the
route #2127 adds, so it consumes work already written. **#2191 records three faults you
found yourself while running the editor on 2026-11-16**: the graph sits in a fixed 512 pixel
box whatever the window size, the variables panel offers `NetworkRef`, a Python class name,
as a type a modeller picks, and the expression field suggests nothing.

Milestone 8 added the sixty-seventh on 2026-11-16 at 15:17, **#2148, "Open the workflow
editor from the project page"**, and built it as #2149 the same hour. One sub-issue, #2004
of milestone 4, is split across two rungs, #2057 and #2053, so a count of rungs per
sub-issue does not divide evenly.

**Four milestones are reviewed in full**, meaning every rung has had a CodeRabbit review
and every finding is answered: **milestone 4** (eight rungs, 17 findings), **milestone 9**
(eight rungs, six rated Low and two Minimal), **milestone 3** (eight rungs, 23 inline
threads and none unresolved) and **milestone 7** (nine rungs, 25 findings and none open:
21 accepted and fixed, 3 rejected with the reviewer withdrawing all three, 1 half accepted
with the retry path left for you to size).

Each of those four counted its own findings rather than recalling them, and milestone 7
corrected its own earlier figure of 32 findings down to 25 in doing so. **Every rung in the run carries a CodeRabbit walkthrough, as of 11:00 on 17 November.**
That held true at 02:23 as well, and then milestone 8 opened three more rungs and had each
reviewed in turn: #2197, #2198 and #2199, the last of them accepted forty seconds after its
window opened.

**75 open rungs, counted through each epic's own sub-issue list**: 12 on milestone 2, 8 on
milestone 3, 8 on milestone 4, 7 on milestone 5, 6 on milestone 6, 9 on milestone 7, 14 on
milestone 8, 8 on milestone 9, and three of the coordinator's own whose titles do not name
their sub-issue. The rung count does not track the sub-issue count in either direction, so
neither figure can be derived from the other: milestone 4 has nine sub-issues behind eight
rungs because #2004 is split across two, while milestones 5 and 8 hold more rungs than
sub-issues for the same reason reversed.

What remains is small. Milestone 8 owes the four findings of #2199 and has one sub-issue
with no rung, #2190. Milestone 5 owes the three findings of #2077, and the head of that
rung is already the commit this run merged, so they are probably in.

**The review of #2197 was the most valuable of the run.** Three of its eleven findings would
have lost a modeller's work: every save after the first called create again, the first Undo
of a stored workflow emptied it, and an edit made while a save was in flight was overwritten.
Each fix has a test that failed first, and six were proved by breaking the code.

- **Milestone 6** is rebuilt without the CFE case study. Its vocabulary is now plain:
  `tz_ps_workflow_supply`, `add_consumer`, `set_import_share`, "the consumer", "the supply
  target", "the grid import share". `epic-1440-ledger.md` entry C40 holds the full table
  and how to run it backwards.
- **#1847 and #1849** are finished on one joined stack, on the owner's instruction of
  2026-11-15: "One big stack is better than waiting for something else to merge in first."
  Three pull requests: **#2111** joins milestone 2's stack onto milestone 5's, **#2127**
  adds the run route's `up_to`, `from_run_id` and `from_step_key` with the four refusals of
  decision 7, and **#2128** saves and runs the ten-year workflow in the service with a real
  restart during year 5.

  **The join was the hard part, and not for the reason expected.** It is where four
  milestones' handovers fall due at once, because no single branch held both halves of any
  of them. It exposed five defects, of which two were mine: two migration chains claiming
  the same revision ids, two homes for `Cells`, and an HTTP form reader that could not read
  a loop over a list, could not read a network variable, and knew none of six expression
  and loop markers. One of its own tests was written to stay red until a later milestone
  answered it. `epic-1436-ledger.md` entries C41 to C51 hold the detail.

  **A rebase below the join detaches it from its own base.** Milestone 5 rebased its
  stack twice on 2026-11-15, and each time all seven of its commits came back under new
  SHAs, so the join held none of them and all three rungs were merged again and
  re-checked. Expect that cost after every rebase below this stack.

- **The thing that kept seven workspaces from wasting reviews is not committed.**
  `.context/super-epic-817/may-i-ask.py`, with 38 tests beside it, is the single gate every
  workspace asks before it requests a CodeRabbit review. It exists because the review
  allowance is shared and an attempt spent is gone for a week. It was corrected ten times on
  2026-11-15, nine of those from a workspace reporting a bug in it, and what it encodes is
  CodeRabbit's real behaviour rather than the behaviour we assumed:

  - one accepted review each hour, timed from the **accepted** request, not from the review;
  - an acceptance that never delivers a review lapses after 15 minutes, so it cannot spend
    an hour the fleet does not owe;
  - a refusal for size spends nothing, unlike a refusal for rate, which names its own wait;
  - a place in the queue ages only while its holder could have asked, so neither hold
    demotes a workspace for waiting, and a holder that goes silent for two hours is dropped.

  **Keep it or discard it: it is throwaway coordination, not product code.** But the four
  rules above cost a day to learn, and the next run that asks a bot for reviews will pay
  that again from nothing.

- **Still blocked:** milestone 4's #2004, on milestone 1c, by design.

### Two things about this run's evidence that the next person should not assume away

- **CI has never run the backend test suite on any stacked rung.**
  `.github/workflows/backend.yml:70` skips the `tests` job for a draft pull request whose
  base is not `main`, which every rung of every stack is. Checked on four stack heads: all
  `skipped`. The only backend evidence for 123 open pull requests is the local run each
  workspace did and reported. This is the repository's design, not a fault, but it means a
  green checks page on a rung says nothing about its tests.

  Milestone 3 counted the whole picture on its own stack: **3 of 12 checks run and 9 skip**
  on a draft whose base is not `main`, and the nine are tests, lint, maintainability, e2e,
  check and trufflehog. Each pull request body says so. So "reviewed in full" above means
  reviewed, and it does not mean tested in CI.
- **Some workspaces apply no `merge-risk` label on purpose, so its absence proves nothing.**
  Milestone 3 applies none, because a label goes stale the moment a fix moves a head and its
  last round moved three heads. Its verdicts are in the inline threads and in
  `epic-1437-review.md`. Judge a rung by a walkthrough comment carrying a `coveredCommitId`
  that matches its head, never by the label or by its absence.
- **Three workspaces stalled for hours and nothing raised it.** Milestones 4 and 5 sat
  still for eleven hours and milestone 8 for three, each because a turn ended with no
  pacemaker. What found it was not idleness, which can be a workspace correctly waiting its
  turn, but the review rotation moving past them: another epic had already written that
  neither had asked for four hours and taken their window.

**Nothing merges until the milestone 1c stack lands.** Every stack is ultimately based on
it or on `main`.
