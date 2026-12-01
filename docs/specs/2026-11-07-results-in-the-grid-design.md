# Results in the grid: outputs, constraint values and custom statistics

The design of epic #1600. Owner: @jdunkerley

This document holds the design, and epic #1600 records every decision. The design page
holds the mocks the decisions refer to, and may not outlast the epic:
https://claude.ai/artifact/SZLELLwF6d3ajUpjdujnq3

Line numbers are at `origin/main` `a194b6ce7`, and at `origin/issue-1584-grouped-column-picker`
`2dd73cdc5` where a path is marked *(#1593)*.

## Goal and scope

A modeller reads a solve's numbers where they set its inputs.

1. **Outputs in the grid.** Output attributes are read-only columns of the editable
   components grid, each straight after its paired input (epic #1580). `p_nom_opt` sits
   after `p_nom`, and `mu_upper` after `p_max_pu`.
2. **One grid.** The run page's Results grid and the version page's read-only grid go. The
   components route takes a version and is read-only when that version is not the latest.
3. **Constraint values.** Component shadow prices (`mu_*`) are output columns. Custom
   constraints and GlobalConstraints show Value, Slack, Dual and Binding on the network
   page's Constraints list, beside their expressions. The solve keeps a custom constraint's
   value and slack, which it computes today and then discards.
4. **Statistics.** One Statistics page per network holds the built-in statistics (today's
   Measures) and the custom statistics (today's derived values), evaluated against a chosen
   run. A custom statistic is edited in a side panel that shows the whole formula's value as
   the person types. A per-component statistic can be pinned as a grid column.

The work builds in `frontend/`, where the grid and the picker are. `frontend-next/` has no
grid yet (#1555), and it ports this work when its own grid epic gets there.

### Out of scope

- Calliope's built-in shadow prices. Calliope declares no dual outputs, and its
  `shadow_prices` option is not accepted (`tz_ps_calliope/solve_options.py:13-15`), which
  #886 tracks. Calliope custom constraints are in scope (see Calliope parity below).
- A library of custom statistics shared across networks. Each network keeps its own list.
- Column group bands in the grid header (#1580), the grid's column order by group (#1598),
  and the date-time comparison of timestep labels (#1599).
- Unit checks in the custom statistic editor (decision 14).

### Calliope parity

| Item | PyPSA | Calliope |
| --- | --- | --- |
| Output columns after their inputs | yes | yes: #1583 groups and pairs Calliope's outputs, such as `flow_cap` after `flow_cap_max` |
| Component shadow prices (`mu_*`) | yes, filled with `assign_all_duals` | none declared (#886) |
| Custom constraint dual and binding | yes (`tz_ps_solver_pypsa/_custom_constraints.py:167-181`, `_constraint_values.py:39-46`) | yes (`tz_ps_solver_calliope/_custom_constraints.py:226-258`, `_constraint_values.py`) |
| Custom constraint value and slack | computed at `_custom_constraints.py:189-195`, then discarded | computed at `_custom_constraints.py:230-237` (`left`, `slack`), then discarded |
| GlobalConstraint rows | yes; only `mu` is an output (`tz_ps_pypsa/models/__init__.py:1399-1410`) | no such type |
| Built-in statistics | yes | yes (`tz_ps_calliope/__init__.py:65-66`, `MEASURE_KEYS`) |
| Custom statistics | yes | yes: Calliope has a value lookup (`tz_ps_calliope/__init__.py:78`) |
| `assign_all_duals` default (decision 8) | yes | no such option |

## Why this is not trivial

- **The editable grid shows no output today.** `component-type-grid-page.tsx` builds its
  fields with `gridFields(description, bodies, { series })` and no `outputs` *(#1593,
  `:205`)*. Outputs are not in a component body at all: the read-only grid reads four
  things and lays the results over the bodies on the client
  (`component-version-grid.tsx:38-51, 90-110`). One of them is
  `GET …/results?series=false`, which answers every type of the network
  (`tz_ps_http/routes.py:2088-2143`).
- **The picker keeps a second column choice for the solved grid.** The storage key takes a
  view, "A view keeps its own choice: the solved grid's fields include outputs"
  *(#1593, `grid/column-chooser.tsx:14-16`)*, and the solved grid passes `"solved"`
  *(#1593, `component-version-grid.tsx:171-177`)*. The editable grid passes none
  *(#1593, `component-type-grid-page.tsx:230`)*.
- **A version can hold results it did not solve.** A derived-values save keeps its parent's
  results (`tz_ps_datawarehouse/warehouse.py:154-159`): the git warehouse copies the
  document and the run values (`git_json_network_warehouse.py:1148, 1189`). That version
  has status `succeeded`, but its `authoring_run_id` is None, because a person saved it
  (`tz_ps_models/version.py:78-79`). Nothing records which run its results came from.
  - `changedSinceRun` compares the run's `output_version_id` with the current version id
    (`features/networks/latest-run.tsx:66-86`). So after a derived-values save the Latest
    run card says "The network has changed since this run" (`latest-run-card.tsx:44-48`)
    although the results are still current.
- **Results clear with every input edit.** `clear_results` and `document_without_results`
  drop the outputs and the whole `metadata`, and set `not_run`
  (`tz_ps_models/network.py:633-651, 1207-1223`). The objective and the solve time live
  in that metadata (`tz_ps_models/run_result.py`). That is why the grid shows the current
  version's results or none (decision 2).
- **Storage that keeps one version has no older version to open.** On `NON_VERSIONED`, a
  run's results land on whatever is stored when it publishes (backend `CLAUDE.md`,
  "Storage: versions and the current version"), and the run page already shows
  `REPLACED_NOTE` when a later edit replaced them (`features/runs/solved.ts:23-33`). The
  "Results are for v8" banner and the read-only `?version=` mode exist only where
  `network_history` is available.
- **The constraint's value is computed and thrown away.** PyPSA reads
  `held.lhs.solution` only to decide Binding (`_custom_constraints.py:189-195`). Calliope
  reads `left` and the slack for the same reason (`_custom_constraints.py:230-237`).
  - A single-row constraint keeps its dual and binding in the network metadata
    (`run_result.py`, `build_constraint_dual_key` and `build_constraint_binding_key`).
  - A constraint with a row per cell keeps them in `run_values`, as the kinds `DUAL` and
    `BINDING` (`tz_ps_models/run_values.py:55-61`).
  - **PostgreSQL keeps no run values.** `keeps_run_values` is False there
    (`postgresql/network_warehouse.py:255-256`), and every run-values read raises
    `RunValuesNotKeptError` (`:680-700`). The capability `run_measures` already says so
    (`src/tz_ps_composer/capabilities.py:50-60`). The git and JSON warehouses store the
    table as parquet with a text `kind` column, so a new kind needs no schema change there.
- **A GlobalConstraint's value is not an output.** PyPSA declares only `mu` on it
  (`tz_ps_pypsa/models/__init__.py:1399-1410`). Its left-hand side has to be read from the
  solved linopy model, as the custom constraints' is.
- **A `mu_*` is empty without `assign_all_duals`.** PyPSA fills a time-varying `mu_*` only with
  `assign_all_duals`. PyPSA defaults it to False; the composer's option defaults to True
  (`tz_ps_pypsa/solve_options.py`, `ASSIGN_ALL_DUALS`).
  `limits_as_bounds` drops the `mu_lower`/`mu_upper` of fixed-capacity limits even then
  (`:136-146`), and a MILP has no duals (`tz_ps_solver_pypsa/_custom_constraints.py:184-186`).
  The memory estimate the solver warns from was fitted without it
  (`tz_ps_solver_pypsa/_size_estimate.py:14-36`).
- **The derived-value editor previews one reference, not the formula.** Its preview reads
  the reference at the cursor (`expressions:preview`, `routes.py:717-718`), and the value shows
  only after a save, on a run page tab (`features/runs/run-derived-values.tsx`). The
  evaluation already takes a list that is not the stored one:
  `Project.calculate_derived_values(..., derived_values=...)` (`project.py:441-469`), which
  `GET /runs/{id}/derived-values` uses with the network's latest list (`routes.py:3228-3261`).
  `GET …/results/derived-values` (`routes.py:2294-2311`) works out a version's list, and no
  frontend code calls it.
- **Removing two grids breaks links and journeys.**
  - The run page's tabs are a search value (`features/runs/run-page.tsx:65-70, 162`), and
    `RunLink` (`latest-run.tsx:87-100`) and the run comparison (`run-comparison.tsx:242`)
    link to `tab: "results"`.
  - The version page's grid takes `?type=` (`features/versions/version-page.tsx:200-213`).
  - The e2e journeys open the Results tab: `runToResults` (`frontend/e2e/support/build.ts:128-146`),
    `networks.spec.ts:679` and `quickstarts.spec.ts:43`.
  - The product-tips events `results_tab_opened` and `results_downloaded` name the tabs
    (`features/product-tips/events.ts:55-56`).
- **A component CSV must read back through the import as all unchanged** (frontend
  `CLAUDE.md`, Grids). The import already ignores an output column with a note
  (`features/components/import/map-columns.ts:37, 53`), so an export that holds output
  columns still reads back, with that note.

## Decisions

### 1. How output columns are shown and hidden — **Decided**

**Decided:** 1C. The grouped picker lists each output after its input and chooses which
outputs to show. A toolbar Results switch hides or shows them all without forgetting the
choice. Ticking an output turns the switch on. There is one stored column choice per type,
and the separate "solved" choice goes away. By @jdunkerley, 2026-11-07, from the review of
the design artifact.

### 2. Which results the output columns show — **Decided**

**Decided:** the current version's only. Outputs are empty when the version holds no solve,
with a banner that links read-only to the version that does. Old numbers are never shown
beside new inputs. By @jdunkerley, 2026-11-07, from the review of the design artifact.

**Amended** by @jdunkerley, 2026-11-07, from the review of #1619. Output columns are hidden
when the current version holds no solve and shown when it holds one, so they no longer stay
in place while empty. The Results control is a real switch. A person's flip of it holds for
the visit to the page and ends when they leave or the solve state changes; it is not stored.
The banner still shows when there is no solve and history is kept. The picker's per-type
choice of which outputs to show is unchanged.

### 3. What a draft does to the outputs — **Decided**

**Decided:** blank the outputs of drafted rows only. The other rows keep the current
version's results until the draft is saved. By @jdunkerley, 2026-11-07, from the review of
the design artifact.

A row counts as drafted when the components draft or the series draft changes it
(`draftedSeries`, `features/series/series-draft`).

### 4. The grid reads outputs with its rows — **Decided**

**Decided:** yes, the grid reads outputs with its rows (`list_components?outputs=true`).
This is a contract change. By @jdunkerley, 2026-11-07, from the review of the design
artifact. Its exact shape is decision 15.

### 5. One grid — **Decided**

**Decided:** yes. Remove the run page's Results tab and the version page's read-only grid.
The components route takes a version (`?version=`), and is read-only, with a "Latest
version" link, when that version is not the latest. The run page keeps Objective, Solve
time and Output version, with links. By @jdunkerley, 2026-11-07, from the review of the
design artifact.

The route takes the version id, as the series page's `?version=` does
(`features/series/series-set.ts:29`); "v8" is how the page shows it.

### 6. Where constraint values and shadow prices are read — **Decided**

**Decided:** 2B. Component `mu_*` are output columns after their paired input. Custom
constraints and GlobalConstraints show Value, Slack, Dual and Binding on the network
page's Constraints list, beside the expression. By @jdunkerley, 2026-11-07, from the review
of the design artifact.

### 7. Store a custom constraint's value and slack — **Decided**

**Decided:** yes. Store a custom constraint's value (its left-hand side) and slack as a new
`run_values` kind. The solve already computes the left-hand side to decide Binding, then
discards it. By @jdunkerley, 2026-11-07, from the review of the design artifact. How
exactly is decision 17.

### 8. `assign_all_duals` by default — **Decided**

**Decided:** turn `assign_all_duals` on by default, but measure the memory cost first.
Measure solve memory with and without it on the quickstarts and Iberia. Switch it on in the
same work if the cost is acceptable, and report the numbers. The measurement is a rung of
its own, and the switch depends on it. By @jdunkerley, 2026-11-07, from the review of the
design artifact. What "acceptable" means is decision 22.

### 9. Where statistics are written and read — **Decided**

**Decided:** 3A. One Statistics page per network, with built-in and custom statistics
together, evaluated against a chosen run (the latest by default). The editor is a side
panel. The run page's Measures and Derived values tabs become a link, "Statistics for this
run". By @jdunkerley, 2026-11-07, from the review of the design artifact.

### 10. When a custom statistic's value is shown — **Decided**

**Decided:** evaluate the whole formula after a short pause on each keystroke. Above a
network size the server reports, show a Preview button instead. This needs a
draft-evaluation route. By @jdunkerley, 2026-11-07, from the review of the design artifact.
The route and the size are decision 19.

### 11. The name — **Decided**

**Decided:** "Custom statistic" in the UI; `derived_values` stays on the wire. Add
Statistic, Measure and Shadow price to the repo glossary (`GLOSSARY.md`, beside **Output
attribute** and **Results**). By @jdunkerley, 2026-11-07, from the review of the design
artifact.

### 12. Pin a per-component statistic as a grid column — **Decided**

**Decided:** yes, in this work, opt-in. By @jdunkerley, 2026-11-07, from the review of the
design artifact. Where the pin is kept is decision 20.

**Decided (owner, 2026-11-08):**

- **An older version's pinned statistic is worked out with that version's own
  definitions,** through `GET …/results/derived-values?version=`, not with the network's
  current ones. The editing grid, which shows the current version, reads
  `GET /runs/{id}/derived-values`.
- **The picker lists the Statistics section always,** also on an unsolved network, where
  the cells are empty: every saved custom statistic, and each built-in one with a
  component dimension. A custom statistic has a value per component only once it is read,
  so one with no component dimension pins to blank cells.
- **Nothing is read for a statistic that is not shown.** The derived values are read only
  while at least one custom statistic column is shown, and the built-in measures likewise.

### 13. A custom-statistics edit is not "changed since this run" — **Decided**

**Decided:** an edit to custom statistics alone does not count as "changed since this run".
That version keeps its results, so the grid and the Latest run card treat it as solved.
This also fixes today's false "The network has changed since this run" after saving a
derived value. By @jdunkerley, 2026-11-07, from the review of the design artifact. How the
client learns which run the results came from is decision 16.

### 14. Units — **Decided**

**Decided:** units stay free text, as decision 10 of the expressions spec
(`docs/specs/2026-10-27-expressions-and-results-design.md`) says. Drop the mock's "Cannot
subtract MWh from MW" error. The editor's errors cover syntax, references and `over=`
only. By @jdunkerley, 2026-11-07, from the review of the design artifact.

### 15. The shape of outputs read with the rows — **Decided**

`list_components` answers `ComponentPage` (`tz_ps_http/schemas.py:539-544`), whose `items`
are component bodies with no outputs (`routes.py:2038-2083`). The grid's draft overlays
those bodies and writes them back (`features/components/draft/draft.ts`).

- **Option A: merge the outputs into each body.** Each item gains its output constants as
  attributes, as the client builds them today (`component-version-grid.tsx:38-51`).
  - It is the smallest change for the grid.
  - A body then holds values a write must not take back. Every route that brings an output
    into a model must drop it itself (backend `CLAUDE.md`, "Domain model"), so a draft
    built from such a body depends on the server dropping them.
  - A longer output series still needs `GET …/results/series:index`, which counts every
    type.
- **Option B: a separate `outputs` member on the page,** present only with
  `?outputs=true`, as the opt-in rule asks (backend `CLAUDE.md`, "HTTP resources": the
  property is left out, never null, and the `ETag` digests the parameter).
  - `outputs.status` is the version's `NetworkStatus`, so the grid tells "not solved" from
    "solved, and this value is empty" without a second read.
  - `outputs.values` maps a component name to its output constants and one-value series.
  - `outputs.series` maps a component name to each longer output series' length, so the
    grid needs no output series index.
  - A version with no solve answers `status` and empty maps, not a 409: the rows must still
    load.
  - The bodies stay inputs only, so a draft can never carry an output.

**Recommendation:** B. It keeps the draft's source free of outputs, and one request then
answers everything the grid shows for the type.

**Decided:** B. A separate `outputs` member on the page, present only with `?outputs=true`; component bodies stay inputs-only. By @jdunkerley, 2026-11-07.

### 16. How the client learns which run a version's results came from — **Decided**

The grid needs only the version's status. The Latest run card (decision 13), the
Statistics page's default run (decision 9) and a pinned built-in statistic (decision 12,
read by run through `POST /runs/{id}/measures:query`, `routes.py:3189-3225`) need the run.

- **Option A: a stored version field, `results_run_id`.** Set by a run's save and carried
  by a derived-values save.
  - It is a new column and an Alembic migration on PostgreSQL
    (`postgresql/_migrations/versions/0001_the_schema.py:137`), a new commit trailer on git
    (`git_document_store/_git.py:624-639`), and a field on the JSON record.
  - An unedited whole-network save, which keeps `succeeded` (`project.py:404-412`), has to
    carry it too.
- **Option B: the run id in the results' own metadata.** The runner writes it beside
  `OBJECTIVE` and `SOLVE_TIME` (`tz_ps_models/run_result.py`), and the network resource
  gives it as a typed `results_run_id` (`schemas.py:327-339`).
  - Every path that keeps the results already keeps the metadata, and every path that
    clears them clears it (`tz_ps_models/network.py:644-651, 1218`). So it can never name
    a run whose results the version does not hold.
  - It needs no storage change on any warehouse, and it works on `NON_VERSIONED`, which
    stores no authoring run.
  - A copy of a solved version names the source network's run. The numbers are the same,
    but a link from the copy to that run leaves the copy's network.
- **Option C: the client walks the versions.** The run's version, and every version from it
  to the current one, has status `succeeded` and no `restored_from`.
  - It needs no contract change.
  - It reads the version list on every network page, and it cannot work on `NON_VERSIONED`,
    which keeps one version.

**Recommendation:** B. The run id travels with the numbers it describes, through code
paths that already exist.

**Decided:** B. The run id in the results' own metadata, shown on the network resource as `results_run_id`. By @jdunkerley, 2026-11-07.

### 17. How a constraint's value and slack are stored — **Decided**

Decision 7 asks for a new `run_values` kind. Today a single-row constraint keeps its dual
and binding in the metadata, and only a per-cell constraint uses `run_values`.

- **Option A: two kinds, `VALUE` and `SLACK`, beside `DUAL` and `BINDING`,** for the
  constraints with a row per cell, and two metadata keys (`constraint_value:`,
  `constraint_slack:`) for a single-row one. A GlobalConstraint takes the metadata keys
  under its own name, with a `global:` prefix, since it is always one row per investment
  period.
  - It mirrors dual and binding exactly, so `fold.build_run_result` reads both the same
    way (`tz_ps_runner/fold.py`).
  - Single-row values and GlobalConstraints work on PostgreSQL. Per-cell values do not, as
    per-cell duals do not today.
- **Option B: one kind, `VALUE`,** and the slack worked out on read from the constraint's
  right-hand side. The right-hand side is not stored, and the compiled one can differ from
  the written one once constants move across (Calliope's `_custom_constraints.py:134`), so the read
  would compile the constraint again.
- **Option C: every constraint in `run_values`, single-row ones too.** One place to read,
  but a single-row constraint's value is lost on PostgreSQL, where today its dual survives.

Both solvers compute the value and the slack inside the publish step, so no
`APPLICATION_VERSION` bump is needed (backend `CLAUDE.md`, "Runs & durability").

**Recommendation:** A. It keeps the shape the dual and the binding already have, and loses
nothing on PostgreSQL that is not lost today.

**Decided:** A. Two kinds, `VALUE` and `SLACK`, beside `DUAL` and `BINDING`; single-row constraints and GlobalConstraints use metadata keys. By @jdunkerley, 2026-11-07.

### 18. Where an older run's constraint values are read — **Decided**

Decision 6 puts the values on the network page, which shows the current version's
results only (decision 2). The run page's Constraints tab is today the only place to read
an older run's duals (`features/runs/run-constraints.tsx`), and decision 5 leaves the run
page its three cards and links.

- **Option A: keep a Constraints tab on the run page,** drawing the same list as the
  network page against the run's version.
- **Option B: the version page shows the Constraints list read-only at its version,** and
  the run page's "Constraints" link opens the output version's page. The version page then
  holds the header, the summary, the constraints and a "Components at this version" link.
  On storage that keeps one version, the link goes to the network page while the run's
  version is current, and shows `REPLACED_NOTE` otherwise.
- **Option C: the network page's list takes `?version=`,** read-only, as the components
  route does.

**Recommendation:** B. Every read of a past version then lives on that version's page or
the components route at that version, and the run page has no tabs of results left.

**Decided:** B. The version page shows the Constraints list read-only at its version, and the run page links to it. By @jdunkerley, 2026-11-07.

### 19. The draft-evaluation route, and the size above which it is not live — **Decided**

**(a) The route.**

- **Option A: `POST /runs/{id}/derived-values:calculate`,** taking `NetworkDerivedValues`
  and answering `DerivedValueResults`. It is `_calculate_run_derived_values`
  (`routes.py:3245-3261`) with the sent list in place of the stored one.
- **Option B: `POST /projects/{p}/networks/{n}/derived-values:calculate?version=`.** It
  matches the version-scoped `GET …/results/derived-values` (`routes.py:2294-2311`), but
  the page chooses a run, not a version.
- **Option C: let `derived-values:check` evaluate as well** (`routes.py:680-715`). One
  request per pause, but the check reads the current version and must stay cheap.

**(b) How the server reports the size.**

- **Option A: `DerivedValueResults` gains `is_live`,** which the server works out from the
  run's version (components times timesteps, both on the network resource,
  `schemas.py:335, 339`) against a new `http_server.live_evaluation_max_values` key. The
  page reads it with the values it already loads.
- **Option B: a frontend constant over `component_counts` and `timesteps`,** as
  `MAX_IMPORT_BYTES` repeats a server default (backend `CLAUDE.md`, "Config"). A raised
  limit then reaches no browser.
- **Option C: the route refuses above the limit with a problem slug,** and the page falls
  back to the Preview button after the first refusal.

**Recommendation:** (a) A, because the page evaluates against a run. (b) A, with the
default set from the time a full evaluation takes on Iberia, measured in the rung.

**Decided:** (a) A, `POST /runs/{id}/derived-values:calculate`. (b) A, `DerivedValueResults` gains `is_live` against the config key `http_server.live_evaluation_max_values`. By @jdunkerley, 2026-11-07.

#### Measured (decision 19(b)'s default)

The default of `http_server.live_evaluation_max_values` is **250,000** (owner decision,
2026-11-07: measure it). The measurements called `derived-values:calculate` on the git
warehouse, with one warm-up call and then nine timed calls. Each cell is the median and
the 90th percentile, in milliseconds. "Where over=time" is a statistic that sums over time.

| Network | Components | Timesteps | Values | Total | `capacity_factor()` | Where over=time |
| --- | --- | --- | --- | --- | --- | --- |
| iberia_24 | 28 | 24 | 672 | 244 / 273 | 320 / 338 | 290 / 305 |
| iberia_8760 | 28 | 8,760 | 245k | 311 / 366 | 409 / 446 | 390 / 419 |
| scigrid_24 | 3,499 | 24 | 84k | 675 / 758 | 1,463 / 1,596 | 972 / 1,091 |
| scigrid_168 | 3,499 | 168 | 588k | 1,336 / 1,451 | 2,332 / 2,486 | 1,782 / 1,846 |

- Each call has about 200 ms of fixed cost.
- The component count dominates the cost: 28 components over 8,760 timesteps (245k values)
  take 311 ms, and 3,499 components over 24 timesteps (84k values) take 675 ms.
- The machine was loaded during the measurements, so the figures are accurate to about
  30%.
- At 250,000 values a draft is live on a year of Iberia and on SciGrid-DE for a day, and is
  not live on SciGrid-DE for a week, which takes 1.3 s or more a call. The components limit
  below also refuses SciGrid-DE for a day.
- **Decided (owner, 2026-11-08):** a bound on components as well as on values. A new key,
  `http_server.live_evaluation_max_components`, defaults to **1,000**, and a draft is live
  only within both limits. The component count dominates the time, so the values limit alone
  admitted SciGrid-DE for a day (3,499 components, 0.7 to 1.5 s a call) while refusing
  nothing on a small network; Iberia for a year (28 components, 245k values, about 0.3 s)
  stays live.

### 20. Where a pinned statistic column is kept — **Decided**

- **Option A: in the type's column choice,** in the browser, as a column id such as
  `statistic:<name>` or `measure:<key>` (*(#1593)* `grid/column-chooser.tsx:14-43`).
  - No contract or stored change.
  - The choice is per framework and type, so a custom statistic another network lacks is
    left out there without a message.
  - A pin is lost with the browser's storage, as a column choice is.
- **Option B: on the network,** as a field of the derived value, such as `pin_to: <type>`.
  - It travels with the network to every browser.
  - It is a contract change, and pinning makes a new version.
  - It covers custom statistics only, so a built-in one needs Option A anyway.

**Recommendation:** A. A pin is a view choice, like every other column, and decision 1
already keeps one choice per type.

**Decided:** A. In the type's column choice, in the browser. By @jdunkerley, 2026-11-07.

### 21. Links to the removed pages — **Decided**

- **Option A: redirect them.**
  - `/runs/$id?tab=results[&type=t]` goes to the components route at the output version,
    for `t` or the first type.
  - `?tab=measures` and `?tab=derived-values` go to the Statistics page with `?run=`.
  - The version page's `?type=t` goes to the components route at that version.
  - The series page already redirects an old path this way
    (`routes/_shell/projects/$project/networks/$name/components/$type_/series/$attribute.tsx`).
- **Option B: drop them.** `readRunPageSearch` ignores an unknown tab
  (`run-page.tsx:82-92`), so an old link opens the run page on Log.

Either way the e2e journeys and the two product-tips events change.

**Recommendation:** A. Links to a run's results sit in toasts, comments and bookmarks, and
the redirect is a few lines in the route.

**Decided:** A. Redirect them. By @jdunkerley, 2026-11-07.

### 22. What memory cost makes `assign_all_duals` acceptable by default — **Decided**

- **Option A: a fixed bound.** At most 20% more peak RSS on Iberia, and no quickstart over
  the solve's memory limit. Over it, the switch stops and the numbers come to the owner.
- **Option B: the owner judges the numbers** on the measurement's PR, and the switch rung
  waits for that answer.
- **Option C: on by default only below a size** the memory estimate gives
  (`_size_estimate.py:32-37`), off above it.

**Recommendation:** A, so the switch can follow the measurement without a wait, and the
estimate is refitted with the new numbers if they move it.

**Decided:** A. At most 20% more peak RSS on Iberia, and no quickstart over the solve memory limit; above that, stop and bring the numbers to the owner. By @jdunkerley, 2026-11-07.

#### Measured (decision 8's first step)

`backend/ci_scripts/measure_duals_memory.py` solves each network through `LocalProcessSolver`
and the PyPSA solver with HiGHS, once with `assign_all_duals` False and once with
it True, in a process of its own each time, five repeats with the two settings
alternating. It reads the solve process's peak RSS from the operating system and samples its
footprint. Rerun it with `uv run python ci_scripts/measure_duals_memory.py --repeats 5` from
`backend/`. Apple M3 Max, 36 GiB, macOS 27.2, PyPSA 1.4.0, linopy 0.9.1, HiGHS 1.15.1, load
average 2.9 to 5.5 over the run. Medians, with the minimum to the maximum of the five.
Iberia is the e2e seed's network; its year repeats the seed's day of wind for 8,760 hours.
Quickstart 3 uses the committed synthetic solar year (`tests/fixtures/example_3_solar.csv`),
not model.energy's series.

| Network | Peak RSS off, MiB | Peak RSS on, MiB | Change | Footprint off to on, MiB | Solve s off to on |
| --- | --- | --- | --- | --- | --- |
| Quickstart 1 (1 hour) | 388 (388-389) | 389 (388-389) | +0.2% | 290 to 290 | 3.1 to 3.1 |
| Quickstart 2 (1 hour) | 389 (388-390) | 390 (390-391) | +0.2% | 291 to 291 | 3.1 to 3.2 |
| Quickstart 3 (8,760 hours) | 521 (520-567) | 547 (520-559) | +5.0% | 422 to 448 | 4.2 to 4.2 |
| Iberia, the seed's day | 395 (393-396) | 395 (394-397) | +0.1% | 295 to 296 | 3.3 to 3.3 |
| Iberia, a year | 748 (743-798) | 752 (748-811) | +0.6% | 649 to 653 | 3.7 to 3.7 |

The solve memory limit on this machine is 9.6 GiB (the default share of 36 GiB), and the
largest peak, 811 MiB (0.79 GiB), is Iberia's year with the duals on.

The size estimate's error against the peak footprint (estimate over measured, less one):

| Network | Estimate MiB | Error off | Error on |
| --- | --- | --- | --- |
| Quickstart 1 | 400 | +38.1% | +37.7% |
| Quickstart 2 | 400 | +37.7% | +37.3% |
| Quickstart 3 | 500 | +18.5% | +11.6% |
| Iberia, the seed's day | 401 | +35.9% | +35.7% |
| Iberia, a year | 834 | +28.5% | +27.7% |

**Verdict against decision 22: it passes.** Iberia's peak RSS rises 0.6% for a year of
hours, against a bound of 20%, and no quickstart is near the limit. The estimate over-states
both ways, by less with the duals on, so it needs no change for the switch. These networks
are small: a peak of 390 MiB is mostly the process's fixed part, so the result says the
duals cost little here, and not what they cost on a network of tens of thousands of
components, which no quickstart or the seed is. Rerun the script with such a network added
to `CASES` before relying on the result for one.

#### Measured on SciGrid-DE (owner decision, 2026-11-07)

The owner asked for a network of hundreds of buses. The script's `scigrid-de` case is PyPSA's
bundled SciGrid-DE example (585 buses, 1,423 generators, 24 hours), exported to NetCDF and
read through the composer's own file import. Five repeats with HiGHS on PyPSA 1.4.0, the two
settings alternating, with a load average of 6 to 15, so the solve times carry that noise.

| Setting | Peak RSS, MiB (min-max) | Peak footprint, MiB | Solve s |
| --- | --- | --- | --- |
| Off | 657 (621-724) | 533 | 27.6 |
| On | 663 (641-697) | 553 | 25.4 |

Peak RSS rises 0.9% and the footprint 3.8%. The size estimate is 934 MiB, which over-states
the footprint by 69% to 75%.

**Verdict against decision 22: it passes.** The rise is 0.9% against a bound of 20%, on a
network of 585 buses and 1,423 generators.

### 23. A constraint's value when constants or variables move across — **Decided**

Each solver puts every variable on one side before it adds the row. PyPSA moves every
constant to the right, and Calliope moves the right side's variables to the left. So for
`x + 5 <= 100` PyPSA reported `x` and Calliope `x + 5`, and for a constraint with
variables on both sides each reported a difference that nobody wrote.

**Decided:** the value is the left side as the person wrote it, on every framework. By
@jdunkerley, 2026-11-07. The slack is unchanged: the bound less the value for `<=`, the
value less the bound for `>=`, and 0 for an equality, which is the same number whichever
side the solver moves a term to.

How it is worked out:

- **Taken: each solver evaluates the written left side it already builds.** PyPSA keeps the
  linopy expression of the left side, aligned as the row is, and reads its `solution`,
  constant included, broadcast over the row's cells. Calliope adds the written left side as
  a global expression of its own wherever the normalised left side is not it; a left side
  that is a number alone is that number. Binding and slack still come from the compiled row.
- **Not taken: the derived-value evaluator** (`tz_ps_expressions.calculate_derived_value`)
  on the solved results. It reads the version through `VersionValues`
  (`tz_ps_expressions.version_values`), which `tz_ps_runner` declares no dependency on. It
  would also run on every results read and read the series of every quantity a per-cell
  constraint names;
  `GET …/results?series=false` reads no series by contract. It would also be a second
  implementation of the constraint's arithmetic, which could then disagree with the row
  the solver held: the PyPSA row weights a sum over time by the snapshot weightings, and
  the evaluator by `VersionValues.build_snapshot_weighting`. Both are 1 today, and nothing
  ties them.
- **Not taken: the compiled value plus the constant moved across.** It is exact only where
  the right side holds no variable. For `x + 5 >= 0.5 * x + 25` PyPSA's row is
  `0.5 x >= 20`, and no constant recovers `x + 5` from `0.5 x`.

A GlobalConstraint is not written as an expression, so its value stays the left side PyPSA
builds.

### 24. A GlobalConstraint PyPSA adds no row for — **Decided**

PyPSA adds no row for a GlobalConstraint that nothing in the network falls under, such as
a `primary_energy` limit when no carrier has a non-zero `co2_emissions`.

**Decided:** list it with no numbers, marked as not applied, with a reason the page can
show. By @jdunkerley, 2026-11-07. Each entry of `global_constraints` is a
`GlobalConstraintResult`: `ConstraintResult` with `is_applied` and `detail`, both
required. One not applied has null `value`, `slack` and `dual`, `binding` false, and
`detail` a sentence: "No carrier has a co2_emissions other than 0." for a
`primary_energy` limit, and "Nothing in the network falls under it." otherwise. The
solver writes the sentence under `global:constraint_not_applied:<name>` in the metadata.
The network page's Constraints list shows the row with empty numbers and a "Not applied"
tag with the sentence.

## Changes by package

- `contracts/openapi/core-api.yaml`: `list_components?outputs=true` (15), `results_run_id`
  on `Network` (16), value and slack on `ConstraintResult` and GlobalConstraint results
  (17), the draft-evaluation route and `is_live` (19), the `assign_all_duals` default.
- `tz_ps_http`: the `outputs` member of `ComponentPage` and its `ETag`; the constraint
  results; `POST /runs/{id}/derived-values:calculate`.
- `tz_ps_models`: `RunValueKind.VALUE` and `SLACK`; the metadata keys for value, slack and
  the results' run.
- `tz_ps_solver_pypsa`, `tz_ps_solver_calliope`: write each custom constraint's value and
  slack; PyPSA also each GlobalConstraint's.
- `tz_ps_runner`: write the results' run id; `fold.build_run_result` reads value and slack.
- `tz_ps_pypsa`: `assign_all_duals` defaults to True, as decision 22's measurement allowed.
- `src/tz_ps_composer`: the config key for live evaluation.
- `frontend/src/features/components`: output columns, the Results switch, one column
  choice, the read-only version mode, pinned statistic columns. `ComponentVersionGrid`
  goes.
- `frontend/src/features/runs`: the Results, Measures, Derived values and Constraints tabs
  go; the cards gain links; `solved-components.tsx` goes.
- `frontend/src/features/versions`: `VersionTypeRail` and the version page's grid go.
- `frontend/src/features/networks`: the Constraints list gains results; `changedSinceRun`
  reads the results' run; the Derived values section moves to the Statistics page.
- `frontend/src/features/statistics` (new): the page, the built-in table moved from
  `run-measures.tsx`, the custom list, the side-panel editor.
- `frontend/src/routes`: `?version=` on the components route, the Statistics route, the
  redirects.
- `frontend/e2e`: the journeys that open the Results tab.
- `GLOSSARY.md`: Statistic, Measure, Shadow price.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The grid's read answers each component's outputs, and a version with no solve answers its status and no values | HTTP scenario on `list_components?outputs=true`, solved and unsolved, git and PostgreSQL |
| `?outputs=true` and the plain read have different `ETag`s | HTTP scenario |
| A derived-values save keeps the results' run; an input edit clears it | HTTP scenario on the network resource |
| Each custom constraint answers its value and slack, single-row and per cell, on PyPSA and Calliope | Library tests through each solver's public solve; HTTP scenario on `GET …/results` |
| A GlobalConstraint answers its value, slack, dual and binding | HTTP scenario on a solved PyPSA network |
| A constraint's value is its left side as written, single-row and per cell, on PyPSA and Calliope (23) | HTTP scenarios with a constant beside a variable, a constant alone on the left, and variables on both sides |
| A GlobalConstraint PyPSA adds no row for is listed as not applied, with its reason (24) | HTTP scenarios on a `primary_energy` limit with no emitting carrier, and a capacity limit on a carrier nothing has |
| A GlobalConstraint not applied shows "Not applied" and its reason (24) | MSW test of the network page's Constraints list |
| A draft custom statistic is worked out against a run without a save | HTTP scenario on `POST /runs/{id}/derived-values:calculate` |
| Output columns sit after their inputs, are hidden without a solve, and blank on a drafted row only | MSW test of the components page |
| The Results switch hides every output and keeps the choice | MSW test of the components page |
| An older version opens read-only, with a Latest version link | MSW test of the components route with `?version=` |
| A derived-values save leaves the Latest run card unchanged | MSW test of the network page |
| Old run and version links land on their new pages | MSW tests of the redirects |
| The Constraints list shows Value, Slack, Dual and Binding beside each expression | MSW test of the network page |
| The editor shows the whole formula's value after a pause, or a Preview button above the size | MSW test of the Statistics page |
| A pinned statistic is a read-only column | MSW test of the components page |
| An older version's pinned statistic uses that version's definitions | MSW test of the components route with `?version=` |
| An unsolved network's picker lists the statistics | MSW test of the components page |
| No derived values are read until a statistic is pinned | MSW test of the components page |
| The quickstarts still solve and show their numbers in the grid | Playwright journeys, rewritten off the Results tab |

Every test is proven by breaking the code it pins.
