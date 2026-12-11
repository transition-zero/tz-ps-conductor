# CI

GitHub reads workflows only from `.github/workflows/` at the repo root, so each
subproject's workflow is scoped to it with the rules below. Each workflow's header says
what it does.

- **The workflow that runs a subproject's suite on main has a `push: paths:` filter**
  (`backend/**`), with that subproject's Markdown negated (`!backend/**/*.md`) so a
  docs-only change runs none of them. GitHub refuses `paths` beside `paths-ignore`, and a
  later entry wins, so the negation goes after the pattern it narrows.
  `backend/ci_scripts/ci_changes.py` reads the same list, from the file its `RULES` names,
  to choose a PR's suites, and understands only `*`, `**` and a leading `!` (owner,
  2026-12-01).
- **`defaults.run.working-directory` names the subproject.** It does not reach `uses:`
  actions, whose paths stay repo-relative.
- **A test suite reaches a PR only through `ci.yml`,** whose `tests` job is the one
  required test check (owner, 2026-12-01). A suite workflow has `workflow_call`, never
  `pull_request`; a new suite gets a job in `ci.yml`, an entry in `ci_changes.py`'s
  `SUITES`, and a place in `tests`' `needs`, from which the gate reads every suite.
  GitHub counts a skipped required check as passed, so no `ci.yml` run may skip a needed
  suite, `labeled` runs included. Beside `tests`, only the unfiltered `lint.yml`,
  `secret-scan.yml` and `dco.yml` can be required.
- **A suite, and every workflow it calls, asks for at most `contents: read`.** `ci.yml`
  grants no more, and GitHub refuses the whole call, before any job's `if:`, when a
  called job asks for more. A job that needs more on main goes in a push-only caller
  that holds the suite's `push` trigger, as `backend-main.yml` holds `backend.yml`'s, and
  `ci_changes.py`'s `RULES` then names that caller. A suite with no such job has `push`
  itself. A PR job that needs more, such as the maintainability report, gets its own
  `pull_request` workflow outside `tests`.
- **`pull_request` has no `branches:` filter.** A stack merges rung by rung into the one
  below, so a filter on `main` would run CI on the bottom rung alone. `push` stays on
  `main`.
- **A new job that a pull request starts carries the draft guard**
  `if: github.event_name != 'pull_request' || !github.event.pull_request.draft || github.event.pull_request.base.ref == 'main'`,
  so a draft onto a feature branch runs nothing. A called suite sees the caller's
  `pull_request` event, so the guard works there unchanged. `ready_for_review` must be in
  `types:`, as it is not a default type; without it a PR opened as a draft never runs the
  guard again.
- **A PR runs the backend's tests on Linux with the floor Python only.** Windows, macOS
  and the newer Pythons run nightly, and gate the nightly release (owner, 2026-10-26). A
  PR from this repository labelled `windows` or `macos` adds that leg, beside the Linux
  one. Every backend test job a pull request can run is defined once, in
  `backend-tests.yml`, which `backend.yml`, `nightly-release.yml` and `release.yml` call;
  no workflow names a Python version, which comes from `versions`. Only a real nightly
  from `main` touches the `nightly-tests` issue, never a dry run. The bullet on the tests
  that read a storage root the last published release filled holds the one exception to
  the single definition, a leg no pull request may run.
- **A PR runs the PostgreSQL scenarios, the Calliope tests and each drift check only when
  it changes what they test** (owner, 2026-12-02). `backend/ci_scripts/ci_areas.py` holds
  the paths, and a `postgresql` or `calliope` label opts a PR in. A push to main runs
  everything, only the newest push runs, and a failure opens the `main-tests` issue and
  posts to Slack. The nightly and a release run every drift check before they build.
- **The Calliope tests run in their own shard, on the Linux floor leg alone** (owner,
  2026-10-26). Every other job installs no Calliope and deselects them with
  `-m "not calliope"`; `backend/tests/test_shards.py` checks that the shards together
  run each test once.
- **The `memory` tests run nightly, and before a release, and the `mutation_kit` tests
  weekly, never on a PR** (owner, 2026-11-05). A test that bounds what an operation holds
  in memory takes the `memory` mark; only a caller of `backend-tests.yml` that passes
  `memory: true` runs them.
- **The tests that read a storage root the last published release filled run nightly, in a
  leg the nightly release does not wait on, and before a release, which waits on them**
  (owner, 2026-12-03 and 2026-12-08). They are the one backend test job outside
  `backend-tests.yml`: they install a published release's wheel, which costs minutes and
  reaches the network, so no pull request may run them, and their own workflow
  `backend-reads-the-last-release-data.yml` cannot be turned on by a caller of the shared
  one. Filling the root runs the release's own code, so the nightly's `build` leaves this
  leg out of its `needs` and a night that cannot fill a root still releases; the tracking
  issue and the Slack alert report the leg either way. `backend/tests/test_shards.py`
  fails when a third workflow calls it, or when the nightly's `build` waits on it.
- **No run of `release.yml` publishes a release or a pre-release unless every test leg
  passed on that commit, in that run** (owner, 2026-12-08). Its `build` needs the drift
  checks, the nightly's backend legs, the leg above and the frontend suites
  (`frontend.yml`, `frontend-sdk.yml`, `e2e.yml`), and no input skips them; a dry run
  runs the same legs. Checks on `main` do not stand in for them: they are path-filtered,
  a newer push cancels them, and on `main` Windows, macOS and the newer Pythons run only
  in the nightly. The nightly's `build` needs the same legs, the frontend suites
  included, but for the leg above, and its macOS leg also waits on the self-hosted Mac
  check, so a frontend break fails a night before it blocks a release. The nightly's
  `build` waits on one leg a release does not: the formula query gate, which stops a night
  when a read is at least ten times slower than its reference (owner, 2026-12-08). A
  release waits on no benchmark, because that leg holds the one self-hosted Mac for hours.
  `backend/tests/test_release_workflow.py` fails when the two `build` jobs need other
  legs, a shared leg differs, or the nightly's tracking issue or Slack alert leaves a leg
  out.
- **A Python tool a workflow runs is pinned** (owner, 2026-12-09): a dependency of
  `backend/pyproject.toml`'s `dev` group, run with `uv run` through a `make` target, as
  `twine` is for `make -C backend release-metadata-check`, so `uv.lock` pins it; or, when
  it must be on PATH, `uv tool install <name>==<version>`, as `desktop.yml` installs
  `py-spy`. No workflow runs one with `uvx` or `uv run --with`, whose version nothing
  holds.
