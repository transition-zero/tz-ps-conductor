# TZ Power System Composer

Monorepo containing the frontend and backend for the TZ Power System Composer.

## Layout

```
tz-ps-composer/
  backend/       # Python service (uv + hatchling). See backend/CLAUDE.md.
  frontend/      # React SPA (pnpm + Vite). See frontend/CLAUDE.md.
  contracts/     # the published OpenAPI contract; backend CI checks itself against it,
                 # and the frontend generates its client from it
  docs/          # specs/ (committed designs) and examples/ (notebooks)
  ci_scripts/    # repo-wide hook scripts (check_action_pins.sh, trufflehog.sh)
  .github/
    workflows/   # CI lives here — see below.
  .gitignore     # single shared ignore file for the whole repo
```

A subproject with its own stack gets its own `CLAUDE.md` and `Makefile`; both
`backend/` and `frontend/` have them. This file covers only what spans both.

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

The `pull_request` triggers carry no `branches:` filter, so every PR is tested
whatever it targets. A stack of PRs merges rung by rung into the one below, and
with a `branches: [main]` filter only the bottom rung would ever run CI — the rest
would reach main untested. `push` stays scoped to `main`.

Every job carries `if: github.event_name != 'pull_request' || !…draft || …base.ref
== 'main'`, so a **draft onto a feature branch** runs nothing: a rung still being
iterated on does not need a matrix per push. A draft onto `main` still runs, as it
did before. `ready_for_review` is listed in `types:` because it is not a default
one — without it, a PR opened as a draft would never re-evaluate the guard when it
was marked ready.

Two jobs are exempt and always run: `versions` and `pypsa-registry-drift`.
`tests/test_generate_registry.py` pins that the drift job carries no job-level `if`,
so it cannot be switched off while still reading as declared — and the drift job
`needs: versions`, so guarding that would skip it just as effectively. Together they
cost seconds; the matrix the guard exists to skip costs half an hour.

`lint.yml` is the exception, and deliberately so. It runs the root `make lint`,
which covers the whole repo — repo-wide hooks, backend ruff/mypy, and frontend
biome — so it carries no `paths:` filter, needs both toolchains, and is the one
job that can be marked required. Adding a filter to it would leave a subproject
unlinted on any PR that misses it.

Every workflow action must be pinned to a full commit SHA (with a `# vX` comment)
— never a tag or `@main`. This is enforced by `ci_scripts/check_action_pins.sh`,
which runs as a pre-commit hook and in the `Lint Actions` workflow. Dependabot
bumps the SHAs and their comments.

## Pre-commit

There is **one** pre-commit config, at the repo root (`.pre-commit-config.yaml`) —
git allows a single pre-commit hook per repo and always runs it from the repo
root, so the config must live there, not in a subproject. Language-specific hooks
are scoped with `files: ^backend/…` and `cd` into their subproject so `uv run`
resolves the right project. A hook that takes the filenames pre-commit passes gets
them repo-relative, so it stays at the root and uses `uv run --project backend`
instead of `cd`. `make -C backend lint` points pre-commit at this root config via
`--config`, and skips the frontend's Biome hook so that target needs no Node
toolchain; the root `make lint` runs Biome through `make -C frontend lint`.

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
- **Resolve a stack rebase yourself, and prefer the later rung when the two disagree.**
  A cascading rebase up a stack rarely needs a decision: the parent gained commits and
  the child replays on top. When a hunk genuinely conflicts, take the child's version,
  because the child is the newer intent. Do not stop to ask.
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
That admits four kinds and no others.

- A trap: the tempting change that breaks something. `RLock` not `Lock` because this
  re-enters. `model_copy` not a fresh instance because a rebuild drops fields.
- A magic value: what `5000.0` is.
- A constraint the code cannot state. An unclaimed config key is silently ignored. This
  test redirects `HOME` so the default file cannot exist.
- A port or Protocol contract: what an implementer must guarantee.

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

## Decisions

- When work requires choosing a convention rather than applying an existing one —
  how config is read, which error types are raised, how a dependency is reached,
  how an object is constructed — **ask before implementing**. Present the options
  with their consequences; do not pick one and proceed. This applies even when one
  option looks obviously better: the point is that the choice is recorded and owned,
  not that it is optimal.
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
