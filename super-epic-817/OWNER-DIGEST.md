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

### GitHub still holds the CFE commits, and only GitHub Support can purge them
On 2026-11-15 the owner asked to "delete all trace of CFE" for legal reasons. The cause was
one test reference file of 319 lines, copied from an upstream repository and carrying a
third-party copyright line of its own. **`epic-1440-ledger.md` entry C40 names that file
and its upstream source; this digest does not, because this digest is pushed and that
ledger is not.** Milestone 6's five rungs are rebuilt with clean history under new branch
names, the old pull requests closed and the old branches deleted.

**That is as far as a repository change reaches. Six things need you.**

1. **The old commits stay on GitHub**, reachable by their SHA until GitHub
   garbage-collects them, and the closed pull requests keep their diffs and CodeRabbit's
   quotations of the code. This is the same rule as a pushed credential in the root
   `CLAUDE.md`. **Open a GitHub Support request to purge them.**
2. **GitHub keeps the edit history of an issue.** #1440's old body, and the old titles of
   #1440, #2029, #2032 and #2033, stay visible to anyone with write access, under "edited"
   on each issue. No API deletes a revision. **A person deletes one in the browser.**
3. **Eight issue comments still name the study, and I did not delete them.** The bodies and
   titles were cleaned; the comments were not. I found them on 2026-11-15 at 22:44Z by
   scanning every comment of all 400 issues, not only the bodies. Counted again at 22:57Z,
   after milestone 3 rewrote two of its own:

   | Issue | Comments naming it | Of which name the upstream source |
   |---|---|---|
   | #1440 | 7 of its 13 | 4, one of them CodeRabbit's |
   | #1437 | 1 of its 8 | 0, and that one is CodeRabbit's |

   The four on #1440 are the ones that matter, because they name the upstream repository the
   file was copied from, which is the identifier I removed from this digest above.

   **Two things to know before you choose.** Rewriting a comment does not remove the old
   text: GitHub keeps a comment's edit history exactly as it keeps an issue's, so milestone
   3's two rewrites are clean to a reader and still readable under "edited". Only deletion
   removes a comment and its history. And a comment by CodeRabbit belongs to that account,
   not to us; two of the eight are its own quotations of our text.

   **I left all eight alone on purpose, and the choice is yours.** Deletion is the only
   thing that works, it destroys the milestone 6 decision record on the epic itself, and it
   cannot be undone. That is the same trade you already face on #478.
   `epic-1440-ledger.md` holds the same record locally, so deleting loses nothing that is
   not kept elsewhere.
4. **The acronym also survives where no file or comment scan looks: commit messages and
   one branch name.** Milestone 3 found the first of these; I then scanned every commit
   message reachable from a remote branch. **None names the upstream source**, so nothing
   here reconstructs what was copied. Six message lines carry the acronym:

   | Where | What | Why it is awkward to change |
   |---|---|---|
   | `origin/pr-assets`, one commit | my own subject naming the CFE actions you must take | rewriting it rewrites the branch that holds this digest |
   | ten branches of milestone 8's stack, one commit | `ISSUE 1986: Name milestone 6 by its new name, not by CFE` | the commit that did part of the removal names the term in doing so; rewriting it rewrites ten live branches and detaches their reviews |
   | the branch name `chore/no-ticket-remove-cfe-reference` | open as #2110 | a branch is renamed by pushing a new one and retargeting the pull request, which is cheap |

   **I changed none of them.** The branch rename is the only cheap one and it is still a
   rewrite of a pull request under review. If you open the GitHub Support request, these
   are in the same history it covers.

5. **The sharpest surface is inline review comments, which quote the code itself.** I
   scanned the inline comments of all 1,126 pull requests, an endpoint separate from issue
   comments. Nineteen name the study and **seven name the upstream source**, the identifier
   this digest no longer carries. Every one quotes the file it hangs on.

   | Pull request | State | Comments naming it | Naming the upstream source | File quoted |
   |---|---|---|---|---|
   | #2047 | closed | 6 | 4, three of them CodeRabbit's | the removed library's share calculation |
   | #2039 | **open** | 10 | 3, one of them CodeRabbit's | the study's design document, whose filename held the term |
   | #2045 | closed | 3 | 0 | the removed step library |

   **The files themselves are gone.** I checked #2039's branch head: no file of that name,
   and no reference in its content. What persists is GitHub's stored review comments and
   their quoted diff, which no repository change reaches.

   Three of the seven are ours and can be deleted through the API. Four are CodeRabbit's
   and belong to that account. **I deleted none.** Given these quote the code and name its
   source, they are the strongest case for the GitHub Support request in decision 1.

6. **#478, "CFE on Open Core" by @jessb-byte**, is a closed draft of 601 lines with 62 CFE
   mentions. **It was left untouched on purpose.** It is another person's document, it is
   substantially about the study rather than merely citing it, and a scrub would destroy
   the record rather than remove a reference. Deleting a GitHub issue cannot be undone.
   **Delete it, transfer it to a private repository, or leave it: that is your call.**
   #817 no longer links to it.

What the removal did reach: #1440 and its five sub-issues, #817, the one line on `main`
(draft PR #2110), the shared spec line on milestone 1c's top rung, and the spec lines on
milestones 3 and 8. Re-checked on 2026-11-15 at 22:36Z: of the 133 open pull requests, none
mentions CFE; `main` holds none; and of 180 remote branch heads, the only one that does is
`pr-assets`, which carries this digest.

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
57 sub-issues designed and created across seven epics that had none, built as stacked
draft pull requests on seven correctly based stacks. Five epics built in full: milestones
3, 5, 7, 8 and 9.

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

- **Still blocked:** milestone 4's #2004, on milestone 1c, by design.

### Two things about this run's evidence that the next person should not assume away

- **CI has never run the backend test suite on any stacked rung.**
  `.github/workflows/backend.yml:70` skips the `tests` job for a draft pull request whose
  base is not `main`, which every rung of every stack is. Checked on four stack heads: all
  `skipped`. The only backend evidence for 123 open pull requests is the local run each
  workspace did and reported. This is the repository's design, not a fault, but it means a
  green checks page on a rung says nothing about its tests.
- **Three workspaces stalled for hours and nothing raised it.** Milestones 4 and 5 sat
  still for eleven hours and milestone 8 for three, each because a turn ended with no
  pacemaker. What found it was not idleness, which can be a workspace correctly waiting its
  turn, but the review rotation moving past them: another epic had already written that
  neither had asked for four hours and taken their window.

**Nothing merges until the milestone 1c stack lands.** Every stack is ultimately based on
it or on `main`.
