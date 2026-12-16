# The statistics table

The decisions are under Decisions below. File and line references are at `e2df99e1e`.

## Goal and scope

A network's statistics get their own table again, on a **Statistics** tab, as the old Conductor frontend had it (its Statistics page, deleted in #2684, `1c1197e7b`). The table shows the built-in statistics grouped as the user chooses, and the network's custom statistics. The user can add, edit and delete a custom statistic there in a few steps. Statistics leave the Components tab's grid (and the Map's component table, which uses the same grid).

While here, output columns in the component grids get a background fill, so they are easy to tell from the inputs they sit beside.

**Out of scope:** a statistics builder that composes an expression from pick-lists (a possible follow-up, decision 5); a run picker (the new frontend has no runs list); any change to how statistics are computed on the server; Visualisation's card formulas, which belong to their cards.

The owner's request was cut off after "to make it easier to identify the"; this design reads it as "identify the output columns".

## Why this is not trivial

- **Statistics are woven into the grid today.** They are grid columns, `measure:<name>` and `statistic:<name>` (`frontend/src/features/components/utils.ts:1653-1708`), under a "Statistics" band (`component-grid.tsx:1168-1190`), in a built-in **Statistics** column view (`column-views.ts:90-93`, gating `use-column-views.ts:289-355`), and in the column chooser's "Statistics" and "Your measures" groups (`column-chooser.tsx:119-129`). The Map's component table shows them too (`map-table.tsx:26, 298, 572`). Saved views and stored column choices in the browser name those columns (`use-column-choice.ts`, `use-saved-views.ts`).
- **The read behind them is shared.** The network-at-the-rows'-version read (`use-column-views.ts:129-150`) also feeds the series hover card's run and timesteps (`components-page.tsx:603-625, 1828-1836`); removing statistics must keep it.
- **Built-in and custom statistics have different shapes.** Built-ins come from `POST /runs/{id}/measures:query` with `group_by` and `filters` (`contracts/openapi/core-api.yaml:5074-5110`), so they regroup by component, type, carrier, bus (PyPSA) or node, tech (Calliope) (`measure_keys`, `core-api.yaml:3239-3244`; `tz_ps_calliope/constraints.py:58`). Custom statistics are the network's **derived values** (`DerivedValue {name, expression, unit?, description?}`, `core-api.yaml:531-552`), whose results come per component, per timestep or as one figure (`DerivedValueCells`, `:1489-1530`). A ratio such as a capacity factor cannot be summed by carrier, so custom statistics cannot share a regrouped table.
- **Nothing in the new frontend writes derived values yet.** `PUT …/derived-values` saves a new version that keeps the parent's results (`core-api.yaml:6613-6630`); `derived-values:check` checks without a draft (`:6761`); `runs/{id}/derived-values:calculate` previews unsaved ones, live when `is_live` (`:10134-10146`, `:1426-1469`). The draft has only a constraints part (`drafts/store.ts:1217`), and `ComponentBatch` carries no derived values (`core-api.yaml:3059-3096`).
- **Results are gated.** A version shows results only when it holds a successful solve (`results_run_id`). Built-in measures need the `run_measures` capability, which `capabilities.py:72-84` maps from the warehouse's flag and the PostgreSQL warehouse sets false (`tz_ps_datawarehouse/adapters/outbound/postgresql/network_warehouse.py:332`). Their read polls while the run is `measures_computing` (`use-statistic-values.ts:67-72`; backfill bookkeeping `:194-247`). The version's derived-values read returns empty backfill lists even while its run is still computing measures (`core-api.yaml:1449`), so custom statistics need their own refresh rule.
- **A results-keeping save breaks the run's reads on the JSON warehouse.** A solve records its output version on the run (`tz_ps_runner/worker.py:571`). A derived-values save keeps the run values but writes the record under a fresh version id (`git_document_store/json_network_warehouse.py:510-516`). `measures:query` and `derived-values:calculate` look the run's results up at the version the run wrote (`tz_ps_runner/runner.py:329-330, 335`), and the warehouse refuses any version but its current one (`json_network_warehouse.py:1388-1389`). So after a custom statistic is saved, the built-in table and the preview answer "results expired" until the next solve. This already happens to a network an API client saved derived values on.
- **A new tab touches routing rules.** Tabs are Overview, Map, Components, Visualisation, History (`features/shell/network-tabs.tsx:31-36`); each has one URL segment, with earlier versions at `versions/$version/<tab>` (`frontend/CLAUDE.md:90-93`).
- **A fill fights the grid's own washes.** Outputs are styled only by text colour today (`component-grid.tsx:1137`, `constraints/use-constraint-results.ts:179`, `use-global-constraint-results.ts:114`). The grid washes a range or a ticked row through an unlayered theme part (`data-grid/theme.ts:35`) and has a row hover colour (`:67`); a Tailwind `bg-*` cell class sits in `@layer utilities`, so a fill must be a theme part with an explicit order to leave range, tick and hover visible. No fill token exists (`styles.css:147-221` light, `:223+` dark).
- **A visual change needs design shots,** light and dark, side by side (`frontend/CLAUDE.md:160-169`).

## Decisions

Settled with the owner on 6 December 2026. Each lists its options and the one chosen.

1. **Where the statistics table lives.** Chosen: **D**, a statistics table on the Overview below the map.
   - A: a new Statistics tab, between Components and Visualisation.
   - B: inside Visualisation, as a fixed dashboard or table card.
   - C: an Overview card that opens a drawer.
   - D: a Statistics card on the Overview, between Network and Constraints, at the version the Overview shows.
1a. **Whether the Overview card is the whole table or a summary of a Statistics tab.** Chosen: **C** (owner, 2026-12-08; was B).
   - A: the whole table on the Overview; no new tab or route.
   - B: a summary card at one grouping (by carrier) with the custom statistics; **Open table** goes to a Statistics tab with every Group by key, filters and every measure.
   - C: a card laid out as the Constraints card is, with no Export CSV, Group by or table. Unsolved, it says only "No solve yet." ("No solve wrote this version's results." at an earlier version). Solved, a **Built-in** section lists the run's objective and four network totals (`optimal_capacity`, `supply`, `capex` and `opex` where the framework has them, any gap filled with its other measures in their own order), each with its unit (none for `currency`) and an ⓘ with its description, then **All N** for the framework's measures; a **Custom** section, shown only when the network holds custom statistics, lists each with its value and unit and an ⓘ with its expression, with no actions menu: editing and deleting are on the Statistics tab only. Every row and **Open table** go to the Statistics tab. Money units (`currency`, `cost`) are not shown on the card, and a solve whose results have expired still shows the Objective row, which comes from the run record.
2. **Whose results the table shows.** Chosen: **A**.
   - A: the tab's version's results; an earlier version is read-only at `versions/$version/statistics`.
   - B: a run picker, as the old page had.
3. **The table's rows and columns.** Chosen: **A**.
   - A: the old layout: a built-in table grouped by **Group by**, with filters per key, the measures as columns and Export CSV, and a **Custom statistics** section below, each shown by its shape.
   - B: one grid with components as rows and every statistic as columns.
   - C: rows are statistics, each opening its breakdown.
4. **Where a custom statistic is saved.** Chosen: **A**.
   - A: straight to the network with `PUT …/derived-values` and If-Match, a new version that keeps the solve's results. No contract change.
   - B: a draft part saved with Save version; needs `ComponentBatch.derived_values` in the contract, backend and SDK.
   - C: in the browser or a project library.
5. **What a custom statistic is.** Chosen: **A**.
   - A: an expression in the existing language, mode `"derived"`, edited in a side panel with the `ExpressionEditor` and checked by `derived-values:check`.
   - B: a builder that writes an A expression; it can follow as an add-on.
   - C: a PyPSA statistics method with a group-by, outside the language.
6. **Whether statistics stay in the component grids at all.** Chosen: **A**.
   - A: remove them all from Components and the Map's table. Saved views and column choices that name them drop those names quietly.
   - B: drop the view but keep per-component statistics pinnable from the column chooser.
   - C: keep everything and add the tab.
7. **Framework support.** Chosen: **A**.
   - A: PyPSA and Calliope, each grouping by its own `measure_keys` with its own units.
   - B: PyPSA only.
8. **The output-column fill.** Chosen: **A**.
   - A: every output cell in the component grids and the custom and global constraints' results columns, cells only, keeping the secondary text colour, as a themed token applied by a data-grid theme part ordered under the range, tick and hover washes.
   - B: component outputs only.
   - C: A plus the header cells.
9. **One name.** Chosen: **A**.
   - A: "Custom statistic" everywhere, replacing the chooser's "Your measures" and History's "Derived values".
   - B: leave the existing labels.
10. **How a solve's results stay readable after a results-keeping save.** Chosen: **A**.
    - A: the run's reads follow the network while it still carries that run's values; a save that drops the run values still answers "results expired".
    - B: a results-keeping save records the new version on the run.
    - C: the frontend reads by version, not by run, through new routes.
11. **How a custom statistic with both dimensions shows.** Chosen: **A**.
    - A: a component picker, keyed by component type and name, shows that component over time; the CSV writes every component with a component type column.
    - B: a matrix of components by timesteps.
12. **What keeps Save off in the custom statistic panel.** Chosen: **A**.
    - A: only the check gates Save. A preview problem is shown but does not keep Save off.
    - B: the preview gates Save too.
13. **A saved view left with no columns once statistics leave the grid.** Chosen: **A**.
    - A: it is removed quietly with the statistics.
    - B: it opens with the identity columns alone.
    - C: it stays offered, disabled, with its reason.
14. **The table while another grouping is read.** Chosen: **A** (owner, 2026-12-08).
    - A: the table shown dims and is marked busy, with no note.
    - B: it also says "Updating the table…".

## Changes by package

- `frontend/src/styles.css`, `frontend/src/components/data-grid/theme.ts`: the output fill token and theme part (decision 8).
- `frontend/src/features/components/component-grid.tsx`, `features/constraints/use-constraint-results.ts`, `use-global-constraint-results.ts`: apply the fill.
- `frontend/src/features/networks/network-overview.tsx`: the Statistics card below the Network card, at the version the Overview shows (decisions 1, 1a). `features/statistics/statistics-card.tsx` and `built-in-totals.tsx` draw it, with the list parts it shares with the Constraints card in `features/networks/overview-list.tsx`.
- `frontend/src/routes/_shell/projects/$project/networks/$name/` (and its `versions/$version/`): the Statistics tab's route, which the card's Open table opens; `features/shell/network-tabs.tsx`, `tab-links.ts`: the tab.
- `frontend/src/features/statistics/` (new): the built-in table (Group by, filters, CSV, unsolved, computing and unavailable states), the custom statistics list, and the custom statistic panel. Takes `measureLabel`, `isOffered` and the measures polling out of `features/components/use-statistic-fields.ts` and `use-statistic-values.ts`.
- `frontend/src/features/components/`: remove statistics from the grid, the column views, the chooser and the Map's table; drop stored names quietly; keep the network-at-the-rows'-version read for the series hover card.
- `frontend/src/features/history/compare-table.tsx`: the label (decision 9).
- `frontend/CLAUDE.md`: the tab URL rule.
- `frontend/e2e/`: the statistics journey; `column-views.spec.ts` loses its statistics steps.
- `docs/specs/2026-12-06-statistics-table-design.md`: the design, committed with rung 1.
- `backend/libs/tz_ps_runner/` (and the warehouse's run-values version check, per decision 10): a solve's results stay readable after a results-keeping save. No contract change under decisions 4A and 10A.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Output cells (component grids, constraints' results) carry the fill in light and dark; a range, a ticked row and hover still show over it | Page test on the components and constraints pages; screenshots light and dark |
| The Overview shows the Statistics card between the Network and Constraints cards: "No solve yet." alone before a solve; after one, the objective and four totals with All N, and the custom statistics only when there are any, with no actions; an earlier version's Overview shows that version's, read only (decision 1a, C) | Page test on the Overview (PyPSA and Calliope fixtures) |
| The Statistics tab opens at its URL and at an earlier version's URL, between Components and Visualisation | Route test |
| An unsolved version, a computing one and a server without `run_measures` each show their state | Page test with MSW handlers |
| The built-in table groups by component, component type and each `measure_keys` key, filters by key, and exports CSV | Page test (PyPSA and Calliope fixtures) |
| Each custom statistic shows by its shape (a figure, by component, over time), with its problem when it fails | Page test |
| Add, edit and delete a custom statistic: the check refuses an error, the value previews, Save writes a new version that keeps results; a 412 asks to reload; an earlier version is read only | Page test with `derived-values:check`, `:calculate` and `PUT` handlers |
| Components and the Map's table show no statistics; a saved view naming one still opens, without it; the series hover card still reads its run | Page tests (from `statistic-columns.test.tsx`, `saved-statistic-views.test.tsx`, `map-table-views.test.tsx`) |
| End to end: solve, read the card's totals, open Statistics, add a custom statistic, read its value on the tab and the card | Playwright journey on a real backend |
