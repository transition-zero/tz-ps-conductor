# CI

GitHub reads workflows only from `.github/workflows/` at the repo root, so each
subproject's workflow is scoped to it with the rules below. Each workflow's header says
what it does.

- **A subproject's workflow has a `paths:` filter** (`backend/**`), with that
  subproject's Markdown negated (`!backend/**/*.md`) so a docs-only change runs none of
  them. GitHub refuses `paths` beside `paths-ignore`, and a later entry wins, so the
  negation goes after the pattern it narrows.
- **`defaults.run.working-directory` names the subproject.** It does not reach `uses:`
  actions, whose paths stay repo-relative.
- **A path-filtered job is never a required check:** a PR that misses its filter would
  wait on it forever. Only the unfiltered `lint.yml` and `secret-scan.yml` can be
  required, so neither gets a filter.
- **`pull_request` has no `branches:` filter.** A stack merges rung by rung into the one
  below, so a filter on `main` would run CI on the bottom rung alone. `push` stays on
  `main`.
- **A new job that a pull request starts carries the draft guard**
  `if: github.event_name != 'pull_request' || !github.event.pull_request.draft || github.event.pull_request.base.ref == 'main'`,
  so a draft onto a feature branch runs nothing. `ready_for_review` must be in `types:`,
  as it is not a default type; without it a PR opened as a draft never runs the guard
  again. `pr-steward-promote.yml` exists to act on a draft.
- **A PR runs the backend's tests on Linux with the floor Python only.** Windows, macOS
  and the newer Pythons run nightly, and gate the nightly release (owner, 2026-10-26). A
  PR from this repository labelled `windows` or `macos` adds that leg. Every backend test
  job is defined once, in `backend-tests.yml`, which `backend.yml` and
  `nightly-release.yml` call; no workflow names a Python version, which comes from
  `versions`. Only a real nightly from `main` touches the `nightly-tests` issue, never a
  dry run.
- **A PR runs the PostgreSQL scenarios, the Calliope tests and each drift check only when
  it changes what they test** (owner, 2026-12-02). `backend/ci_scripts/ci_areas.py` holds
  the paths, and a `postgresql` or `calliope` label opts a PR in. A push to main runs
  everything, only the newest push runs, and a failure opens the `main-tests` issue and
  posts to Slack. The nightly runs every drift check before it releases.
- **The Calliope tests run in their own shard, on the Linux floor leg alone** (owner,
  2026-10-26). Every other job installs no Calliope and deselects them with
  `-m "not calliope"`; `backend/tests/test_shards.py` checks that the shards together
  run each test once.
- **The `memory` tests run nightly and the `mutation_kit` tests weekly, never on a PR**
  (owner, 2026-11-05). A test that bounds what an operation holds in memory takes the
  `memory` mark; only a caller of `backend-tests.yml` that passes `memory: true` runs them.
