# Composable dashboards on the Visualisation tab

The design of epic #2996. Its decisions are recorded on the epic.

## Goal and scope

The Visualisation tab becomes a set of dashboards a network keeps on the server, each a grid of cards the user arranges.

- **A network has several named dashboards,** shown as tabs along the bottom of the Visualisation tab. Each is saved on the server, so it survives a browser change and is the same for everyone who opens the network.
- **Cards sit in a twelve-column grid.** A card is 1/4, 1/3, 1/2, 2/3, 3/4 or full width and a whole number of rows tall. It is moved by dragging and resized by dragging its sides or corners, and it snaps to the grid.
- **There are four kinds of card:** chart (as today), table (several formulas side by side over one grouping), metric (one number) and text (a heading and a short note).
- **A metric reads a run fact where one exists,** such as Objective, and a formula otherwise. A run fact is read from the solve and costs nothing to show on a large model.
- **A page filter applies to every card at once:** a time window and conditions on attributes most component types hold, joined to each card's own filter.
- **Editing a card opens it in full view with its settings in a resizable panel beside it.** This replaces the overlay Customise drawer. Add card opens the same screen on a new card.
- **Every network starts with two default dashboards** the backend defines for its framework: Overview, the charts of the network's inputs, and Results, the metric cards and every chart that needs a solve. Results carries `needs_results`, and a version with no solve leaves it out of the tab bar.

Out of scope, and not designed here: an AI chat panel, drill-through reports, PDF export, real-time collaboration, and cards that compare scenarios or networks. Left for later: click-to-cross-filter between cards, undo and redo beyond the Undo toast, copying a dashboard to another network, pivot tables, and Markdown in text cards.

### The design

The screenshots are drawn from the running app's own measurements. The app chrome and the metric values are real; the table figures, the column chart and the page-filter chip are invented. Where this document departs from a screenshot, this document wins.

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/dashboard.png?raw=true" alt="The Overview dashboard" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/dashboard-scrolled.png?raw=true" alt="The dashboard scrolled" width="420"> |
| The default dashboard: the badge bar, four quarter-width metric cards, a chart at 3/4 beside one at 1/4, the page controls in the title row and the dashboard tabs along the bottom. | Scrolled: a text card, three charts at 1/3 width in one row, then a table card and a chart at 1/2. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/resize.png?raw=true" alt="Resizing a card" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/tabs.png?raw=true" alt="The dashboard tabs" width="420"> |
| Resizing by a corner: the column and row guides, the snap outline and the size label. | The tabs: overflow arrows, inline rename, the tab menu, the notice for a dashboard changed elsewhere, and Undo after a delete. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/edit-chart.png?raw=true" alt="Editing a chart" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/edit-table.png?raw=true" alt="Editing a table" width="420"> |
| Customise: the chart in full view with its settings in a resizable panel. | The same screen for a table: its columns are formulas. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/add-card-menu.png?raw=true" alt="The Add card menu" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/add-metric.png?raw=true" alt="Adding a metric" width="420"> |
| Add card picks the kind of card. | A new metric, shown at the size it takes on the dashboard. A new text card uses the same screen. |

## Why this is not trivial

- **Nothing about charts is on the server today.** The card list is a browser store under `conductor:chart-lists`, schema version 3, keyed by project and network name (`frontend/src/features/visualisation/use-chart-lists.ts:8-29`). It follows a rename only because the frontend moves it (`frontend/src/features/drafts/move-on-rename.ts:16,37`), and nothing copies or removes it with the network.
- **The stored things a network already has are kept per version.** Custom constraints and derived values are fields of a version, and every edit writes a new version (`backend/src/tz_ps_conductor/project.py:1639,1676`; `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:175,190`). A dashboard that all versions share has no precedent, in either the Git document store or the PostgreSQL adapter (`adapters/outbound/git_document_store/`, `adapters/outbound/postgresql/_schema.py:122-123`).
- **`values:query` takes one formula and one filter.** `expression` is a single string and `filter` a single object (`contracts/openapi/core-api.yaml:1521,1575-1606`), and the backend builds one filtered expression and echoes it back (`backend/src/tz_ps_conductor/value_queries.py:118-179,364-402`). A gridded formula runs under a lock that lets one run at a time in the process (`value_queries.py:150`, `backend/src/tz_ps_conductor/dependencies.py:334-340`). A table of several formulas and a page filter both change this request.
- **A run holds two numbers of its own, and measures are not kept everywhere.** `Run` carries `objective` and `solve_seconds` (`contracts/openapi/core-api.yaml:3654,3663`). Per-component measures are kept by the Git and non-versioned stores but not by PostgreSQL (`json_network_warehouse.py:283-284`, `postgresql/network_warehouse.py:315-316`), which `run_measures` reports (`backend/src/tz_ps_conductor/capabilities.py:72-84`). CO₂ exists only as a frontend formula (`frontend/src/features/visualisation/constants.ts:24-25`).
- **The contract cannot land ahead of its code.** The conformance feature fails when the contract names an operation the backend does not serve (`backend/tests/features/api_contract_conformance.feature:13`), and the generated SDK is committed and checked for drift (`frontend-sdk/Makefile:29`).
- **The layout is two columns and two widths.** The grid is `grid-cols-1 @3xl:grid-cols-2` with `width: "full" | "half"` (`frontend/src/features/visualisation/visualisation-tab.tsx:391,476`, `utils.ts:88`), and a card's height comes from its content.
- **Customise is a drawer opened from four places, and full view is a dialog with no address.** The drawer opens from its trigger, from "Set up this chart", from "Add a filter" and on a card Add chart has just added (`chart-card.tsx:440,500,706`, `visualisation-tab.tsx:480`). Full view is a `Dialog` driven by local state (`chart-card.tsx:224,895-973`), and the route has no search parameters (`frontend/src/routes/_shell/projects/$project/networks/$name/visualisation.tsx:4-11`).
- **Three committed specs say the opposite of this epic.** "The list is kept in the browser, per network" and "Saving the card list on the server" is out of scope (`docs/specs/2026-11-26-network-visualisation-design.md:93,138`); "Customise stays the overlay drawer" and docking is out of scope (`docs/specs/2026-11-30-chart-card-filters-design.md:48-49,396`). Sub-issue 1's spec says which lines it replaces.

## Changes by package

- `contracts/openapi/core-api.yaml`: the dashboards resource and its card schemas; `facts` on `Run`; page conditions and a list of expressions on `ValueQuery`; the problems `dashboard-exists` and the two limits. Each part lands with the backend sub-issue that serves it.
- `backend/libs/tz_ps_models`: the dashboard and card models; run facts; `ValueQuery` with page conditions and several expressions; the default dashboards on the `Framework` protocol (`Framework.default_dashboards`).
- `backend/libs/tz_ps_datawarehouse`: a store for a network's dashboards in `git_document_store` and `postgresql`, following rename, delete and copy.
- `backend/libs/tz_ps_pypsa`, `backend/libs/tz_ps_calliope`: each framework's default dashboards.
- `backend/src/tz_ps_conductor`: `value_queries.py` for page conditions and several expressions; the dashboards use cases.
- `backend/libs/tz_ps_http`: routes, schemas and problem mapping.
- `frontend-sdk`: regenerated with each contract change.
- `frontend/src/features/visualisation`: dashboards from the server in place of `use-chart-lists.ts`; the grid, resize and tabs; the card editor in place of the Customise drawer and the full view dialog; table, metric and text cards; the page filter.
- `frontend/src/routes/.../visualisation`: an address for a dashboard and for a card being edited.
- `docs/specs`: the spec, and a note in the three specs it replaces lines of.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A network with no saved dashboard answers its framework's two defaults, Overview then Results | API scenario on `GET …/dashboards`, PyPSA and Calliope |
| A saved dashboard reads back as written, on each kind of storage | Warehouse contract test, Git and PostgreSQL |
| A stale save is refused with 412 | API scenario with an old `If-Match` |
| A name clash is 409 and a limit 422 | API scenarios |
| Dashboards follow a rename, go with a delete and come with a copy | API scenarios on the network endpoints |
| `GET /runs/{id}` lists Objective and solve time as facts | API scenario on a solved run |
| Page conditions and a card filter that matches "any" keep only components that meet both | API scenario on `values:query` |
| Several formulas answer over one grouping in one request | API scenario on `values:query` |
| The contract and the backend agree | The conformance feature |
| A card dragged to a new size snaps and is saved | Frontend test on the grid |
| Customise opens the editor at its own address and Back returns to the dashboard | Frontend route test |
| A new card is written only on Add | Frontend test on the editor |
| A dashboard changed elsewhere offers Reload and Overwrite | Frontend test with a 412 |
| The page filter reaches every card it can and marks the ones it cannot | Frontend test |

## What this replaces

Three earlier specs say the opposite of this design. Each keeps its text and gains a dated note beside the lines below. The line numbers are as each spec stands with its notes in, so "Why this is not trivial" above names the same lines a few numbers earlier.

- `docs/specs/2026-11-26-network-visualisation-design.md:89`: the four figures of the run summary. The badge bar stays, and the figures become metric cards on the default Results dashboard.
- `docs/specs/2026-11-26-network-visualisation-design.md:95-96`: "A card is 100% or 50% wide" and "The list is kept in the browser, per network". Cards sit in a twelve-column grid, and a network's dashboards are kept on the server.
- `docs/specs/2026-11-26-network-visualisation-design.md:144`: "Saving the card list on the server" is no longer out of scope.
- `docs/specs/2026-11-30-chart-card-filters-design.md:48-49`: "Customise stays the overlay drawer it is today". Customise opens the card in full view with its settings in a resizable panel beside it.
- `docs/specs/2026-11-30-chart-card-filters-design.md:401`: "Docking Customise beside the chart" is no longer out of scope.
- `docs/specs/2026-11-30-chart-export-design.md:16-17`: Full view as an item of the card's ⋯ menu that opens a dialog with a header of its own. Full view is the card editor's screen with its panel hidden, at its own address.
