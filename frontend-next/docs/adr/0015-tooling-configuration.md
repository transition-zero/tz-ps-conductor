# 0015 Tooling configuration

Status: accepted, recorded 2026-11-24 from the code as built

## The catalogue holds no line numbers

`lingui.config.ts` sets `lineNumbers: false`. With them, the catalogue would go stale
whenever code above a string moved, and `make lint` fails on a stale catalogue.

## Vite reads `.env*` itself

`.env*` files are not in `process.env` while `vite.config.ts` is evaluated. The config
reads them with `loadEnv`. Otherwise a `VITE_` variable would work from the shell and
be silently ignored from a file.

`loadEnv` is imported from `vite`: `vitest/config` re-exports its type but not the
value.

## The end-to-end backend

`playwright.config.ts` starts the backend with two settings:

- `uv run --no-sync`. A syncing `uv run` strips the `dev` group, and `pre-commit` with
  it, from the main checkout's virtual environment.
- `TZ_PS_CONDUCTOR_SEED=0`. The server writes a demo project into an empty storage
  root, and every test starts from no projects.
