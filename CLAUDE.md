# TZ Power System Composer

Monorepo containing the frontend and backend for the TZ Power System Composer.

## Layout

```
tz-ps-composer/
  backend/       # Python service (uv + hatchling). See backend/CLAUDE.md.
  frontend/      # Web frontend (JS/TS). Tooling TBD.
  .github/
    workflows/   # CI lives here — see below.
  .gitignore     # single shared ignore file for the whole repo
```

Each subproject has its own `CLAUDE.md` with stack-specific guidance; this file
covers only what spans both.

## CI

GitHub Actions requires all workflows to live in `.github/workflows/` at the repo
root — a `.github/` inside `backend/` or `frontend/` is ignored. Workflows are
therefore scoped per subproject with:

- a `paths:` filter (e.g. `backend/**`) so a change to one side does not run the
  other's pipeline, and
- `defaults.run.working-directory` set to the subproject, so `run` steps execute
  in the right directory. This does **not** apply to `uses:` actions, whose paths
  stay repo-relative.

Caveat: because of the `paths:` filter, do not mark these jobs as *required*
status checks as-is — a PR touching only the other subproject would leave the
required check pending forever.

Every workflow action must be pinned to a full commit SHA (with a `# vX` comment)
— never a tag or `@main`. This is enforced by `ci_scripts/check_action_pins.sh`,
which runs as a pre-commit hook and in the `Lint Actions` workflow. Dependabot
bumps the SHAs and their comments.

### Backend matrix

Lint runs once, on the newest supported Python and on Ubuntu only: `make lint`
drives pre-commit, whose hooks are all bash. Tests run the full cross-product of
`ubuntu-latest` / `windows-latest` / `macos-latest` (Apple Silicon) × Python
3.11 / 3.12 / 3.13. The test job calls `uv run pytest --cov` rather than
`make coverage` because GNU make is not on PATH on the Windows runner image.

Every job syncs with `uv sync --locked`, so a `uv.lock` that has drifted from
`pyproject.toml` fails the build instead of being silently re-resolved.

`.gitattributes` normalises the working tree to LF; without it the Windows
runner checks out CRLF.

## Pre-commit

There is **one** pre-commit config, at the repo root (`.pre-commit-config.yaml`) —
git allows a single pre-commit hook per repo and always runs it from the repo
root, so the config must live there, not in a subproject. Language-specific hooks
are scoped with `files: ^backend/…` and `cd` into their subproject so `uv run`
resolves the right project. `make -C backend lint` points pre-commit at this root
config via `--config`.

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

## Git workflow

- Once tests/lint pass for a completed piece of work, stage the relevant files,
  propose a commit message, and show the diff — don't leave finished work
  uncommitted by default.
- For any risky or hard-to-reverse git operation (`reset`, `rebase`, force-push,
  discarding changes), if the desired end state isn't fully specified, ask before
  acting rather than guessing at scope.
