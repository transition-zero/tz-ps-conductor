# Conductor

**A `CLAUDE.md` holds only a rule, trap or constraint that no code, test, docstring,
comment or config file in the repo states.** A design goes in `docs/specs/`. A contract
goes in the docstring of the code it governs. A rule goes in a directory's own
`CLAUDE.md`, which Claude Code loads only when a file there is read, only when nothing
outside that directory can break it; the parent file then names it in one index line,
as Layout does below.

## Layout

```
tz-ps-composer/
  backend/       # Python service (uv + hatchling). See backend/CLAUDE.md: its rules.
  frontend/      # React SPA (pnpm + Vite). See frontend/CLAUDE.md: its rules.
  frontend-sdk/  # the API SDK and expression language both frontends depend on (pnpm +
                 # Orval + antlr-ng). See frontend-sdk/CLAUDE.md: how it is generated
                 # and refreshed.
  frontend-next/  # the redesign (React SPA, pnpm + Vite). See frontend-next/CLAUDE.md: its rules.
  desktop/       # Electron shell that runs the backend (pnpm). See desktop/CLAUDE.md:
                 # its traps and dependency rule.
  contracts/     # the published OpenAPI contract; backend CI checks itself against it,
                 # and frontend-sdk generates the client from it
  docs/          # specs/ (committed designs) and examples/ (notebooks)
  deploy/        # the image's config file for each DATABASE, and entrypoint.sh
  Dockerfile     # the full-stack image: frontend, release wheel, slim runtime
  ci_scripts/    # repo-wide hook scripts (check_action_pins.sh, trufflehog.sh)
  scripts/       # repo-wide developer scripts a root make target calls; each has a test
                 # in backend/tests that puts a fake command on PATH
  .github/       # workflows/. See .github/CLAUDE.md: the rules every workflow follows.
  .gitignore     # single shared ignore file for the whole repo
```

A subproject with its own stack gets its own `CLAUDE.md` and `Makefile`. This file covers
only what spans them. The root `Makefile` holds only targets that span the subprojects,
and delegates to them; a target for one stack goes in that stack's `Makefile`.

## Pre-commit

**Install the hook only from the main checkout; every worktree runs it from that
checkout's `backend/.venv`.** A sync there that leaves out the `dev` group of
`backend/pyproject.toml` removes `pre-commit`, and every commit in every worktree then
fails with "No module named pre_commit". Three syncs do that: `--no-dev`,
`--only-group`, and `--package <member>`. `make -C backend serve` and the root `make
dev` run the first and the last, in `backend/scripts/serve.sh`. `make install` or `make
-C backend install` run in a worktree repoints the hook at that worktree's venv
instead, and removing that worktree can then block commits in every checkout. Run
`make -C backend install` in the main checkout to put it back. Do not judge a commit by
filtering its output for `Failed` alone; check that the commit exists.

**In a worktree, install with `uv sync --all-packages --all-extras` in `backend/`, then
`make -C <dir> install` for `frontend-sdk`, `frontend`, `frontend-next` and `desktop`.**

## Secrets

- **Never commit real credentials.** The header of `.trufflehogignore` says how to
  suppress a scan's finding that is not a secret.
- **A real credential a scan flags is compromised.** Rotate or revoke it, then remove it.
  Deleting the line is not enough once it is in history, and a pushed one has reached
  GitHub.

## Conventions

- **A change must pass `make check` at the root.**
- Keep cross-cutting changes (shared `.gitignore`, root CI, repo docs) at the root;
  keep stack-specific changes inside `backend/`, `frontend/` or `desktop/`.
- Branch off `main`; open PRs against `main`.
- **Move a stack's rungs with `/tz-skills:stack`**, which says which rungs are rebased
  and which take their parent by merge.
- **Resolve a stack's conflicts yourself, and keep both sides.** The parent's side often
  carries a review fix the child never saw. Never settle a conflict with `-X theirs` or
  `-X ours`. Do not stop to ask unless both sides changed the same logic and keeping
  both loses behaviour.
- **Bring `main` into a PR under review by merging, not rebasing.** A rebase rewrites
  the reviewed commits and detaches resolved threads.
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
  CodeRabbit review, green CI and no open threads, then move the next rung with
  `/tz-skills:stack`. Work the stack as one queue until every rung is merged.
- **A broken intermediate revision in a stack is the author's call, not a reviewer's.**
  A reviewer will say that a rung which cannot import or type-check is unsafe whatever a
  descendant does. Do not act on that class of comment. The slicing of a stack belongs to
  the person who sliced it, and a later rung repairing a consumer is the design, not an
  oversight.
- **Fix a vulnerable transitive npm package no parent update fixes with an override in
  that workspace's `pnpm-workspace.yaml`** (`frontend/` and `desktop/` each have one),
  scoped to the vulnerable range only, with a comment beside it saying why and when to
  remove it. Remove it once every parent's own range allows the fixed version (owner,
  2026-11-08).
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
repeat the types, no raises or `@throws` for an error the code does not guard, no
history. This holds for JSDoc as for Python docstrings.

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

`/tz-skills:epic` runs the process. **Create no sub-issues until the owner approves the
epic.**

## Capabilities

The frontend learns what the server can do from `GET /api/capabilities`, never from the
shape of another response or from the config.

- **A capability is named for what the user can do** (`network_history`), not for the
  adapter behind it.
- **Each is `{is_available, reason, detail}`. A capability may also carry the list of
  choices it offers,** as `network_files` carries `formats`. `reason` is a fixed slug the
  frontend matches on, as it matches a problem's `type`, and a new reason is a contract
  change.
  `detail` is a sentence a page may show, chiefly as the remedy, and may be reworded; the
  page writes its own context around it.
- **The capability types live in `backend/src/tz_ps_conductor/capabilities.py`,** not in
  `tz_ps_models`: they describe the server, not the domain.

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

### Solver runtimes

A solver runtime is the program a solver starts, outside Composer's process, to do a
solve (`GLOSSARY.md`). Sienna's Julia project is the first. The Sienna design
(`docs/specs/2026-10-20-sienna-framework-design.md`) holds the protocol.

- **A solver runtime runs as a subprocess, everywhere.** The solver starts it inside the
  solve process that runs the solver, in that process's group on POSIX and its job object
  on Windows, on a laptop, in CI and in the image, and talks to it only through files in a
  run directory and its exit status. The solve process ends the runtime with itself. It
  never runs in Composer's process, so there is no juliacall: a crash in the runtime must
  not take the worker down. Nothing starts it with `docker run` or as a sidecar, because
  Cloud Run gives a container no Docker socket.
  `tz-ps-composer provision <framework>` installs it under
  `~/tz-ps-composer/runtimes/<framework>/`, and a `julia` on PATH with the project
  instantiated also counts as provisioned. A run never provisions. The image bakes the
  runtime in.
- **The licence boundary is that process boundary.** Composer is Apache-2.0. Composer never
  imports or links runtime code, and the import-linter contracts enforce that. A runtime
  whose licence allows it may live in `backend/runtimes/<framework>/`. A runtime whose
  licence is incompatible with Apache-2.0, such as GenX.jl's GPL-2.0, lives in its own
  repository and reaches the image as a built artefact. Whether a GPL runtime baked into an
  image is aggregation is open with counsel; record the answer here before such a runtime is
  baked in.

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
