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
  again. Tests pin the registry drift jobs and `versions` unguarded, and
  `pr-steward-promote.yml` exists to act on a draft.
