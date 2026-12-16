# Composable dashboards on the Visualisation tab

The design of epic #2996. Its decisions are recorded on the epic.

## Goal and scope

The Visualisation tab becomes a set of dashboards a network keeps on the server, each a grid of cards the user arranges.

- **A network has several named dashboards,** shown as tabs along the bottom of the Visualisation tab. Each is saved on the server, so it survives a browser change and is the same for everyone who opens the network.
- **Cards sit in a twelve-column grid.** A card is 1/4, 1/3, 1/2, 2/3, 3/4 or full width and a whole number of rows tall. It is moved by dragging and resized by dragging its sides or corners, and it snaps to the grid.
- **There are four kinds of card:** chart (as today), table (several formulas side by side over one grouping), metric (one number) and Markdown (rich text the user writes in place, saved as Markdown).
- **A metric reads a run fact where one exists,** such as Objective, and a formula otherwise. A run fact is read from the solve and costs nothing to show on a large model.
- **A page filter applies to every card at once:** a time window and conditions on attributes most component types hold, joined to each card's own filter.
- **Editing a card opens it in full view with its settings in a resizable panel beside it.** This replaces the overlay Customise drawer. Add card opens the same screen on a new card.
- **Every network starts with two dashboards the frontend builds from its framework's presets:** Overview, of the network's inputs, and Results, of what a solve gives. Results says in its display that it needs results, and a version with no solve leaves it out of the tab bar. The server holds no starting layout: a network that has saved nothing answers no view.
- **A starting layout lists its cards in order, each a preset or a run fact, at its own size** (`frontend/src/features/visualisation/starting-layouts.json`; the server owns the starting views since `2026-12-09-server-owned-starting-views-design.md`, and each framework package ships them as `starting_views.json`). An entry may also set any field of its card's kind, such as a chart's type, a metric's trend or a table's sort and total, over what the preset draws. A preset the server does not offer is left out. For PyPSA:
  - Overview: four metrics (installed capacity, storage energy, line capacity, peak demand), installed capacity by carrier, capacity by bus, demand by bus, availability, a table of generator assumptions by carrier (means), a table of storage by carrier, line capacity and link capacity.
  - Results: four metrics (the objective, CO₂ and total curtailment with their trends, peak line loading), generation by bus and carrier (one small chart per bus), demand by bus, nodal prices, installed capacity, investment cost, the uncurtailed capture price by bus (one small chart per carrier, so prices are never stacked), average curtailment by bus, energy flow per line and per link, line flows over time, price spread by bus, generation share, and a table of generation by carrier.
  - Capture price and average curtailment by bus read only generators whose availability varies over time, as the curtailment measure also counts a thermal plant's unused capacity. Capture price leaves out a generator with no available energy. Price spread is over the whole period.
  - Peak line loading has no trend: a formula kept over time is reduced over time by its mean, so only the collapsed formula gives the peak.

Out of scope, and not designed here: an AI chat panel, drill-through reports, PDF export, real-time collaboration, and cards that compare scenarios or networks. Left for later: click-to-cross-filter between cards, undo and redo beyond the Undo toast, copying a dashboard to another network, and pivot tables.

### The design

The screenshots are drawn from the running app's own measurements. The app chrome and the metric values are real; the table figures, the column chart and the page-filter chip are invented. Where this document departs from a screenshot, this document wins.

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/dashboard.png?raw=true" alt="The Overview dashboard" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/dashboard-scrolled.png?raw=true" alt="The dashboard scrolled" width="420"> |
| The default dashboard: the badge bar, four quarter-width metric cards, a chart at 3/4 beside one at 1/4, the page controls in the title row and the dashboard tabs along the bottom. | Scrolled: a Markdown card, three charts at 1/3 width in one row, then a table card and a chart at 1/2. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/resize.png?raw=true" alt="Resizing a card" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/tabs.png?raw=true" alt="The dashboard tabs" width="420"> |
| Resizing by a corner: the column and row guides, the snap outline and the size label. | The tabs: overflow arrows, inline rename, the tab menu, the notice for a dashboard changed elsewhere, and Undo after a delete. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/edit-chart.png?raw=true" alt="Editing a chart" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/edit-table.png?raw=true" alt="Editing a table" width="420"> |
| Customise: the chart in full view with its settings in a resizable panel. | The same screen for a table: its columns are formulas. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/add-card-menu.png?raw=true" alt="The Add card menu" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/add-metric.png?raw=true" alt="Adding a metric" width="420"> |
| Add card picks the kind of card. | A new metric, shown at the size it takes on the dashboard. |

### The Markdown card

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/markdown-add-menu.png?raw=true" alt="The Add card menu with Markdown" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-composable-dashboards/markdown-editor.png?raw=true" alt="Editing a Markdown card" width="420"> |
| Add card: the fourth item is Markdown. | A new Markdown card: typed into in place, the toolbar along its top, no settings panel. |

- **The kind is "Markdown" everywhere:** the Add card item, with the line "Headings, lists, tables and links", "New Markdown" in the editor's top bar, and the stored `display.kind: "markdown"`. The panel stores `display.markdown`, the editor's Markdown, at most 10,000 characters; `query` is null. A panel whose `markdown` is not a string, or one of the earlier `text` kind, reads as a card this build cannot draw.
- **The editor has no settings panel.** The card is shown alone, at the width it takes on the dashboard, and the user types into it. A toolbar along its top holds, in groups: Undo and Redo; Heading ▾ (Paragraph, Heading 1 to 3), List ▾ (Bulleted, Numbered, Task), Quote and Code block; Bold, Italic, Strikethrough, Code and Link; Insert a table (3 by 3 with a header row) and Insert a divider. Each is an icon button with a tooltip naming it and its shortcut, pressed while its format is at the cursor; Link opens a URL field.
- **Markdown shortcuts work as they are typed,** and pasted Markdown becomes rich text. An empty last line shows "Type # and a space for a heading, or - and a space for a list". The only text under the card is its count, "574 of 10,000 characters", aligned with the card's left edge; typing past the limit is refused. Add is disabled while the card is empty.
- **On the dashboard the card is drawn read-only from the same extensions,** white with the card border and radius, its grip and ⋯ at the top right on hover and focus. The editor's code loads only when a dashboard has a Markdown card. The card is sized like any other card, in whole rows, and its text scrolls when it is taller than the card; it starts at 1/2 width by 7 rows and can be as small as 1/4 by 1 row. Text is styled as `prose prose-sm prose-stone`, headings semibold at 24, 18 and 16 px; a code block or table wider than the card scrolls sideways.
- **Its menu offers Edit in place of Customise,** and no Full view.
- **Links open in a new tab** with `rel="noreferrer"`, and only `http:`, `https:` and `mailto:` become links. HTML in pasted or stored Markdown never runs, and no image is drawn.
- **The card's name is the text of its first heading,** else of its first non-blank line, without its Markdown and cut to 80 characters with an ellipsis. It is the card's accessible name and its name in menus and the editor's top bar.
- Out of scope: images, underline, text alignment, sub- and superscript, run values inside the text, and printing or exporting a dashboard.

## Why this is not trivial

- **Nothing about charts is on the server today.** The card list is a browser store under `conductor:chart-lists`, schema version 3, keyed by project and network name (`frontend/src/features/visualisation/use-chart-lists.ts:8-29`). It follows a rename only because the frontend moves it (`frontend/src/features/drafts/move-on-rename.ts:16,37`), and nothing copies or removes it with the network.
- **The stored things a network already has are kept per version.** Custom constraints and derived values are fields of a version, and every edit writes a new version (`backend/src/tz_ps_conductor/project.py:1639,1676`; `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:175,190`). A dashboard that all versions share has no precedent, in either the Git document store or the PostgreSQL adapter (`adapters/outbound/git_document_store/`, `adapters/outbound/postgresql/_schema.py:122-123`).
- **`values:query` takes one formula and one filter.** `expression` is a single string and `filter` a single object (`contracts/openapi/core-api.yaml:1521,1575-1606`), and the backend builds one filtered expression and echoes it back (`backend/src/tz_ps_conductor/value_queries.py:118-179,364-402`). A gridded formula runs under a lock that lets one run at a time in the process (`value_queries.py:150`, `backend/src/tz_ps_conductor/dependencies.py:334-340`). A table of several formulas and a page filter both change this request.
- **A run holds two numbers of its own, and measures are not kept everywhere.** `Run` carries `objective` and `solve_seconds` (`contracts/openapi/core-api.yaml:3654,3663`). Per-component measures are kept by the Git and non-versioned stores but not by PostgreSQL (`json_network_warehouse.py:283-284`, `postgresql/network_warehouse.py:315-316`), which `run_measures` reports (`backend/src/tz_ps_conductor/capabilities.py:72-84`). CO₂ exists only as a frontend formula (`frontend/src/features/visualisation/constants.ts:24-25`).
- **The contract cannot land ahead of its code.** The conformance feature fails when the contract names an operation the backend does not serve (`backend/tests/features/api_contract_conformance.feature:13`), and the generated SDK is committed and checked for drift (`frontend-sdk/Makefile:29`).
- **The layout is two columns and two widths.** The grid is `grid-cols-1 @3xl:grid-cols-2` with `width: "full" | "half"` (`frontend/src/features/visualisation/visualisation-tab.tsx:391,476`, `utils.ts:88`), and a card's height comes from its content.
- **Customise is a drawer opened from four places, and full view is a dialog with no address.** The drawer opens from its trigger, from "Set up this chart", from "Add a filter" and on a card Add chart has just added (`chart-card.tsx:440,500,706`, `visualisation-tab.tsx:480`). Full view is a `Dialog` driven by local state (`chart-card.tsx:224,895-973`), and the route has no search parameters (`frontend/src/routes/_shell/projects/$project/networks/$name/visualisation.tsx:4-11`).
- **Three committed specs say the opposite of this epic.** "The list is kept in the browser, per network" and "Saving the card list on the server" is out of scope (`docs/specs/2026-11-26-network-visualisation-design.md:93,138`); "Customise stays the overlay drawer" and docking is out of scope (`docs/specs/2026-11-30-chart-card-filters-design.md:48-49,396`). Sub-issue 1's spec says which lines it replaces.

## On the server

The server names the resource for the data it holds: a dashboard is a **view** and a card a **panel**, so the routes are `GET POST …/networks/{n}/views`, `GET PUT DELETE …/views/{view}`, `POST …/views:reorder` and `GET /frameworks/{f}/view-presets`. The words on screen stay dashboard and card.

- **A view is `{id, name, revision, display, panels}`.** `name` is 1 to 60 characters, unique ignoring case and stored trimmed. `display` is an object the server stores whole and never reads; whether the view needs a solve's results lives there. A network keeps at most 12 views, never loses its last, and a reorder names every id once. `revision` is a random hex that moves on any change to the view and is its `ETag`; an `If-Match` that names an older one is 412 `precondition-failed`.
- **A panel is `{id, query, display}`.** `query` is what the panel reads, in the words of `POST …/values:query`: `component_type`, `expression` or two to 24 `expressions`, `group_by`, `filter` (`ValueFilter`), `aggregate` and `over_time`, never `time` or `page_conditions`, which the page supplies. It is null for a panel that reads no values, such as a Markdown card or a run fact. A save checks its types alone; a formula is checked when it runs through `values:query`. `display` is how the client draws the panel: its kind, size, chart type, which grouping key is the axis, colour or facet, its limits, a table's sort, total and row filter, a title, a run fact's name, a Markdown card's text. The server stores it and never reads it, so a new chart type needs no backend release.
- **A view holds at most 40 panels and 256 KiB** as stored, in JSON; a larger one is 413 `view-too-large`. No text anywhere in it, a key of a `display` included, holds the NUL character.
- **A preset is `{id, title, query}`:** a quantity worth reading about a network of the framework, and nothing about how to draw it. PyPSA offers twenty-seven charts, seven formula metrics and four tables, a table's query holding its columns' `expressions` over one shared aggregate; another framework offers none. Each preset keeps its id, so the frontend's starting layout can name it.
- **The PostgreSQL row's `write_count`** counts its saves and guards a save against a lost race. It never reaches a client.

## Changes by package

- `contracts/openapi/core-api.yaml`: the views resource, `View`, `Panel`, `PanelQuery` and `ViewPreset`; `facts` on `Run`; page conditions and a list of expressions on `ValueQuery`; the problems `view-exists`, `view-not-found`, `too-many-views`, `last-view` and `view-too-large`. Each part lands with the backend sub-issue that serves it.
- `backend/libs/tz_ps_models`: the view and panel models (`view.py`), the query fields a panel shares with `values:query` (`query_body.py`); run facts; `ValueQuery` with page conditions and several expressions; `Framework.view_presets`.
- `backend/libs/tz_ps_datawarehouse`: the `ViewWarehouse` port, a store for a network's views (`views.json` beside `network.json`, the `network_views` table) in `git_document_store` and `postgresql`, following rename, delete and copy.
- `backend/libs/tz_ps_pypsa`: its presets as queries (`presets.py`).
- `backend/src/tz_ps_conductor`: `value_queries.py` for page conditions and several expressions; the views use cases (`views.py`).
- `backend/libs/tz_ps_http`: routes, schemas and problem mapping.
- `frontend-sdk`: regenerated with each contract change.
- `frontend/src/features/visualisation`: dashboards from the server in place of `use-chart-lists.ts`; the grid, resize and tabs; the card editor in place of the Customise drawer and the full view dialog; table, metric and Markdown cards; the page filter.
- `frontend/src/routes/.../visualisation`: an address for a dashboard and for a card being edited.
- `docs/specs`: the spec, and a note in the three specs it replaces lines of.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A network with no saved view answers none and writes nothing | API scenario on `GET …/views` |
| A display reads back unchanged, a view over 256 KiB is 413 and a NUL anywhere in it is 422 | API scenarios on `POST` and `PUT …/views` |
| A preset carries a title and a query and no drawing | API scenario on `GET /frameworks/pypsa/view-presets` |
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
| A Markdown card stores what is typed as Markdown and draws it read-only, running no HTML | Frontend tests on the Markdown card |
| A dashboard changed elsewhere offers Reload and Overwrite | Frontend test with a 412 |
| The page filter reaches every card it can and marks the ones it cannot | Frontend test |

## What this replaces

Three earlier specs say the opposite of this design. Each keeps its text and gains a dated note beside the lines below. The line numbers are as each spec stands with its notes in, so "Why this is not trivial" above names the same lines a few numbers earlier.

- `docs/specs/2026-11-26-network-visualisation-design.md:89`: the four figures of the run summary. The badge bar stays, and the figures become metric cards on the Results dashboard the frontend starts a network with.
- `docs/specs/2026-11-26-network-visualisation-design.md:95-96`: "A card is 100% or 50% wide" and "The list is kept in the browser, per network". Cards sit in a twelve-column grid, and a network's dashboards are kept on the server.
- `docs/specs/2026-11-26-network-visualisation-design.md:144`: "Saving the card list on the server" is no longer out of scope.
- `docs/specs/2026-11-30-chart-card-filters-design.md:48-49`: "Customise stays the overlay drawer it is today". Customise opens the card in full view with its settings in a resizable panel beside it.
- `docs/specs/2026-11-30-chart-card-filters-design.md:401`: "Docking Customise beside the chart" is no longer out of scope.
- `docs/specs/2026-11-30-chart-export-design.md:16-17`: Full view as an item of the card's ⋯ menu that opens a dialog with a header of its own. Full view is the card editor's screen with its panel hidden, at its own address.
