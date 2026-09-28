# Nightly Agent Design

2026-09-27 · James Dunkerley

A nightly Claude Code routine triages tz-ps-composer's GitHub issues, builds up to two
small ones as draft PRs, and moves the owner's open PRs forward, within 10% of the weekly
usage limit. It acts unattended only on bots' review comments; replies to people are
drafted for approval.

"You" in this document is James Dunkerley, whose GitHub account the routine acts through.
The process itself is `.claude/skills/nightly/SKILL.md`; this document is the design
behind it.

## What teammates will see

The run is visible but never acts on a teammate's behalf; it only speaks to people through
replies the owner approved.

- **On issues you wrote:** a `type:` and a `size:` label. A label you set yourself is
  never changed. A `size:S` bug or feature may get a draft PR overnight.
- **Draft PRs** labelled `nightly:generated`, authored as James, with the Claude co-author
  trailer. They are never marked ready, merged or sent for review by the run.
- **On James's PRs:** fixes and replies to bot review threads. A reply to your comment
  appears only after James approves it, usually the next night.
- **A pinned "Nightly triage" issue** with one comment per night: anyone can read what the
  run did and why it skipped something.
- **To keep the run off an issue:** assign it to yourself or give it `type:design`. To ask
  for a build: add `agent:build`.

## How a night runs

One scheduled routine starts Opus on a fresh checkout of `main` and runs the repo skill
`/nightly`. The phases run in order, each independent: one failing is reported and the
next still runs.

0. **Preflight.** Install a pinned, checksum-verified `gh` if missing; find or create the
   pinned issue; stop there if it carries `nightly:paused`, before anything changes; make
   sure the labels exist; read the approvals left on last night's digest. A failure before
   the pinned issue exists is reported in the run's own log.
1. **Your open PRs (Opus).** Post approved replies; fix bot threads with a proven test;
   skip branches you pushed in the last 12 hours or that carry `review-fix-running`; draft
   replies to people; cascade fixes up a stack.
2. **Triage (Opus).** Give new issues one `type:` and one `size:` label; flag issues with
   no acceptance criteria.
3. **Builds (Sonnet).** Up to two, `agent:build` first, then `size:S` bugs and features;
   built in a worktree, reviewed by Opus, opened as a draft PR.
4. **Digest.** One comment on the pinned issue: fixes, numbered replies to approve, labels
   set, draft PRs opened, and what was skipped and why.

Your PRs come first so existing work moves before new work starts; the pinned issue is
both the input (pause, approvals) and the output (the digest).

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
| `agent:build` | You opt the issue in to be built, whatever its size | Yes, first in the queue |
| `nightly:generated` | On a PR: the nightly run opened it | — |
| `nightly:paused` | On the pinned issue: the next run does nothing | — |
| `review-fix-running` | A run is working on this PR; others keep off | — |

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
   `type:design` or `size:XL`).
2. Issues classified `size:S` and `type:bug` or `type:feature`, with acceptance criteria,
   oldest first.

**Skipped** from the queue: an issue assigned to someone, one with an open PR that
references it, or one the digest already reported as blocked.

**How a build runs:**

1. A Sonnet sub-agent gets the issue, a fresh worktree on `issue-<number>-<slug>` from
   `main`, and the repo's rules (`CLAUDE.md`, the subproject `CLAUDE.md`).
2. It writes the failing test first, implements, proves the test fails without the fix,
   and runs the subproject's `make check`.
3. Opus reviews the diff against the issue and the rules. One round of fixes is allowed; a
   build that still fails review opens no PR and is reported.
4. The PR opens as a draft labelled `nightly:generated`, with `Closes #<number>`; a UI
   change is marked "screenshots needed" and listed for your local session.

**A build stops and reports instead of guessing** when it would add a dependency, choose a
convention the repo has not recorded (the Decisions rule in `CLAUDE.md`), change the
OpenAPI contract, or touch more than the issue asks.

## Your PRs

The run fixes what bots raised on your open PRs unattended, and only drafts answers to
people; everything it posts appears under your name.

| Source | What the run does |
| --- | --- |
| CodeRabbit, Copilot, `claude[bot]` threads and review-body findings | Verifies, fixes with a proven test, replies with the commit |
| A red CI job on your PR | Finds the root cause and fixes it, like a finding |
| A teammate's comment or review | Drafts a reply and a proposed fix into the digest; posts nothing |
| Your own approval on the digest | Posts the approved reply and applies its fix |

**Which PRs:** your open, non-draft PRs in tz-ps-composer, at most three a night, lowest
stack rung first. A PR is skipped when its branch has a commit of yours (one without the
`Nightly-Run:` trailer) from the last 12 hours, or it carries `review-fix-running`.

**The lock:** the run adds `review-fix-running` before touching a PR and removes it when
done. A lock older than 24 hours is treated as stale: removed and reported.

**Stacks:** a fix on a lower rung is cascaded up with the root `CLAUDE.md` recipe
(`git rebase --onto`, lowest rung first, `--force-with-lease`). A conflict that "the later
rung wins" does not settle stops the cascade, and the digest reports where.

**Approving a draft:** reply to that night's digest comment. The next run reads the reply
before anything else.

- `approve 2, 4` posts drafts 2 and 4 as written and applies their fixes.
- `approve 3: <your wording>` posts your wording instead.
- `drop 5` discards a draft; anything not mentioned is carried to the next digest once,
  then dropped.

## The digest

Each run posts one comment on a pinned issue titled "Nightly triage", so the morning's
summary arrives as a GitHub notification; a run that did nothing still posts one line
saying why.

A night's comment, in this order (the numbers and names are illustrative):

```markdown
### Nightly run · 2026-09-28

**Your PRs** — 3 of 5 eligible
- #331: fixed 2 CodeRabbit findings (a1b2c3d), replied, threads resolved
- #332: CI red on `frontend.yml`; root cause: stale route tree; fixed (d4e5f6a)
- #330: skipped, you pushed 4 h ago

**Replies to approve**
1. #328, a teammate asked whether the rail should collapse on mobile.
   Draft: "Out of scope here; tracked in #334." Proposed fix: none.
2. #331, a teammate suggested renaming `nextNewName`.
   Draft: "Agreed, renamed to `suggestNewName`." Proposed fix: rename, 3 files.

**Triage** — 12 issues
| Issue | Type | Size | Note |
| #336 Rename a project | feature | M | |
| #289 Drift check misses two switches | bug | S | queued to build |

**Builds** — 1 of 2
- #289 → draft #341 (tests proven, `make check` green)

**For your local session**
- [ ] #341: screenshots needed — take light and dark at 1440x860 and embed them
- [ ] #333: cascade stopped — conflict in `frontend/CLAUDE.md` from #332

**Left for tomorrow** — triage cap reached: 9 issues still unlabelled
```

Reply with `approve`, `approve n: <wording>` or `drop` lines as set out under Your PRs.

**For your local session** holds what the cloud cannot finish: screenshots for a UI build,
a stopped cascade, a build blocked on a decision. Each line is a task with its PR and what
to do, so a local session told "work through last night's local tasks" can read it with
`gh` and tick each item off as it lands.

## Budget

The target is 10% of the weekly usage limit, about 1.4% a night; a run cannot read the
subscription's usage, so the target is held by fixed caps and tuned by measurement.

| Phase | Cap per night | When the cap is reached |
| --- | --- | --- |
| Your PRs | 3 PRs | The rest wait for tomorrow, lowest rung first |
| Triage | 15 issues | The rest are listed as left for tomorrow |
| Builds | 2 builds, one review-fix round each | The queue carries over |

- **First run:** only the triage cap is lifted, because the weekly allowance resets the
  next morning. It triages every open issue, but works on at most 3 PRs and builds at
  most 2, so the first night's changes stay few enough to check.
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
  the tracker issue by hand.
- **Permissions:** the routine's auto-mode allow rule names the writes the skill prescribes
  on this one repository. A write the session still refuses is reported in the digest,
  never worked around.
- **Which logins are bots:** exactly `coderabbitai[bot]`, `Copilot`,
  `copilot-pull-request-reviewer[bot]` and `claude[bot]`, matched whole; any other login
  is a person and gets only a drafted reply.
- **Skills in the cloud:** the team's `/pr-address`, `/prove-the-test` and `/pr` live in
  tz-ai-toolkit, which the cloud does not have. The steps `/nightly` needs are adapted into
  supporting files of the skill, under `.claude/skills/nightly/`, so the experiment touches
  one repo and one directory.
- **Run time:** `0 0 * * *` in UTC, which is 01:00 in summer and midnight in winter.
- **UI builds:** the cloud has no browser, so a UI build opens its draft PR marked
  "screenshots needed" and is listed under "For your local session".
- **Teammates' issues:** every issue is triaged and eligible to build, whoever wrote it.
- **Commit identity:** commits and replies appear as James, with the Claude co-author
  trailer and a `Nightly-Run:` trailer; every PR the run opens carries `nightly:generated`.
