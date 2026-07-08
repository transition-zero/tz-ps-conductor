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

## Pre-commit

There is **one** pre-commit config, at the repo root (`.pre-commit-config.yaml`) —
git allows a single pre-commit hook per repo and always runs it from the repo
root, so the config must live there, not in a subproject. Language-specific hooks
are scoped with `files: ^backend/…` and `cd` into their subproject so `uv run`
resolves the right project. `make -C backend lint` points pre-commit at this root
config via `--config`.

## Conventions

- Keep cross-cutting changes (shared `.gitignore`, root CI, repo docs) at the root;
  keep stack-specific changes inside `backend/` or `frontend/`.
- Branch off `main`; open PRs against `main`.
