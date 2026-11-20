# Adopt four-layer acceptance tests (ATDD) in the backend suite

Owner: @jed72

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-29-four-layer-acceptance-tests-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

Background: the assessment "Adopting four-layer acceptance tests in tz-ps-composer" (27 October 2026), and the `/atdd` skill in tz-ai-toolkit (`claude/shared/skills/atdd/`), which TZ engineers get through `sync.sh`. Each decision's recommendation is the answer the owner gave in the design review on 29 October 2026; the owner records it by answering on this issue. Counts and line references are as at `d4e425001` on `main`.

Put the backend acceptance suite into the four layers the `/atdd` skill describes: executable specification, DSL, protocol driver and system under test. A scenario then states what Composer does for a modeller, in the modeller's words, and runs against a real `tz-ps-composer serve` process. Status codes, URL paths, JSON bodies and problem slugs move out of the scenarios into drivers and a separate contract suite.

In scope:

- the support code the skill needs before any scenario is written that is not yet on `main` (see "What is already built");
- one pilot feature converted end to end under both drivers, with the measurements that gate the rest;
- the repo rules and Makefile targets, so that new and changed features are written in the new style from the pilot onward;
- a solver harness the deployed server loads from its own config, replacing dependency overrides;
- conversion of the remaining backend features, about five feature files per sub-issue, gated on the pilot.

Out of scope:

- unit tests, including `libs/*/tests/`; they stay plain pytest and their number does not fall;
- the desktop Playwright suite (`desktop/tests`), which tests the desktop shell against a fake backend and is a component suite, not an acceptance suite;
- the web driver and the frontend Playwright journeys; the last sub-issue records the decision and stops there;
- the owner's Compass tooling (`.compass/`, `governance/`); it is personal, not the team's, and nothing here depends on it;
- rewriting the whole backend suite in one go.

### What is already built

The snapshot weightings epic (#1526) built part of this epic's support code in #1528, to this design (its decision 8), and wrote its own features in the new layout. On `main` now:

- `tests/acceptance/support/alias.py` (the alias helper and `optional`) and `support/server.py`, which starts one `serve` per worker with `COVERAGE_PROCESS_START` set (`server.py:135`);
- `drivers/factory.py` reading `ACCEPTANCE_PROTOCOL`, and `NetworkDriver`, `ImportDriver` and `RunDriver` in `drivers/interfaces.py`, each implemented in `http/` and `python_api/`;
- the `dsl` fixture, and the `python_only`, `http_only` and `own_server` markers (`backend/pyproject.toml:117-119`) with the skip hook in `tests/acceptance/conftest.py`;
- `dsl/root.py`, `project.py`, `network.py`, `import_.py`, `run.py` and `templates.py` (the weighting templates);
- 8 feature files in `tests/acceptance/features/`, and `tests/contract/` with 3 modules;
- `parallel = true` in `[tool.coverage.run]` (`backend/pyproject.toml:476`);
- CI: `bdd-git-sqlite` runs `tests/acceptance` under `http` with `--cov`, which combines the servers' coverage, and `bdd-python` runs it under `python` (`.github/workflows/backend-tests.yml:105-176`); `make test-bdd` runs both suites (`backend/Makefile:34-39`);
- `backend/CLAUDE.md:148-160` already says a scenario in `tests/acceptance/` names no route, status code, media type, JSON body or problem slug, and that such checks are plain pytest under `tests/contract/`.

### Features the Sienna epic adds

The open Sienna stack (#984, PRs #1156-#1165) adds 9 feature files that are not on `main`: `attachments`, `network_resolution`, `run_cancellation`, `solve_preflight`, `sienna_components`, `sienna_file_import`, `sienna_file_write`, `sienna_solve` and `sienna_validation`. The sub-issues below list each in the group it belongs to, marked "(with #984)". A group converts it only if #984 has merged when the group is built; otherwise sub-issue 24 converts it.

### What the suite looks like

This is the suite as it would have been had `/atdd` been used from the start. Every sub-issue moves the repository towards it.

```
backend/tests/
  acceptance/
    features/     business-language .feature files
    steps/        pytest-bdd bindings: one DSL call per step and nothing else
    dsl/          root.py, project.py, network.py, component.py, series.py, run.py, import_.py, framework.py, templates.py
    drivers/      interfaces.py (one Protocol per DSL part), http/, python_api/, factory.py
    support/      alias.py, server.py
    conftest.py   the dsl fixture, the protocol skips, the markers
  contract/       status codes, media types, problem slugs, ETags, CORS (plain pytest, httpx)
  component/      runner, run store and object store behaviour (plain pytest, in-process)
```

The layers, in Composer's terms:

1. **Executable specification.** A scenario in `acceptance/features/`. Its actor is the modeller (`GLOSSARY.md`, "People"). Its first `Given` creates the scenario's own project, which is Composer's partition (the skill's "account, workspace or tenant"). It names no route, status code, JSON body or storage adapter. Each line is one DSL call. Three tags mark exceptions: `@own_server` (needs an empty warehouse), `@http_only`, `@python_only`.
2. **DSL.** Python modules under `acceptance/dsl/`, one per domain part, reached through a root such as `dsl.project`, `dsl.component`, `dsl.run`. Set-up methods are `has_x`, actions are business verbs (`rename`, `submit`, `restore`), checks are `confirm_x`. The DSL aliases identifiers, fills in defaults, holds the named network templates (`dispatch`, `expansion`, `coupled`, with their expected objectives), holds no `assert` and reads no payload. Each scenario gets a new DSL instance from a function-scoped `dsl` fixture.
3. **Protocol driver.** `drivers/interfaces.py` declares one `Protocol` per DSL part (`ProjectDriver`, `NetworkDriver`, `ComponentDriver`, `SeriesDriver`, `RunDriver`, `ImportDriver`, `FrameworkDriver`); `http/` and `python_api/` implement them; `factory.py` builds a `Drivers` record from `ACCEPTANCE_PROTOCOL=http|python` at start-up. The driver holds every check, fails with a plain exception whose message shows the expected and found values, and waits by polling with a deadline.
4. **System under test.** For `http`, one `tz-ps-composer serve` process per pytest-xdist worker, started the way `frontend/e2e/support/server.ts:82-85` starts it, on its own warehouse, under coverage's subprocess support. For `python`, the `tz_ps_composer` package (`Project`, `Network`, `ComponentHandle`) on a warehouse the fixture provisions per worker. Only third parties are stubbed, through the server's own configuration: the solver, through the solver harness, and the clock. The warehouse, object store and run store stay real.

Isolation comes from aliasing rather than from a new warehouse per scenario. `alias("acme")` returns `acme-<run id>-<worker>-<counter>`, the same value for the rest of that scenario, so scenarios run in parallel and a scenario runs twice in a row without meeting its own data. Nothing cleans up after a scenario.

The example from the assessment, `component_renames.feature`, before and after:

```gherkin
# Before (backend/tests/features/component_renames.feature:10-24)
Given a running API against an empty warehouse
And project "acme" holds network "baseline" with the dispatch components
When "buses/zone_1" of "acme"/"baseline" is patched with {"name": "north"}
Then the API answers 200
When "generators/gas" of "acme"/"baseline" is read
Then the component carries "bus" as "north"
When "buses/zone_1" of "acme"/"baseline" is read
Then the API answers 404
And the problem is a "component-not-found"

# After
Given a project with the dispatch network
When the modeller renames bus "zone_1" to "north"
Then generator "gas" is connected to bus "north"
And bus "zone_1" is no longer in the network
```

The HTTP driver sends the PATCH and checks the 200; the 404 and `component-not-found` slug are checked once in `contract/`. The status-code lines do not disappear from the repository; they move to the one layer that owns them.

## Why this is not trivial

- **The old suite still writes HTTP detail into its scenarios.** `backend/CLAUDE.md:158-160` says an HTTP scenario in `tests/features/` names the status code, media type and problem slug it expects. 909 scenario lines read `the API answers <code>` and 611 hold a `{`. The rule for `tests/features/` goes only when the last feature leaves it.
- **There is no DSL and no driver for the old suite; the step modules are both.** 87 step modules under `backend/tests/steps/` hold 1,490 `assert` statements. `steps/api_client.py:101-111` builds the app in-process with `build_app()` and `TestClient`, so the old suite does not test the deployed `serve` process. All step modules share one namespace through the 86 star-imports in `tests/test_features.py`, so a wording defined twice silently overwrites another.
- **Steps reach past the API.** 25 step modules import `build_run_store`, `get_config`, `InMemoryObjectStore` or use `monkeypatch.setattr`; `steps/run_cancellations.py:74-79` builds a runner on the run store directly. Four modules replace dependencies through `app.dependency_overrides`: `steps/api_client.py:110`, `steps/api_problem_documents.py:696`, `steps/component_batches.py:70` and `steps/component_batches_with_series.py:143`. 39 scenario lines stub the solver with "whose solver reports". A stub for a third party is allowed, but it must come from the deployed server's configuration, and scenarios that need internal state are component tests.
- **Isolation in the old suite is a new warehouse per scenario.** 488 scenario lines read `Given a running API against an empty warehouse`. Identifiers are literals (`"acme"`, `"baseline"`), so the suite cannot run one scenario twice against one server. The frontend journeys are closer: one server per worker and `uniqueName` (`frontend/e2e/support/seed.ts:31`), but `uniqueName` derives from `testId`, which is the same on every run.
- **Fixed waits exist.** `backend/CLAUDE.md` requires waits through `tests/support/waits.py` and forbids proving that something did not happen by waiting it out. Three waits in the step modules do not poll: `steps/api_lifecycle.py:477` waits for the clock to pass a whole second, and `steps/run_cancellations.py:259` and `:265` sleep `_NO_START_SECONDS` before checking that nothing happened.
- **One solver serves each framework, and no setting chooses it.** Solvers register through the `tz_ps_runner.solvers` entry point, and `SolverRegistry` keeps the first one it adds for each framework (`libs/tz_ps_runner/src/tz_ps_runner/registry.py:38-51`). `build_solvers` wraps each solver it discovers with a `SolverAdapter`, today `LocalProcessSolver`, which runs the solve in a process of its own (`src/tz_ps_composer/dependencies.py:413-423`). A stub for the solver has to arrive through that adapter and the server's own config to count as the deployed server's configuration.
- **Runtime is only partly known.** The journeys design (`docs/specs/2026-10-07-end-to-end-journeys-design.md:41`) says a server takes about 2.4 s to become ready. CI now prints `--durations=30` for the 8 acceptance features under both drivers, but none of them converts an old feature, so the cost of a converted scenario has not been timed. The old suite takes about half an hour on Linux and most of an hour on Windows, in 4 shards (`.github/workflows/backend-tests.yml:116-119`).

## Decisions

### 1. Where the HTTP contract is checked — **Decided**

- **Option A: in the driver and a `contract/` suite.** Scenarios state outcomes ("the rename is refused because the name is taken"); the HTTP driver checks the happy-path code; `contract/` pins each route's codes, media types, problem slugs, ETags and CORS as handwritten pytest over httpx against the running server, one module per route family. `api_contract_conformance` keeps checking the OpenAPI shape. Reverses `backend/CLAUDE.md:158-160`.
- **Option B: keep status codes in the scenarios.** No rule change, but layer 1 keeps HTTP detail and the skill's first checklist item fails on 909 lines.

**Recommendation:** A, handwritten rather than generated from `core-api.yaml`, because the error conditions need domain state a generator cannot invent.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-06.

### 2. The system under test for the `http` driver — **Decided**

- **Option A: a `tz-ps-composer serve` subprocess, one per xdist worker**, with coverage's subprocess support (`COVERAGE_PROCESS_START` in the server's environment, `parallel = true` in `[tool.coverage.run]`, `coverage combine` in CI). Tests the deployed process.
- **Option B: `TestClient` in-process behind the driver.** Keeps dependency overrides reachable, which is what lets steps stub internal services.

**Recommendation:** A.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-06.

### 3. Scenario isolation — **Decided**

- **Option A: aliased projects on a shared per-worker warehouse.** Each scenario creates its own project under an aliased name; listing scenarios filter to it; the few that need an empty warehouse (the unassigned project, "no networks exist") carry `@own_server` and get a fresh server. The alias is `<name>-<run id>-<worker>-<counter>`: the run ID is pytest-xdist's `testrunuid`, which every worker of a run shares, and a run without xdist makes its own; the counter is per worker, so no lock is needed.
- **Option B: a new server and warehouse per scenario.** About 40 minutes of start-up across 1,148 scenarios before parallelism.

**Recommendation:** A. The pilot reports how many scenarios need `@own_server`.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-06.

### 4. How the solver is stubbed — **Decided**

A second solver registered for pypsa cannot replace the real one: the registry keeps the first solver it adds for each framework, and nothing chooses the order of the entry points. `tz_ps_composer` may not import `tz_ps_testing`, which is the top layer (`backend/pyproject.toml:300-320`). About 8 feature files stub the solver today, for one of two reasons:

- a made-up result, such as `whose solver reports generator "gas" with a p of "7"`;
- controlled timing or failure, such as `run_logs.feature`, which reads a run's log while the run is still running.

- **Option A: a solver harness in `libs/tz_ps_testing`, installed through a `SolverAdapter`.**
  - The harness is a `Solver` that wraps `LocalProcessSolver` and passes each call through unless the run's instructions say otherwise. A scripted run starts no solve process.
  - It also forwards `SolveOptionsBuilder` and `MeasuresWriter`, because the runner and the measures backfill find them with `isinstance` (`libs/tz_ps_runner/src/tz_ps_runner/runner.py:158`, `src/tz_ps_composer/measures_backfill.py:112`).
  - `tz_ps_testing` announces it through a new `tz_ps_composer.solver_adapters` entry-point group, as it announces its workflow steps (`libs/tz_ps_testing/pyproject.toml:36-39`). `build_solvers` applies each announced adapter after `LocalProcessSolver`.
  - The harness acts only when the server's config holds a `solver_harness` section that names a control directory, claimed by a `Config` class in `tz_ps_testing`. Without it, the harness passes every call through.
  - The driver writes the instruction for the next run into that directory before it submits the run: a result to report, an error to raise, or log lines to write before it waits for the next instruction. The queue can start a solve before the submit returns, so an instruction written after the submit can be too late. The harness renames the instruction to the run's ID when it meets the run, so a retry of that run finds it again. This needs each server to run one scenario at a time, as each xdist worker's server does, and each run a scenario submits to reach the harness before the scenario ends. Every scenario that submits a run waits for it to end, so its run has claimed its instruction, or met none, before the next scenario writes one.
  - The image installs only the release wheel (`Dockerfile:63-67`), so the harness never ships.
- **Option B: as A, but an environment variable names the control directory** in place of a config section: one more variable beside `TZ_PS_COMPOSER_CONFIG`.
- **Option C: real HiGHS solves only.** Scenarios state results from templates whose references `make template-references-check` solves. Timing and failure scenarios move to `tests/component/` under Decision 5.

`dependency_overrides` is not an option, because Decision 2 runs the server in its own process.

**Recommendation:** A. It uses the adapter that production already applies and the config sections every package already reads, so the production change is one entry-point read in `build_solvers`. Pass-through by default keeps a real HiGHS solve in every scenario that does not ask for a stub.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-16. The instruction is bound to the next run, not to a run ID the driver knows in advance, as #2159 found it must be: decided by @jed72 on 2026-11-17.

### 5. Scenarios that read internal state — **Decided**

- **Option A: plain pytest under `tests/component/`**, building the runner, run store and object store in-process with the `tz_ps_*` packages, never starting a server or sending HTTP.
- **Option B: keep them as Gherkin with an internal driver** the factory never selects for the acceptance run.
- **Option C: rewrite each so the check is made through the API**, and drop any that cannot be.

**Recommendation:** C first, A for the remainder. Most "the run store holds a job in state X" checks have an API view of the same fact; where none exists the check is about the runner, not the modeller.

**Decided:** C then A. A scenario stays in the acceptance suite only if every driver can answer it through the public interface it uses: HTTP routes for `http`, the published library for `python`. Each one that can is rewritten so it does; the rest, such as "the object store holds no staged object", move to `tests/component/`. The scenarios whose runs wait in the queue hold the runner back, so Decision 4 settles them. Decided by @jed72 on 2026-11-16.

### 6. Scenario binding — **Decided**

- **Option A: keep pytest-bdd.** Feature files stay the artefact reviewers read and `make test-bdd` prints; each step function is exactly one DSL call. Tags become markers registered in `[tool.pytest.ini_options]`; a `conftest.py` hook skips `@python_only` under `http` and `@http_only` under `python`, with the reason in the report, so a plain `pytest tests/acceptance` is always right.
- **Option B: plain pytest functions calling the DSL**, feature files as documentation only.

**Recommendation:** A.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-06.

### 7. The Python driver — **Decided**

- **Option A: every scenario runs under both drivers** unless tagged `@http_only` (CORS, ETags, capabilities, update checks) or `@python_only` (fluent chaining, typed access). Both drivers run on every PR, in `bdd-git-sqlite` and `bdd-python`; PostgreSQL and Windows run `http` only.
- **Option B: only today's library-level features run under `python`.**
- **Option C: `http` only in this epic.**

**Recommendation:** A, until the pilot's timings say otherwise.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-06.

### 8. Whether to convert the existing features — **Decided**

The pilot (sub-issue 2) reports four numbers. Conversion (sub-issues 5 to 24) starts only if all four pass:

- the converted feature passes with `-n logical` and when the suite runs twice in a row on one warehouse (`make test-bdd-repeat`);
- the projected runtime of the full suite, from the pilot's per-scenario time, is acceptable to the owner, including the Windows shards;
- the pilot's statement coverage through the instrumented server is not below its coverage today;
- a sample API change, renaming the `name` field of the component PATCH body on a throwaway branch, touches fewer files in the new suite than in the current one.

If any fails, the epic closes after sub-issue 4 with the new style for new features only, the fixed sleeps removed and the rule in `backend/CLAUDE.md` changed.

**Recommendation:** gate as written.

**Decided:** the gate as written. The owner judges the projected runtime from the pilot's numbers. Decided by @jed72 on 2026-11-16.

### 9. The CI matrix after conversion — **Decided**

- **Option A: PostgreSQL and Windows keep running the acceptance suite**, the server fixture taking its warehouse from the existing `--versioned-warehouse` option, sharding kept.
- **Option B: Windows runs unit and contract suites only.**

**Recommendation:** A as the default, confirmed by the pilot's Windows timing, since a `serve` process starts at the per-process cost that already makes git slow there.

**Decided:** A, as recommended. The pilot reports its Windows timing to the owner. Decided by @jed72 on 2026-11-16.

### 10. Sub-issue size — **Decided**

- **Option A: one sub-issue per area**, split by `/epic build` into stacked rungs.
- **Option B: one per feature file**, about 96, or 105 with #984.
- **Option C: about five feature files per sub-issue**, grouped so that one PR owns each DSL part it introduces.

**Recommendation:** C.

**Decided:** C, as recommended. Decided by @jed72 on 2026-11-16.

### 11. Review of the skill's stage stops — **Decided**

- **Option A: the pilot stops at each of the three stages for the owner's review** as comments on the draft PR; after the pilot a bot runs all three stages, committing each stage separately, and the owner reviews the PR.
- **Option B: every sub-issue stops at Stage 1.**

**Recommendation:** A. The first commit of each PR is the Stage 1 artefact (scenarios, DSL, interface), so a reviewer sees the scenarios before the driver code.

**Decided:** A, as recommended. Decided by @jed72 on 2026-11-16.

### 12. The rules and the name — **Decided**

- The rewritten BDD section of `backend/CLAUDE.md` states the four layers, the naming, the tags, the three stage stops and the model's source in full, and mentions `/atdd` as a TZ convenience that applies the same rules. The repository is going public and a contributor outside TZ has no toolkit, so the rules stand alone; nothing is vendored.
- "BDD" stays the name of the suite, its Makefile targets and its CI jobs. The change is how the suite is layered, not what it is.
- The actor in a scenario is **the modeller**, added to `GLOSSARY.md` under a new "People" heading (_Avoid_: user, client, caller).
- No governance document changes; `governance/` belongs to the owner's Compass tooling.

**Recommendation:** as listed.

**Decided:** as recommended. Decided by @jed72 on 2026-11-16.

### 13. The web driver — **Decided**

- **Option A: playwright-python under the Python DSL**, so browser journeys run the same specifications.
- **Option B: keep the TypeScript journeys as a separate suite** with their own specification and DSL layers in TypeScript.

**Recommendation:** decide last, in sub-issue 25, from the converted DSL's method count and the dependency cost of each option. No work beyond recording the decision.

**Decided:** deferred to sub-issue 25, which chooses from the converted DSL's method count and the dependency cost of each option. Decided by @jed72 on 2026-11-16.

#### Evidence for Decision 13

Sub-issue 25 gathered this evidence for the owner to choose between A and B. The choice between them is still open. Counts are as at `1efc94c18`, the head of #2389, where the converted suite is complete. No driver was built.

**Fewer than half the journeys state an outcome that a shared specification could hold.** `frontend/e2e` has 12 spec files with 87 `test(...)` declarations; loops make them 95 tests. Each journey is one of two kinds:

- **shared:** its outcome is a fact the `http` or `python` driver can also check, such as a renamed project, a restored version or a solved objective;
- **browser-only:** its outcome exists only in the browser: layout, theme, keyboard and clipboard, the rail and the tree, a client-side draft or check, a visual snapshot, or an HTTP failure that `page.route` injects.

| Spec file | Journeys | Shared | Browser-only | DSL methods the shared journeys reuse | DSL methods they need that do not exist |
| --- | --- | --- | --- | --- | --- |
| `shell.spec.ts` | 11 | 0 | 11 | - | - |
| `failures.spec.ts` | 4 | 0 | 4 | - | - |
| `projects.spec.ts` | 12 | 8 | 4 | `project.has_named_project`, `has_other_network`, `confirm_listed_order`, `confirm_counts`, `rename`; `network.confirm_listed`, `confirm_listed_status` | `project.create`, `confirm_create_refused`, `describe`, `confirm_description`, `confirm_rename_refused`, `confirm_describe_refused`, `delete`, `confirm_not_listed` |
| `networks.spec.ts` | 16 | 13 | 3 | `network.describe`, `confirm_description`, `delete`, `confirm_not_listed`, `replace_time_axis`, `slice_to`, `confirm_timesteps`, `confirm_series_cut`, `confirm_new_version`, `compare`, `confirm_comparison_counts`, `restore`, `confirm_restored_from`, `copy`; `import_.has_pypsa_file`, `import_file`, `confirm_imported`, `confirm_warnings`; `run.solve`, `confirm_succeeded`, `confirm_log_lines`, `confirm_results_readable` | `network.create`, `confirm_create_refused`, `confirm_versions_listed` |
| `component-browse.spec.ts` | 3 | 0 | 3 | - | - |
| `component-draft.spec.ts` | 14 | 7 | 7 | `component.rename`, `confirm_connected`, `plan_change`, `plan_add`, `plan_series`, `plan_rename`, `save_planned`, `confirm_value`; `network.confirm_current_version_titled`; `series.sets`, `confirm_new_version` | `series.upload_sheet`, `import_sheet`, `copy_from`; `save_planned` takes a version title |
| `component-rebase.spec.ts` | 2 | 0 | 2 | - | - |
| `component-structure.spec.ts` | 6 | 3 | 3 | `component.plan_add`, `plan_remove`, `save_planned`, `confirm_present`, `confirm_absent`, `read_referrers`, `confirm_dependents`, `remove` | - |
| `expression-editor.spec.ts` | 6 | 0 | 6 | - | - |
| `series.spec.ts` | 4 | 3 | 1 | `network.remove_series`, `confirm_no_series`; `series.confirm_values`, `confirm_new_version` | `series.copy_from` (counted above) |
| `quickstarts.spec.ts` | 4 | 4 | 0 | `component.add`; `run.solve`, `confirm_succeeded`, `confirm_dispatch`, `confirm_output`, `confirm_objective_matches_reference`, `confirm_prices_match_reference` | three quickstart templates in `dsl/templates.py` |
| `workflow-runs.spec.ts` | 5 | 3 | 2 | `workflow.has_proving_network`, `run_to_end`, `confirm_status`, `confirm_step_status`, `confirm_step_not_run`, `confirm_step_failed`, `confirm_pass_solves`, `confirm_infeasible_reasons` | - |
| **Total** | **87** | **41** | **46** | **62 distinct methods** | **14 new methods, 1 changed method, 4 templates** |

The four templates are the journeys' Iberia network (`frontend/e2e/support/seed.ts:230`) and the three PyPSA quickstarts. The one changed method is `save_planned`, which takes no title now (`dsl/component.py:305`). The split between shared and browser-only is a judgement from each journey's title and body; another reader can move a journey or two between them.

The DSL now has 541 methods in 12 modules, 501 of them public (`grep -c "    def " backend/tests/acceptance/dsl/*.py`, without the `test_*.py` modules):

| DSL module | Methods | Public |
| --- | --- | --- |
| `network.py` | 135 | 130 |
| `run.py` | 116 | 112 |
| `component.py` | 65 | 62 |
| `network_object.py` | 46 | 43 |
| `framework.py` | 44 | 42 |
| `import_.py` | 36 | 33 |
| `series.py` | 32 | 24 |
| `project.py` | 28 | 23 |
| `workflow.py` | 24 | 20 |
| `capability.py` | 8 | 6 |
| `root.py` | 6 | 5 |
| `templates.py` | 1 | 1 |

A web driver under Option A implements the 10 Protocols in `drivers/interfaces.py`, which declare 366 methods (`grep -c "^    def " drivers/interfaces.py`). It raises `NotImplementedError` for each method the UI cannot answer, as `drivers/http/workflow.py` does for its 19 and `drivers/http/network_object.py` for its 38.

**What playwright-python adds to the backend `dev` group (Option A).**

- **Packages:** `playwright==1.65.2`, and `greenlet`, which `backend/uv.lock:922` already holds (3.5.4). `pytest-playwright==0.10.0` adds `python-slugify` and `text-unidecode` as well; the existing fixtures can start the browser without it. Checked with `uv pip compile` on a scratch requirements file for Python 3.13, compared with `backend/uv.lock`.
- **Wheel:** 42.7 MB (Windows) to 53.5 MB (Linux x86-64), because it bundles Node.js and the Playwright driver; 159 MB installed on macOS arm64. Every `uv sync --all-groups` installs it: `backend-tests.yml` runs that sync in 7 jobs (lines 90 to 299), and `backend.yml` calls it for Linux, Windows and macOS. A group of its own, excluded as `registry` is with `--no-group`, keeps it out of those jobs.
- **Browser:** `playwright install chromium` downloads Chrome for Testing 159.0.8154.6 (revision 1255): 209 MB for Linux, with a 132 MB headless shell and 2.3 MB of FFmpeg. These are the `content-length` of the CDN files that `playwright install --dry-run chromium` names. Only the job that runs the web driver downloads them.
- **CI:** a new `bdd-web` job, Linux only as `bdd-python` is (`backend-tests.yml:147-153`). It needs the frontend built and copied into the backend first (`Makefile:58-62`, `make bundle`), so Node and pnpm as well as uv. The `e2e` job's container (`frontend/e2e/Dockerfile`, `mcr.microsoft.com/playwright:v1.65.1-noble`) already holds revision 1255, the same revision that `playwright-core@1.65.1` names, so the job can run there. Dependabot then updates the npm and pip packages separately, and the two must keep the same browser revision.
- **Beside `http` and `python`:** `AcceptanceProtocol` in `drivers/factory.py` gains `WEB`, and `drivers/web/` implements the Protocols. The shared server fixture (`support/server.py:72`) already starts `tz-ps-composer serve` on a free port per worker, which is what a browser needs. A new `@web_only` tag would mark the browser-only scenarios, beside `@http_only` and `@python_only`. The API starts no workflow run (`drivers/http/workflow.py:10`), so the web driver starts one through the library, as `frontend/e2e/support/workflow-run.ts` does today.

**What a TypeScript specification layer adds to `frontend/e2e` (Option B).**

- **What exists:** `frontend/playwright.config.ts`; a worker-scoped server fixture with an `isolatedServer` option (`e2e/support/fixtures.ts`); HTTP seeding (`support/seed.ts`), which is a set-up driver; UI helpers (`support/build.ts`: `newProject`, `newNetwork`, `addComponent`, `saveVersion`, `runToResults`), which are the start of a web driver; and `support/grid.ts`, `visual.ts` and `workflow-run.ts`. There are no page-object classes other than `WorkflowRuns`, and no layer between a test and the page.
- **What a specification and DSL layer needs:** a DSL module per area in TypeScript, with business verbs and no `expect`; a driver interface for each area, with one implementation (the browser); and tests that call only the DSL. Without a Gherkin runner the specifications are Playwright tests, and nothing new is installed. The 41 shared journeys would need TypeScript versions of the 62 Python methods they reuse and of the 14 they lack.
- **With a Gherkin runner:** `playwright-bdd@9.2.1`, which turns `.feature` files into Playwright tests, adds 36 packages and about 23 MB to `node_modules` (installed in a scratch folder with `npm install`, less the `playwright` packages already present). None of its 9 `@cucumber/*` packages is in `frontend/pnpm-lock.yaml` now.
- **The redesign:** `frontend-next/e2e` has 6 spec files of its own. Under B each frontend keeps its own layers; under A both frontends could be web drivers under one DSL.

| Consequence | Option A: playwright-python under the Python DSL | Option B: TypeScript journeys with their own layers |
| --- | --- | --- |
| Journeys that run the same specification as `http` and `python` | up to 41 of 87 | none |
| The 46 browser-only journeys | stay in TypeScript, or become `@web_only` scenarios with DSL methods that only the web driver implements | stay in TypeScript, behind the new DSL |
| New DSL methods | 14 new, 1 changed, 4 templates | a TypeScript DSL for all 87 journeys, about 76 methods for the 41 shared ones |
| New driver | one of 366 Protocol methods, many of them `NotImplementedError` | one per area, for the browser only |
| New dependencies | `playwright` wheel of 43 to 54 MB in the backend, unless it gets its own group; 209 MB browser in one CI job | none; or 36 npm packages (23 MB) for Gherkin |
| Browser suites | two (Python and TypeScript) while any journey stays in TypeScript | one |
| Version pins to keep in step | the npm and pip Playwright packages, on the same browser revision | none new |
| `frontend-next` | a second web driver under the same DSL | its own layers again |

**Recommendation (sub-issue 25, for the owner to accept or reject):** B, with the specifications written as Playwright tests over a TypeScript DSL and no Gherkin runner. Under A, more than half of the journeys (46 of 87) still need a browser suite and DSL methods that only one driver implements, so the cost of A buys a shared specification for 41 journeys, and the `http` and `python` drivers already check most of their domain outcomes. B adds no dependency and keeps one browser suite. A is the better choice if the owner wants `frontend` and `frontend-next` held to the same scenarios as the API.

## Changes by package

- `backend/tests/acceptance/`: exists; gains `ProjectDriver` (sub-issue 1), then `ComponentDriver`, `SeriesDriver` and `FrameworkDriver` with the DSL parts and drivers that first use them, and the converted features.
- `backend/tests/contract/`: exists; grows one module per route family, plain pytest over httpx against the per-worker server.
- `backend/tests/component/`: new; in-process tests of the runner, run store and object store that moved out of the acceptance suite.
- `backend/tests/features/`, `backend/tests/steps/`, `backend/tests/test_features.py`: shrink as areas convert; removed in sub-issue 24.
- `backend/libs/tz_ps_testing/`: the solver harness, its `solver_harness` config section and its `tz_ps_composer.solver_adapters` entry point.
- `backend/src/tz_ps_composer/dependencies.py`: `build_solvers` applies the adapters that the `tz_ps_composer.solver_adapters` entry-point group announces.
- `backend/CLAUDE.md`: the BDD bullet (lines 148-167) rewritten; the status-code rule for `tests/features/` removed with the old suite.
- `backend/Makefile`: new `test-contract`, `test-component` and `test-bdd-repeat` (the suite twice on one warehouse directory); `test-bdd` and `test-bdd-postgresql` drop `tests/test_features.py` in sub-issue 24.
- `.github/workflows/backend-tests.yml`: `bdd-postgresql` and the Windows shards keep running `http`; the jobs drop `tests/test_features.py` in sub-issue 24.
- `docs/specs/2026-10-29-four-layer-acceptance-tests-design.md`: this design, committed by sub-issue 1.
- `GLOSSARY.md`: a "People" heading with the Modeller entry, added by sub-issue 1.
- `frontend/e2e/`: no change in this epic (Decision 13).

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `alias(name)` returns the same value within one scenario and a different value in another scenario, another worker and another run | `tests/acceptance/support/test_alias.py` (on `main`) |
| `ACCEPTANCE_PROTOCOL` picks the driver, and an unknown value fails at start-up naming `http` and `python` | `tests/acceptance/drivers/test_factory.py` (on `main`) |
| Each xdist worker gets one `serve` process on its own warehouse, and that process's statements appear in the combined coverage report | `tests/acceptance/support/test_server.py` (on `main`); the `bdd-git-sqlite` coverage summary lists `tz_ps_http` above 0% |
| A `@python_only` scenario is skipped under `http`, and `@http_only` under `python`, with the reason shown | `tests/acceptance/test_protocol_skips.py` (on `main`) |
| A search of `tests/acceptance/features/` for `{`, `/api/` and a status code after `answers`, `returns`, `responds`, `status`, `code` or `HTTP`, and of `tests/acceptance/dsl/` for an `assert` or a call to `expect` or `should`, finds nothing | `tests/acceptance/check_layers.py`, run by `make lint` |
| Every driver method is on its Protocol, in both drivers | mypy over `drivers/` against `interfaces.py` |
| The solver harness passes a solve through to the real solver unless the run's instructions say otherwise, on a `serve` process with no dependency override, and is absent from the image | `libs/tz_ps_testing/tests/test_solver_harness.py`; `tests/test_container_image.py` |
| The converted `component_renames` scenarios pass under both drivers, with `-n logical` and with `make test-bdd-repeat` | the `bdd-git-sqlite` and `bdd-python` jobs and the repeat target |
| Every route's status codes, media types and problem slugs are pinned once | `tests/contract/`, compared with `contracts/openapi/core-api.yaml` by `api_contract_conformance` |
| Whole-suite statement coverage does not fall below 97% | `make coverage` on `main` after sub-issue 24 |

## Sub-issues (draft)

Every conversion sub-issue (6 to 23) has these acceptance criteria:

- Every scenario in the listed features passes under `http` and `python` with `-n logical` and with `make test-bdd-repeat`.
- The old feature files and their step bindings are deleted, and `make lint` passes the layer check.

### 1. Acceptance foundations

- **Goal:** Finish the support code every later sub-issue builds on, using the snapshot weightings features as the reference, and commit the design. This is a precondition of the epic: it depends on no Open decision and starts before the epic is approved.
- **Scope:**
  - A `ProjectDriver` in `drivers/interfaces.py`, implemented in `http/` and `python_api/`, holding `has_project`, which moves from `ImportDriver` (`interfaces.py:144`); `dsl/project.py` calls it through `drivers.project`.
  - `dispatch`, `expansion` and `coupled` move from `steps/api_client.py:37-96` into `dsl/templates.py` as `BuiltTemplate` records, under names that do not clash with the weighting templates; the old step modules that use them (`api_client`, `api_lifecycle`, `series_patch`, `framework_vocabulary`, `pypsa_fix_methods`) read them from there.
  - `tests/acceptance/check_layers.py`, run by `make lint` as a pre-commit hook.
  - A "People" heading in `GLOSSARY.md` with the Modeller entry (Decision 12).
  - The design under `docs/specs/`.
  - `ComponentDriver`, `SeriesDriver` and `FrameworkDriver` are not declared here: each arrives with its first methods, in the sub-issue that first uses it. So does an `optional_list` helper, which the first DSL method that takes a list adds beside `optional`. No old feature converts.
- **Acceptance criteria:**
  - Given the 8 features in `tests/acceptance/features/`, when they run under `http` and under `python`, then every scenario passes with its project made through `ProjectDriver`.
  - Given `grep -n "has_project" backend/tests/acceptance/drivers/interfaces.py`, then it is declared on `ProjectDriver` only.
  - Given `grep -n "DISPATCH_COMPONENTS\|EXPANSION_COMPONENTS\|COUPLED_COMPONENTS" backend/tests/steps/api_client.py`, then it finds no definition, and `bdd-git-sqlite` passes.
  - `make lint` runs the layer check and passes on the 8 features.
  - Given a feature file in `tests/acceptance/features/` that holds `the API answers 200`, when `make lint` runs, then the layer check fails and names the file and line.
- **Depends on:** none
- **Size:** M

### 2. Pilot: convert `component_renames` to the four layers

- **Goal:** Convert the 8 scenarios in `component_renames.feature` under both drivers, and report the four numbers Decision 8 needs.
- **Scope:** Rewrite the feature with the modeller as actor; `dsl/project.py` and `dsl/network.py` grow, and `dsl/component.py` is new, with `has_network`, `rename`, `confirm_connected`, `confirm_absent` and a refusal check; `ComponentDriver` in `drivers/interfaces.py` with its first methods; the `http` and `python_api` driver methods they need; the status-code and slug checks for the touched routes in `tests/contract/components.py`. Follow the skill's three stages and stop for the owner's review after each. Then measure: per-scenario and total time under both drivers on Linux and on a Windows runner, a parallel run, a repeat run, and the file count for the sample field rename in both suites. Post the numbers as a comment on this epic. The old feature file and its bindings stay until sub-issue 4.
- **Acceptance criteria:**
  - Given the converted feature, when it runs under `http` and under `python` with `-n logical` and then with `make test-bdd-repeat`, then every scenario passes every time.
  - Given a driver method missing from `python_api/`, when mypy runs, then it fails on the Protocol.
  - Given a search of the new feature file for `/`, a bare status code, `{` or `"acme"`, then it finds nothing.
  - Given a search of `dsl/` for `assert`, then it finds nothing.
  - The comment on the epic reports the four numbers in Decision 8, the number of scenarios that needed `@own_server`, and the commands that produced them.
- **Depends on:** 1
- **Size:** M

### 3. Remove the fixed sleeps from the current suite

- **Goal:** Replace the waits that do not poll, whatever Decision 8 decides.
- **Scope:** `steps/api_lifecycle.py:477` (wait for the clock to pass a whole second) and the two `_NO_START_SECONDS` waits in `steps/run_cancellations.py:259` and `:265`, which wait before checking that nothing happened. Each becomes a `wait_until` from `tests/support/waits.py`, a check the system answers directly (a log line count, a job state, an attempt count), or a clock the server's configuration sets. Independent of the new layout.
- **Acceptance criteria:**
  - Given `grep -rn "sleep(" backend/tests/steps`, then every match is inside a loop with a deadline.
  - The `bdd-git-sqlite` and `bdd-postgresql` jobs pass.
- **Depends on:** none
- **Size:** S

### 4. Rules and targets for the new style

- **Goal:** Make the new layout the one new and changed features use, from this PR onward.
- **Scope:** Rewrite the BDD bullet of `backend/CLAUDE.md` (lines 148-167) per Decision 12, and add that a new or changed feature goes in `tests/acceptance/`. Add `test-contract`, `test-component` and `test-bdd-repeat` to `backend/Makefile`. Delete the old `component_renames.feature` and its bindings.
- **Acceptance criteria:**
  - `backend/CLAUDE.md` states the four layers, the three tags and the three stage stops, and says that a new or changed feature goes in `tests/acceptance/`.
  - `make test-bdd-repeat` runs `tests/acceptance` twice on one warehouse directory.
  - `grep -rn "component_renames" backend/tests/features backend/tests/steps` finds nothing.
- **Depends on:** 2
- **Size:** S

### 5. Solver harness and the `component/` suite

- **Goal:** Stub the solver the way the deployed server allows, and move checks that read internal state out of the acceptance suite.
- **Scope:** The solver harness in `libs/tz_ps_testing`, with its `solver_harness` config section and its `tz_ps_composer.solver_adapters` entry point, which `build_solvers` applies; the server fixture writes the section; `dsl/run.py` grows `has_solver_reporting`, `submit`, `confirm_succeeded`, `confirm_dispatch`, `cancel`, `confirm_cancelled`; the HTTP driver polls the run until a terminal state. For each step that calls `build_run_store`, `get_config`, `InMemoryObjectStore` or `monkeypatch.setattr`: rewrite the check through the API where the API shows the same fact, otherwise move the scenario to `tests/component/` as in-process pytest. Remove `dependency_overrides` from the four step modules that use it once nothing needs it. This is the first conversion sub-issue: it starts only once the pilot has passed the four gate criteria in Decision 8.
- **Acceptance criteria:**
  - Given a project whose solver reports generator "gas" at 7, when the modeller submits a run, then the run succeeds and generator "gas" is dispatched at 7, through the `http` driver against a `serve` process with no dependency override.
  - Given `grep -rln "dependency_overrides\|build_run_store\|monkeypatch.setattr" backend/tests/acceptance`, then it finds nothing.
  - Given a run that no instruction names, when it is submitted, then the harness passes it to the real solver.
  - Given `tests/test_container_image.py`, then the image has no solver harness.
  - Each moved check is listed in the PR body with the reason the API cannot show it.
- **Depends on:** 4
- **Size:** L

### 6. Convert networks

- **Features:** `network_versions`, `network_copies`, `network_descriptions`, `network_component_counts`, `network_renames`, `last_updated`; `network_resolution` (with #984).
- **Scope:** `dsl/project.py` and `dsl/network.py` grow the verbs these need; contract checks for `/api/projects` and `/api/projects/{p}/networks`. Listing scenarios filter to the scenario's project or carry `@own_server`; the unassigned-project scenarios in `network_resolution` are the first `@own_server` cases.
- **Depends on:** 5
- **Size:** M

### 7. Convert the time axis and version history

- **Features:** `network_timesteps`, `network_timestep_slices`, `network_validation`, `network_version_comparisons`, `network_version_restores`.
- **Scope:** `dsl/network.py` grows `has_timesteps`, `restore`, `confirm_differs`; contract checks for the version routes.
- **Depends on:** 6
- **Size:** M

### 8. Convert component editing

- **Features:** `component_items`, `component_deletes`, `component_listings`, `component_list_revalidation`, `component_batches`, `component_batches_with_series`.
- **Scope:** `dsl/component.py` grows; contract checks for `/components/*` and `:batch`.
- **Depends on:** 7
- **Size:** M

### 9. Convert component references and ports

- **Features:** `component_references`, `component_referrers`, `component_write_requirements`, `component_negative_capacities`, `multi_port_components`.
- **Scope:** `dsl/component.py` grows `confirm_references`, `confirm_referrers`, `confirm_write_refused`.
- **Depends on:** 8
- **Size:** M

### 10. Convert the Python component surface and write preconditions

- **Features:** `component_handle`, `typed_component_access`, `piecewise_curves`; `write_preconditions` moves to `tests/contract/`.
- **Scope:** The three features are `@python_only` where they describe fluent chaining and typed access; `write_preconditions` describes ETags and `If-Match`, which is contract, not acceptance.
- **Acceptance criteria (in addition):** `write_preconditions.feature` no longer exists and its checks are in `tests/contract/preconditions.py`.
- **Depends on:** 9
- **Size:** M

### 11. Convert series reads

- **Features:** `series_index`, `series_items`, `series_reads`, `series_values`, `series_csv`, `component_reads_without_series`.
- **Scope:** `dsl/series.py` and `SeriesDriver` in both drivers; contract checks for `/series`.
- **Depends on:** 10
- **Size:** M

### 12. Convert series writes and time series

- **Features:** `series_patch`, `commitment_cost_series`, `pypsa_time_series`, `component_writes_without_series`.
- **Scope:** `dsl/series.py` grows `sets`, `clears`, `confirm_values`.
- **Depends on:** 11
- **Size:** M

### 13. Convert run submission and bookkeeping

- **Features:** `run_submission`, `run_details`, `run_listings`, `run_idempotency`, `runs_that_change_inputs`, `solve_options`.
- **Scope:** `dsl/run.py` grows; scenarios run against the solver harness; `solve_options` scenarios that describe the published option schema are contract.
- **Acceptance criteria (in addition):** No scenario in `acceptance/` sleeps or reads a file the server owns.
- **Depends on:** 12
- **Size:** M

### 14. Convert run logs, cancellation and preconditions

- **Features:** `run_logs`, `run_cancellations`, `solve_processes`, `method_preconditions`; `run_cancellation` and `solve_preflight` (with #984).
- **Scope:** `dsl/run.py` grows `confirm_log_contains`, `confirm_preflight_problem`; checks on the solve process itself move to `tests/component/` per Decision 5.
- **Acceptance criteria (in addition):** No scenario in `acceptance/` sleeps or reads a file the server owns.
- **Depends on:** 13
- **Size:** M

### 15. Convert run results

- **Features:** `run_measures`, `run_comparisons`, `network_results_run`, `network_results_without_series`, `output_series_reads`, `component_outputs`.
- **Scope:** `dsl/run.py` grows the checks on a run's measures, outputs and comparisons; contract checks for the results routes.
- **Depends on:** 14
- **Size:** M

### 16. Convert derived values

- **Features:** `derived_value_built_ins`, `derived_value_check`, `derived_value_conditions`, `derived_value_results`, `network_derived_values`, `expression_previews`.
- **Scope:** `dsl/network.py` and `dsl/run.py` grow the derived-value verbs; contract checks for the derived-value and expression-preview routes.
- **Depends on:** 15
- **Size:** M

### 17. Convert workflows

- **Features:** `workflow_single_solve`, `workflow_loops_and_conditions`, `workflow_run_graph`, `workflow_run_reads`, `workflow_infeasibility_diagnostics`.
- **Scope:** `dsl/run.py` grows the workflow verbs, or a `dsl/workflow.py` with its own `WorkflowDriver` if they do not fit `RunDriver`.
- **Depends on:** 16
- **Size:** M

### 18. Convert network file import

- **Features:** `netcdf_file_import`, `network_file_imports`, `network_file_uploads`; `attachments` (with #984).
- **Scope:** `dsl/import_.py` grows `has_file`, `imports`, `confirm_imported`, `confirm_import_refused`, `confirm_warnings`; the HTTP driver streams the upload; the Python driver calls `Network.load_network_file`.
- **Depends on:** 17
- **Size:** M

### 19. Convert Calliope and Sienna file import

- **Features:** `calliope_file_import`; `sienna_file_import` and `sienna_file_write` (with #984).
- **Scope:** `dsl/import_.py` grows the framework-specific file kinds; `sienna_file_write` scenarios that read the written document with Julia keep the `julia` marker.
- **Acceptance criteria (in addition):** The `sienna-julia` job passes, if #984 has merged.
- **Depends on:** 18
- **Size:** M

### 20. Convert framework discovery and capabilities

- **Features:** `framework_description`, `framework_hook`, `framework_vocabulary`, `framework_measures`, `frameworks_methods`, `unregistered_frameworks`, `capabilities`.
- **Scope:** `dsl/framework.py` and `FrameworkDriver` in both drivers; `capabilities` is `@http_only`.
- **Depends on:** 19
- **Size:** M

### 21. Convert constraints and network building

- **Features:** `constraint_vocabulary`, `network_constraints`, `pypsa_constraint_check`, `pypsa_constraint_forms`, `network_building`.
- **Scope:** `network_building.feature` loses the code in its step text and becomes `@python_only` scenarios through the fluent API.
- **Depends on:** 20
- **Size:** M

### 22. Convert Calliope and Sienna components and validation

- **Features:** `calliope_components`, `calliope_constraints`, `calliope_validation`, `calliope_measures`; `sienna_components` and `sienna_validation` (with #984).
- **Scope:** `dsl/component.py` and `dsl/network.py` take a framework parameter where the vocabulary differs.
- **Depends on:** 21
- **Size:** M

### 23. Convert real solves

- **Features:** `pypsa_constraint_solve`, `pypsa_power_flow`, `pypsa_fix_methods`, `calliope_solve`; `sienna_solve` (with #984).
- **Scope:** The same `dsl/run.py` verbs, with the real solver selected through the solve options and the deadline set per framework. The Sienna scenarios keep running in the `sienna-runtime` workflow against the provisioned runtime.
- **Acceptance criteria (in addition):** The `sienna-runtime` workflow passes, if #984 has merged.
- **Depends on:** 22
- **Size:** M

### 24. Move the HTTP surface to `contract/` and retire the old suite

- **Goal:** Convert what remains and delete `tests/features/`, `tests/steps/` and `tests/test_features.py`.
- **Scope:** `api_contract_conformance`, `api_lifecycle`, `api_problem_documents`, `app_version`, `cors`, `response_compression`, `telemetry_setup` and `update_check` become `tests/contract/` modules, since they describe the HTTP surface rather than a modeller's outcome. Any feature marked "(with #984)" that an earlier group could not convert converts here. `make test-bdd` runs `tests/acceptance` only. The Makefile, CI and `backend/CLAUDE.md` lose their references to the old paths.
- **Acceptance criteria:**
  - `backend/tests/features/` and `backend/tests/steps/` do not exist.
  - `make coverage` on the branch reports whole-suite statement coverage of at least 97%.
- **Depends on:** 23
- **Size:** M

### 25. Record the web driver decision

- **Goal:** Settle Decision 13 with evidence from the converted suite.
- **Scope:** A short comparison: the DSL method count the frontend journeys would need, what playwright-python adds to the backend dev group, and what a TypeScript specification layer would add to `frontend/e2e`. Posted as a comment and recorded in the spec. No driver is built.
- **Acceptance criteria:**
  - Decision 13 is marked Decided with the owner's comment linked.
- **Depends on:** 24
- **Size:** S
