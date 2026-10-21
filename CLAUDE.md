# TZ Power System Composer

Monorepo containing the frontend, backend and desktop app for the TZ Power System
Composer.

## Layout

```
tz-ps-composer/
  backend/       # Python service (uv + hatchling). See backend/CLAUDE.md.
  frontend/      # React SPA (pnpm + Vite). See frontend/CLAUDE.md.
  desktop/       # Electron shell that runs the backend (pnpm). See desktop/CLAUDE.md.
  contracts/     # the published OpenAPI contract; backend CI checks itself against it,
                 # and the frontend generates its client from it
  docs/          # specs/ (committed designs) and examples/ (notebooks)
  deploy/        # the image's config.json and entrypoint.sh
  Dockerfile     # the full-stack image: frontend, release wheel, slim runtime
  ci_scripts/    # repo-wide hook scripts (check_action_pins.sh, trufflehog.sh)
  .github/
    workflows/   # CI lives here — see below.
  .gitignore     # single shared ignore file for the whole repo
```

A subproject with its own stack gets its own `CLAUDE.md` and `Makefile`; `backend/`,
`frontend/` and `desktop/` have them. This file covers only what spans them.

The root `Makefile` holds only targets that span both sides — `install`, `dev`,
`lint`, `test`, `check` — and delegates to the subprojects rather than
reimplementing them. A target that concerns one stack belongs in that stack's
`Makefile`.

## CI

GitHub Actions requires all workflows to live in `.github/workflows/` at the repo
root — a `.github/` inside `backend/` or `frontend/` is ignored. Workflows are
therefore scoped per subproject with:

- a `paths:` filter (e.g. `backend/**`) so a change to one side does not run the
  other's pipeline, with that side's Markdown negated (`!backend/**/*.md`) so a
  docs-only change runs neither. `lint.yml` and the secret scan, which have no path
  filter, still run on it, except on a draft onto a feature branch, which their draft
  guard skips as it skips every guarded job.
  GitHub refuses `paths` beside `paths-ignore`, and a later entry wins, so keep the
  negation after the pattern it narrows, and
- `defaults.run.working-directory` set to the subproject, so `run` steps execute
  in the right directory. This does **not** apply to `uses:` actions, whose paths
  stay repo-relative.

Caveat: because of the `paths:` filter, do not mark these jobs as *required*
status checks as-is — a PR touching only the other subproject would leave the
required check pending forever.

- **No `branches:` filter on `pull_request`.** A stack merges rung by rung into the
  one below; with `branches: [main]` only the bottom rung would ever run CI. `push`
  stays scoped to `main`.
- **A draft onto a feature branch runs only the unguarded jobs below.** Every other
  job carries `if: github.event_name != 'pull_request' || !…draft || …base.ref == 'main'`.
  `ready_for_review` is in `types:` because it is not a default type; without it a
  PR opened as a draft never re-evaluates the guard.
- **`versions` and `pypsa-registry-drift` carry no guard.**
  `backend/tests/test_generate_registry.py` pins that neither job, nor the drift job's
  `registry-check` step, carries an `if`, so the check cannot be switched off while
  still reading as declared. `versions` is in it because the drift job `needs` it, and
  a job whose `needs` is skipped is skipped with it. `backend/tests/test_release_manifest.py`
  pins the same for the drift job's `release-manifest-check` step.
- **`release.yml` runs only on dispatch, `nightly-release.yml` on dispatch and a
  schedule, `build-wheel.yml` only when a workflow calls it, and `deploy-pages.yml` on
  dispatch or when `release.yml` calls it**, so none carries the draft guard. Both
  release workflows also call `desktop.yml`, whose draft guard passes there, since the
  event is the dispatch or the schedule. A real
  release or nightly refuses to start off `main`; a dry run may start from any branch.
  `deploy-pages.yml` deploys nothing while the repository variable `PAGES_API_BASE_URL`
  is unset. A published nightly's release notes go to Slack when the secret
  `SLACK_NIGHTLY_WEBHOOK_URL` is set. They list the changes since the previous nightly,
  or GitHub's default range for the first nightly.
- **`a11y-audit.yml` runs nightly and on dispatch,** never on a PR, so it carries no
  draft guard. It starts the API and dev server as `make dev` does, on a temporary
  storage root, and runs `make -C frontend a11y-audit`. Any failing audit fails the run
  and opens or updates its tracking issue, listing each audit with its pages, themes and
  selectors, and comments when the set of failing audits changes; a clean run comments
  on that issue and closes it. The issue is the open one labelled `a11y-audit` whose
  body carries the hidden marker; a labelled issue without it is never touched.
  Only a run from `main` touches issues, so a dispatch from another branch is a dry run.
  The Lighthouse reports are the run's `a11y-report` artifact either way.
- **`preview.yml` runs only on a new PR comment (`issue_comment`) or a closed PR
  (`pull_request_target`),** both from `main`'s copy of the file. A member of
  `software-team` deploys any open PR with `/preview` and removes it with `/preview stop`;
  closing or merging removes it while the PR carries the `preview` label, which the
  workflow sets. No `pull_request` event starts it, so no job carries the draft guard.
  Only `preview.yml` on `main` can get the deployer's Google credentials, and
  `.github/CODEOWNERS` gives it and `preview_plan.py` to `@transition-zero/software-team`.
  It reaches Google Cloud only once the four `GCP_*` repository variables and
  `PREVIEW_ACCESS_DOMAIN` are set, and a preview is always private, behind IAP. The
  workflow's header holds the one-off setup.
- **`backend.yml` runs the acceptance scenarios in two jobs, one for each versioned
  warehouse,** both with the draft guard. `bdd-git-sqlite` runs them on git, with SQLite
  holding the runs, on the `test` job's matrix. `bdd-postgresql` runs them on
  PostgreSQL, on Linux and the latest Python only. `test` leaves them out.
  `backend/CLAUDE.md` says how a scenario chooses its warehouse.
- **`lint.yml` and `secret-scan.yml` have no `paths:` filter**, so they are the jobs
  that can be marked required. `lint.yml` runs the root `make lint` (repo-wide hooks,
  backend ruff/mypy, frontend and desktop Biome) and needs both toolchains. Adding a filter would
  leave a subproject unlinted on a PR that misses it.

Every workflow action must be pinned to a full commit SHA (with a `# vX` comment)
— never a tag or `@main`. This is enforced by `ci_scripts/check_action_pins.sh`,
which runs as a pre-commit hook and in the `Lint Actions` workflow. Dependabot
bumps the SHAs and their comments.

## Pre-commit

There is **one** pre-commit config, at the repo root (`.pre-commit-config.yaml`) —
git allows a single pre-commit hook per repo and always runs it from the repo
root, so the config must live there, not in a subproject. Language-specific hooks
are scoped per subproject (`files: ^backend/…`, `^frontend/…`, `^desktop/…`) and `cd` into it, so
`uv run` or `pnpm` resolves the right project. A hook that takes the filenames pre-commit passes gets
them repo-relative, so it stays at the root and uses `uv run --project backend`
instead of `cd`. `make -C backend lint` points pre-commit at this root config via
`--config`, and skips the frontend's and the desktop's Biome hooks so that target
needs no Node toolchain; the root `make lint` runs Biome through `make -C frontend
lint` and `make -C desktop lint`.

**The hook runs from the main checkout's `backend/.venv`, in every worktree.** A sync
there that leaves out the `dev` group of `backend/pyproject.toml` removes `pre-commit`,
and every commit in every worktree then fails with "No module named pre_commit". Three
syncs do that: `--no-dev`, `--only-group`, and `--package <member>`. `make serve` and the
root `make dev` run the last, as `uv sync --package tz-ps-http --extra pypsa` in
`backend/scripts/serve.sh`, which adds `--extra calliope` only when `CALLIOPE=1`. Run `make -C backend install` in the
main checkout to put it back. Do not judge a commit by filtering its output for `Failed`
alone; check that the commit exists.

## Secrets

- **Never commit real credentials.** Secret scanning runs at two layers: a local
  pre-commit hook (TruffleHog, blocks before the commit is created) and a CI check
  on PRs and pushes to `main`. Both run in **strict mode**
  (`--results=verified,unknown,unverified`) — any detected secret-shaped string is
  flagged, verified or not.
- Config: local wrapper `ci_scripts/trufflehog.sh`, CI `.github/workflows/secret-scan.yml`,
  shared path exclusions `.trufflehogignore` (repo root).
- If a scan flags a genuine **non-secret**, suppress it in a reviewable way:
  - one line → append a `trufflehog:ignore` comment (in the language's comment
    syntax) to that line;
  - a whole path → add a repo-relative regex to `.trufflehogignore`.

  Prefer the inline comment; keep exclusions narrow so the scanner stays useful.
- If a scan flags a **real** credential, treat it as compromised: rotate/revoke it
  (it has already reached GitHub if pushed), then remove it — deleting the line is
  not enough once it is in history.
- Local-hook escape hatch (use sparingly, e.g. an offline commit):
  `SKIP=trufflehog git commit` or `git commit --no-verify`.

## Conventions

- Keep cross-cutting changes (shared `.gitignore`, root CI, repo docs) at the root;
  keep stack-specific changes inside `backend/` or `frontend/`.
- Branch off `main`; open PRs against `main`.
- **Resolve a stack rebase yourself, and keep both sides of a conflict.** A cascading
  rebase up a stack rarely needs a decision: the parent gained commits and the child
  replays on top. When a hunk genuinely conflicts, combine it so the parent's change and
  the child's both survive, because the parent's side often carries a review fix the
  child never saw. Never settle it with `-X theirs` or `-X ours`, which drop one side
  silently. Do not stop to ask unless both sides changed the same logic and keeping both
  loses behaviour.
- **Cascade a stack with `git rebase --onto <new parent> <old parent tip> <child>`**,
  lowest rung first, and push with `--force-with-lease`. Check the rebase's exit status
  before pushing; a piped `tail` hides a stopped rebase. When a parent merges, rebase
  its child with `git rebase --onto origin/main <old parent tip> <child>` and retarget
  the child's PR to `main`. Always name `<old parent tip>`, whichever way the parent
  merged: `git rebase origin/main <child>` can replay the old parent's commits after a
  squash or rebase merge, and `git rebase --onto origin/main` with no `<old parent tip>`
  takes the child's configured upstream as the range and can drop every commit of the
  child's.
- **Bring `main` into a PR under review by merging, not rebasing.** A rebase rewrites
  the reviewed commits and detaches resolved threads. The stack-rebase rules above are
  for rungs replaying onto a parent.
- **A bot's commit is held to the same rules as ours.** CodeRabbit can push
  "Generate docstrings" commits onto a PR. Its docstring check is off in
  `.coderabbit.yaml`; if such a commit lands anyway, trim it to the Comments rules
  below in a follow-up commit.
- **One CodeRabbit cycle per PR.** The plan allows one review an hour, and it reviews
  every push. Once a PR has had a CodeRabbit review and its findings are answered, post
  `@coderabbitai pause` on it and request no further review. A PR still unreviewed gets
  exactly one.
- **Push a PR once all its open comments are answered,** not fix by fix, and cascade a
  stack once per round.
- **Merge a stack bottom-up** as soon as a rung has a person's approval, at least one
  CodeRabbit review, green CI and no open threads, then rebase the next rung onto `main`.
  Work the stack as one queue until every rung is merged.
- **A broken intermediate revision in a stack is the author's call, not a reviewer's.**
  A reviewer will say that a rung which cannot import or type-check is unsafe whatever a
  descendant does. Do not act on that class of comment. The slicing of a stack belongs to
  the person who sliced it, and a later rung repairing a consumer is the design, not an
  oversight.
- **A fix for a layer the work does not reach is a note, not a change.** A review often
  finds work in another package, such as an HTTP error mapping for an error type no
  endpoint raises yet. Record it against the work that first reaches that package, and do
  not make the change now. When no open part reaches that package, put the note in the
  design document's section for what the part leaves to a later part.

## Comments

**Default to none.** Not "keep them short" — write nothing, then add one back only if it
passes the test below. A file with no comments is the normal case, not a gap.

The test: **would a reader plausibly break this, or lose time, without the sentence?**
That admits four kinds, plus two markers.

- A trap: the tempting change that breaks something. `RLock` not `Lock` because this
  re-enters. `model_copy` not a fresh instance because a rebuild drops fields.
- A magic value: what `5000.0` is.
- A constraint the code cannot state. An unclaimed config key is silently ignored. This
  test redirects `HOME` so the default file cannot exist.
- A port or Protocol contract: what an implementer must guarantee.

The markers: short section markers that delimit the steps of a long method
(`# 1. Validate input`), and the bare `# Arrange` / `# Act` / `# Assert` in tests.

### Docstrings

A docstring is a comment and passes the same test. **Write no more than is necessary.**
When the name and signature already say what a function or class does, or the body is
trivial, it gets no docstring; that is the normal case, not a gap. Where one is earned,
it holds only what the reader cannot get from the name and the code, in the fewest
sentences that carry it: no restating the name, no parameter or return blocks that
repeat the types, no history. `backend/CLAUDE.md` and `frontend/CLAUDE.md` apply this
to Python and TypeScript.

Never write, and delete on sight:

- A docstring that paraphrases the name above it. `SolveResult`, `get_runner`,
  `DuplicateComponentError`, `test_submit_returns_202` already say it. This is the most
  common failure; assume any docstring you are about to write is one of these.
- A module docstring that restates the filename.
- Justification aimed at a reviewer: "which is why the discriminator earns its place",
  "without this the transport could only blanket-map ValueError". That is PR
  description material.
- History: "the previous `-> object` let each solver invent its own shape".

When something moves or is renamed, grep the comments for its old name. A comment that
points at a deleted file is worse than no comment.

## Specs

- A design document from `superpowers:brainstorming` goes to
  `docs/specs/YYYY-MM-DD-<topic>-design.md`. This overrides the skill default of
  `docs/superpowers/specs/`.
- Commit the design document with the work that it describes, so a reviewer reads
  the design and the code in the same pull request.
- Every other superpowers artifact stays out of git. This includes the
  implementation plans that `superpowers:writing-plans` writes to
  `docs/superpowers/plans/`.

### A feature larger than one PR is an epic

- Its issue carries `epic` and `type:design`, and its body holds the design: each
  decision marked **Decided** or **Open** until the owner settles it.
- The body ends with `## Sub-issues (draft)`: one `###` per sub-issue, in build order,
  each with its title and the full description it will be created with.
- The design stays in the epic's body until the first sub-issue's PR commits it verbatim
  to `docs/specs/YYYY-MM-DD-<topic>-design.md`, beside that sub-issue's own work. There
  is no sub-issue for the spec alone. Once it is on `main` the spec is the source, and
  the epic's body links to it in place of the design.
- **Create no sub-issues until the owner approves the epic.** A draft is revised in the
  epic's body, not as issues. On approval, create each as a GitHub sub-issue of the
  epic, in order, and replace the draft section with the list of them.
- `/epic` (`.claude/skills/epic/`) runs this process; `/stack` moves a stack's rungs onto
  their parents after a change.

## Capabilities

The frontend learns what the server can do from `GET /api/capabilities`, never from the
shape of another response or from the config.

- **A capability is named for what the user can do** (`network_history`), not for the
  adapter behind it, so a new backend changes the server's answer and not the frontend.
- **Each is `{is_available, reason, detail}`.** `reason` is a fixed slug the frontend
  matches on, as it matches a problem's `type`, and a new reason is a contract change.
  `detail` is a sentence a page may show, chiefly as the remedy, and may be reworded; the
  page writes its own context around it.
- **The capability types live in `backend/src/tz_ps_composer/capabilities.py`,** because
  they describe the server and not the domain, so they do not go in `tz_ps_models`.
- **The source of truth is the running server**, such as `NetworkWarehouse.keeps_history`,
  since the server may fall back from what the config names.
- The route sends an `ETag` and `Cache-Control: no-cache`. A page loader that depends on
  a capability reads it again on each navigation with `loadCapabilities` from
  `frontend/src/features/capabilities/capabilities.ts`, so an open tab sees a restart onto
  other storage; the browser revalidates, so a repeat read is a 304. A component that
  reads it from the cache alone, through `keepsHistory`, treats a pending or failed read
  as the capability available.

## Decisions

- When work requires choosing a convention rather than applying an existing one —
  how config is read, which error types are raised, how a dependency is reached,
  how an object is constructed — **ask before implementing**. Present the options
  with their consequences; do not pick one and proceed. This applies even when one
  option looks obviously better: the point is that the choice is recorded and owned,
  not that it is optimal.
- The same holds for a concrete technology. "A SQLAlchemy adapter" names a toolkit,
  not an engine: ask which database, library or service is wanted rather than copying
  the nearest existing component.
- Once a convention is chosen, write it down here (or in the subproject's
  `CLAUDE.md` if it is stack-specific) so the next change applies it instead of
  re-deciding.

## Git workflow

- Once tests/lint pass for a completed piece of work, stage the relevant files,
  propose a commit message, and show the diff — don't leave finished work
  uncommitted by default.
- For any risky or hard-to-reverse git operation (`reset`, `rebase`, force-push,
  discarding changes), if the desired end state isn't fully specified, ask before
  acting rather than guessing at scope.
- **`git checkout -- <file>` is one of those operations.** It restores the file from the
  index, discarding *every* unstaged change, not just the one you meant to undo. The
  case that bites is reverting a deliberate temporary edit (a sabotage check, a debug
  print) in a file that also carries the fix you just wrote. Run `git status --short`
  first, and undo a temporary edit with its inverse rather than with `checkout`.
- **Check that a commit landed before relying on its SHA.** A pre-commit hook that
  reformats writes its fix to the working tree and aborts the commit, leaving the change
  unstaged, and a later `git push` then reports success for the *previous* head, so
  nothing looks wrong. After committing, `git status --short` must be empty and
  `git log --oneline -1` must be your commit.
