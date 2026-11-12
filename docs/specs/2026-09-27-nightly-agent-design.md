# Nightly Agent Design

2026-09-27 · James Dunkerley

A nightly Claude Code routine triages tz-ps-composer's GitHub issues and builds up to two
small ones as draft PRs, within 10% of the weekly usage limit. Open PRs belong to their
authors' PR stewards (`docs/specs/2026-09-30-pr-steward-design.md`), which this run never
overlaps.

"You" in this document is the person who schedules the routine: it acts through their
GitHub account, read at run time with `gh api user --jq .login`. The team agrees on one
such person, and the pinned issue names them.
The process itself is `.claude/skills/nightly/SKILL.md`; this document is the design
behind it.

## What teammates will see

The run is visible but never acts on a teammate's behalf, and never replies to people.

- **On issues you wrote:** a `type:` and a `size:` label. A label you set yourself is
  never changed. A `size:S` bug or feature may get a draft PR overnight.
- **Draft PRs** labelled `nightly:generated`, authored as the person who schedules it, with the Claude co-author
  trailer. They are never marked ready, merged or sent for review by the run.
- **A pinned "Nightly triage" issue** with one comment per night: anyone can read what the
  run did and why it skipped something.
- **To keep the run off an issue:** assign it to yourself or give it `type:design`. To ask
  for a build: add `agent:build`.

## How a night runs

One scheduled routine starts Opus on a fresh checkout of `main` and runs the repo skill
`/nightly`. The phases run in order, each independent: one failing is reported and the
next still runs.

0. **Preflight.** Install a pinned, checksum-verified `gh` if missing; find or create the
   pinned issue; stop there if its "Scheduled by @<login>" line names another account, or
   if it carries `nightly:paused`, before anything changes; add that line if absent; make
   sure the labels exist; note when the last digest ran. A failure before
   the pinned issue exists is reported in the run's own log.
1. **Triage (Opus).** Give new issues one `type:` and one `size:` label; flag issues with
   no acceptance criteria.
2. **Builds (Sonnet).** Up to two, `agent:build` first, then `size:S` bugs and features;
   built in a worktree, reviewed by Opus, opened as a draft PR. An issue whose only blocker
   is an open PR of the owner's is built on that PR's branch.
3. **Housekeeping.** Report only: issues a merged PR fixed but left open, backup branches
   whose PR is finished, and epics to close or `/epic sync`.
4. **Digest.** A `### Needs you` checklist comment, edited in place, and one comment a
   night on what changed since the last.

The pinned issue is both the input (the pause switch) and the output (the checklist and
the digest).

## Labels and classification

Every triaged issue gets exactly one `type:` label and one `size:` label. The old `bug`
and `enhancement` labels are replaced; `documentation`, `dependencies` and the other
existing labels stay.

| Label | Means | Built overnight? |
| --- | --- | --- |
| `type:bug` | Something that works, or should, behaves wrongly | Yes, at `size:S` |
| `type:feature` | New behaviour with acceptance criteria | Yes, at `size:S` |
| `type:prototype` | A spike or exploration; the output is an answer, not kept code | Only with `agent:build` |
| `type:design` | Needs a design decision or spec before any code | Never |
| `size:S` | Under half a day, one package, no contract change | — |
| `size:M` | One to two days, or one PR across two packages | — |
| `size:L` | Several days, or a stack of PRs | — |
| `size:XL` | Too big to start; split it first | Never |
| `size:XXL` | An epic of more than about 5,000 lines of production code; only a person sets it | Never |
| `agent:build` | You opt the issue in to be built, whatever its size | Yes, first in the queue |
| `nightly:generated` | On a PR: the nightly run opened it | — |
| `nightly:paused` | On the pinned issue: the next run does nothing | — |

- **Migration:** `bug` becomes `type:bug` and `enhancement` becomes `type:feature` on
  every issue and PR, then the two old labels are deleted.
- **A person's label wins.** The run only adds a missing `type:` or `size:` label; it
  never changes one already set, and may note a disagreement in the digest.
- **Changed issues:** an issue already labelled that changed since the last run is listed
  in the digest rather than relabelled.
- **No acceptance criteria** means no automatic build, and the digest asks for them.

## Builds

At most two builds a night, each ending in a draft PR that you review; nothing merges, is
marked ready, or asks a reviewer.

**The queue**, in order:

1. Issues labelled `agent:build`, oldest first, whatever their size or type (not
   `type:design`, `size:XL` or `size:XXL`).
2. Issues classified `size:S` and `type:bug` or `type:feature`, with acceptance criteria,
   oldest first.

**Skipped** from the queue: an issue assigned to someone, or one with an open PR that
references it. An issue reported as blocked is checked again each night and built once its
blocker has gone; the digest mentions it again only when its reason changes.

**Stacked builds:** an issue whose only blocker is unmerged work in one open PR of the
owner's is built on that PR's branch and opened as a draft onto it, as an epic's rungs are.
It never stacks on someone else's PR or on one labelled `hold`.

**How a build runs:**

1. A Sonnet sub-agent gets the issue, a fresh worktree on `issue-<number>-<slug>` from
   `main` (or the stacked PR's branch), and the repo's rules (`CLAUDE.md`, the subproject `CLAUDE.md`).
2. It writes the failing test first, implements, proves the test fails without the fix,
   and runs the subproject's `make check`.
3. Opus reviews the diff against the issue and the rules. One round of fixes is allowed; a
   build that still fails review opens no PR and is reported.
4. The PR opens as a draft labelled `nightly:generated`, with `Closes #<number>`; a UI
   change is marked "screenshots needed" and listed in the checklist.

**A build stops and reports instead of guessing** when it would add a dependency, choose a
convention the repo has not recorded (the Decisions rule in `CLAUDE.md`), change CI, hooks,
a skill or a `CLAUDE.md`, or touch more than the issue asks. It may change the OpenAPI contract,
and then regenerates the SDK.

## The digest

Each run posts one comment on a pinned issue titled "Nightly triage", so the morning's
summary arrives as a GitHub notification; a run that did nothing still posts one line
saying why.

A night's comment, in this order (the numbers and names are illustrative):

```markdown
### Nightly run · 2026-09-28

**Triage** — 12 issues
| Issue | Type | Size | Note |
| #336 Rename a project | feature | M | |
| #289 Drift check misses two switches | bug | S | queued to build |

**Builds** — 1 of 2
- #289 → draft #341 (tests proven, `make check` green)

**Housekeeping** — 2 findings, 1 new (in the checklist)

**Left for tomorrow** — triage cap reached: 9 issues still unlabelled
```

The digest reports only what changed since the last run. An issue labelled earlier is not
listed again unless the run now disagrees with a label, and a still-blocked issue is not
listed again for the same reason.

**The checklist** is one comment headed `### Needs you`, edited in place each night. It
holds what the cloud cannot finish or a person must decide: screenshots for a UI build, a
build that failed review, a decision a build needs, the housekeeping findings, the pin
request. A line leaves it when the owner ticks it or its task is done, so a task appears
once however long it waits, and a local session told "work through the checklist" can read
it with `gh`.

## Budget

The target is 10% of the weekly usage limit, about 1.4% a night; a run cannot read the
subscription's usage, so the target is held by fixed caps and tuned by measurement.

| Phase | Cap per night | When the cap is reached |
| --- | --- | --- |
| Triage | 15 issues | The rest are listed as left for tomorrow |
| Builds | 2 builds, one review-fix round each | The queue carries over |

- **First run:** only the triage cap is lifted, because the weekly allowance resets the
  next morning. It triages every open issue, but builds at most 2, so the first night's changes stay few enough to check.
- **Calibration, week one:** you note `/usage` at bedtime and in the morning; the caps are
  tuned until a typical night costs about 1.4% of the week.
- **Pause switch:** the `nightly:paused` label on the pinned issue makes the next run stop
  at preflight, for a week near the limit.
- **Model split:** Opus for preflight, PRs, triage and review; Sonnet for the builds, where
  most of the tokens go.

## Editing the routine

Behaviour lives in the repo and changes by PR; the schedule and model are one command away.

| To change | Where it lives | How |
| --- | --- | --- |
| What a night does, the rules, the digest format | `.claude/skills/nightly/SKILL.md` | A normal PR; the next run after it merges picks it up |
| The caps | The Caps table at the top of that skill | The same PR flow; a one-line change |
| The labels | `.claude/skills/nightly/labels.tsv`, applied by `labels.sh ensure` | Edit; the next run applies it |
| Time, model, on or off | The routine | `/schedule` in any Claude Code session, or claude.ai/code/routines |
| Pause for a night or a week | The `nightly:paused` label | Add or remove it on the pinned issue |
| Run it now | The routine | `/schedule` → run now |

The routine's own prompt stays one line ("run `/nightly`"), so there is nothing to keep in
step between the routine and the repo. Runs and their logs are listed per routine, which
is where to look when a night misbehaves.

## Decisions

- **GitHub access:** a test run on 2026-09-27 cloned the repo and passed a dry-run push.
  The cloud has `GH_TOKEN` set but no `gh` CLI, so the preflight installs a pinned `gh`
  release after checking it against the release's checksums, and it authenticates from
  `GH_TOKEN`.
- **REST only:** the cloud answers GitHub's GraphQL API with 403, which most `gh pr` and
  `gh issue` subcommands use, so the skill calls the REST API through `gh api`, and review
  threads through the cloud's `ccr/` routes. Pinning has no REST route, so the owner pins
  the tracker issue by hand. The issue's events say whether it is pinned, and each run asks
  while it is not.
- **Permissions:** the routine's auto-mode allow rule names the writes the skill prescribes
  on this one repository. A write the session still refuses is reported in the digest,
  never worked around.
- **Which logins are bots:** exactly `coderabbitai[bot]`, `Copilot`,
  `copilot-pull-request-reviewer[bot]` and `claude[bot]`, matched whole; any other login
  is a person, and the run does not reply to people.
- **Skills in the cloud:** the team's `/pr-address`, `/prove-the-test` and `/pr` live in
  tz-ai-toolkit, which the cloud does not have. The steps `/nightly` needs are adapted into
  supporting files of the skill, under `.claude/skills/nightly/`, so the experiment touches
  one repo and one directory.
- **Run time:** `0 0 * * *` in UTC, which is 01:00 in summer and midnight in winter.
- **UI builds:** the cloud has no browser, so a UI build opens its draft PR marked
  "screenshots needed" and is listed in the checklist.
- **Teammates' issues:** every issue is triaged and eligible to build, whoever wrote it.
- **One scheduler:** one person runs the routine for the repo. A second person's routine
  finds another login on the pinned issue's "Scheduled by" line, says so, and does nothing.
- **Commit identity:** commits and replies appear as the scheduling person, with the Claude co-author
  trailer and a `Nightly-Run:` trailer; every PR the run opens carries `nightly:generated`.
