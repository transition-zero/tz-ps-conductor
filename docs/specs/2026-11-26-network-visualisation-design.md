# Network Visualisation, Phase 1, part 2 of 2: the Visualisation tab and its query

The design of epic #2578. Its decisions are recorded on the epic.

## Goal and scope

In `frontend-next/`, a network's **Visualisation** tab (`/projects/$project/networks/$name/visualisation`, and `versions/$version/visualisation` for an earlier version) stops being a placeholder. A modeller sees a list of chart cards over the version they are viewing: input charts always, result charts once the version holds results. They change any card, add their own, write a formula for a card's value, and arrange the list.

The tab is the design prototype's Visualisation page, with the expression language in one place: the Value field.

Two pieces, in build order:

1. **One read-only route,** `values:query`, that works a formula out, groups it, reduces it over time and answers only the numbers a chart draws.
2. **The tab,** in `frontend-next/src/features/visualisation/`, which asks the route and draws with the chart system of #2577.

<img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/phase-1/tab.png?raw=true" alt="Mock-up: the tab" width="820">

*Mock-up, invented data on SciGRID Germany. A formula prints after an ƒ in a card's caption.*

### The route

`POST /projects/{project}/networks/{name}/values:query?version=…`

| Request field | Meaning |
| --- | --- |
| `expression` | A formula in the expression language. `Generator.p_nom` and `supply(Generator)` are formulas too, so there is no other kind of value |
| `group_by` | An ordered list of zero to three keys: `time` (first only), `component`, `component_type`, or an attribute the matched components hold as one text or yes/no value, such as `carrier` or `bus`. An empty list answers one number |
| `aggregate` | `sum` (default), `mean`, `max` or `min`: how the components of one group combine |
| `over_time` | `sum` or `mean`: how time steps reduce, inside a bucket or over the whole window. Left out, the server takes `sum` for an energy and `mean` for a power, as the language's own check tells them apart |
| `time` | `{offset, limit, bucket_starts}`: the window by snapshot index, and the first snapshot of each bucket. Left out: the whole period, one point per snapshot |
| `limits` | By key name, `{count, other}`: keep the largest `count` groups, and whether the rest combine into one more group |
| `split_by_sign` | With `aggregate: sum`, answer positive and negative contributions apart |

```jsonc
// Request: dispatch over time, coloured by carrier, daily
{ "expression": "Generator.p",
  "group_by": ["time", "carrier"],
  "aggregate": "sum",
  "time": { "offset": 0, "limit": 8760, "bucket_starts": [0, 24, 48] },
  "limits": { "carrier": { "count": 2, "other": true } },
  "split_by_sign": true }

// Response 200
{ "version_id": "v8", "results_run_id": "run_01JD3K",
  "expression": "Generator.p", "unit": "MW",
  "varies_over_time": true, "component_types": ["Generator"],
  "aggregate": "sum",
  "time": { "offset": 0, "limit": 8760, "reduced_by": "mean", "starts": [0, 24, 48] },
  "keys": [ { "by": "carrier", "values": ["wind", "gas"], "total": 9, "has_other": true } ],
  "series": [
    { "groups": [0], "values": [410.5, 388.0, 402.1], "negative": [0, 0, 0] },
    { "groups": [1], "values": [120.0, 180.4, 95.3],  "negative": [0, 0, 0] },
    { "groups": [2], "values": [33.1, 30.9, 35.0],    "negative": [-12.4, -8.0, -15.1] } ] }
```

- **The route and its fields are named for the data, not for a picture.** The server draws nothing. The browser decides which key is the x axis, which the colour and which the panel.
- **A series is positional.** It runs along the first key and is one combination of the others, named by its index into each key's `values`; the index one past the last is "Other". `total` is the number of groups before the limit, and `has_other` says whether one more group holds the rest. A client cannot work either out from a truncated answer.
- **Order.** Components combine first, inside each time step; time reduces second. Groups rank by the sum of their absolute values.
- **`unit`** is the attribute's or measure's unit when the formula is one plain reference, and null otherwise. `results_run_id` is null when the formula read no result.
- **Before a solve,** a formula of inputs alone answers on any version. One that reads a result answers 409 `network-not-solved`.
- **Errors:** 404 for a missing project, network or version; 409 `network-not-solved`; 422 `invalid-derived-values` for a formula the language refuses, with its message and position; 422 `validation-failed` for any other bad body, such as a key the components do not hold; 422 `query-too-large` (new); 501 `measures-not-kept` where storage keeps no measures.

### How the server answers it

1. It parses and checks the formula with the expression library, as saving a custom statistic does.
2. **A plain measure,** such as `supply(Generator)` with `aggregate: sum`, goes to the grouped run-values read that `measures:query` already uses, which sums in storage.
3. **Anything else** is counted first: for each reference the formula reads, matched components × time steps. Over the limit (decision 3) it is refused as `query-too-large` before anything is read.
4. The expression engine works the formula out to a grid of component × time step, in memory. One evaluation runs at a time.
5. One new module groups that grid by the keys, combines the components, reduces over time by the engine's own weighting, keeps the largest groups and splits by sign.
6. An answer of more than 200,000 numbers is refused as `query-too-large`.

Nothing changes in storage, in the warehouse ports or in the expression engine.

**Measured** on a synthetic network of the 2019 zonal network's size (2,643 generators × 8,760 snapshots, 23.2 million values), 24 and 25 November 2026:

| Step | Cost |
| --- | --- |
| Read one whole component × time grid from parquet into numpy | about 1.1 s, plus about 0.3 s to extract the partition on git storage |
| A two-grid formula, grouped by carrier and bucketed to daily | 0.31 s |
| Peak memory for the two-grid case | 3.8 GiB |
| The fixed cost of the grouped run-values read, from two row-by-row inserts | about 0.8 s of every request; 2 ms as single statements |
| Extracting the whole run-values file on git storage, for a measure | about 1.6 s |

So time is acceptable and memory is the cost. A formula over every generator for a full year of a network that size needs gigabytes, which is why step 3 counts first and step 4 runs one at a time. Sub-issue 1 repeats the measurement through the real route.

### The page

- **One list of cards.** No Pre-solve, Post-solve or All switch. Result charts come first, then input charts.
- **A run summary leads the tab** when the version has results: the run's status, solver, when it was solved, solve time and snapshot count, then four figures: Objective, CO₂, Curtailment and Peak line loading. The last three are formulas.

  > **Replaced on 2 December 2026.** The four figures become metric cards on the network's default dashboard, and the badges stay. See `docs/specs/2026-12-02-composable-dashboards-design.md`.

- **A version with no results** shows input charts only, and one line says how many result charts are hidden.
- **Add chart** ends the list. It appends a blank card, scrolls to it and opens Customise on Component.
- **A card is 100% or 50% wide.** Two half-width cards share a row where the list is wide enough. Cards are reordered by dragging, or with Move up and Move down.
- **The list is kept in the browser, per network.** A chart always reads the version being viewed.

  > **Replaced on 2 December 2026**, with the line above it. Cards sit in a twelve-column grid, and a network's dashboards are kept on the server. See `docs/specs/2026-12-02-composable-dashboards-design.md`.

- **A card fetches and mounts when it nears the viewport,** two requests at a time.

### A card

- **Header:** a drag handle, the component type's glyph and plural name, the title, then the time window button (charts over time), Share y-axis (faceted charts), Customise, Show data, Full view and the ⋯ menu.
- **Title:** a default chart keeps its preset title until an option changes; then the title is written from the options ("Dispatch over time, coloured by carrier, per bus"). A title cannot be typed.
- **Caption** under the chart: the method in words ("Sum of p across components, daily"). A formula that is not one plain reference prints after an ƒ, on one line and whole on hover.
- **⋯ menu:** Half width or Full width, Move up, Move down, Duplicate, Reset to preset (on a changed default), Remove.
- **Show data** opens a table under the chart in the same card. **Full view** fills the window with one card.
- **The header folds by the card's own width,** a container query on the card, never the viewport or the card's grid span. From 672px (`@2xl`) Customise and Show data carry their labels. From 448px (`@md`) to 671px they are icons with a tooltip, and the changed-from-preset dot sits on the Customise icon's corner ("Customise · changed from preset"). Below 448px the component's name leaves the header, its glyph's tooltip gives it, and Show data and Full view move to the top of the ⋯ menu. The title truncates last, whole on hover.

### Customise

A drawer on the right, 426px wide and not modal, so the chart stays in view and redraws as an option changes. Every change applies at once; there is no Done. The footer holds Reset to preset on a default chart. The drawer closes on ✕, Escape, the card's Customise or a click outside it.

| Option | Choices |
| --- | --- |
| Component | The component types this network has components of |
| Value | Every numeric attribute of the type, as "Label (key) · unit", under its group, searchable; with results, output attributes and the framework's measures too; then a **Calculated** group of preset formulas, the network's **custom statistics**, and **Write a formula…** |
| X axis | Time (when the value varies over time), a grouping such as Carrier or Bus, Each component, or None for one position (not on a Pie, whose slices are its X axis) |
| Colour by | None, or a grouping not on the X axis |
| Facet by | None, or a grouping not used by X or Colour |
| Aggregation | Sum, Average, Maximum, Minimum |
| Time resolution | As modelled (the default), Daily, Weekly, Monthly where the window allows |
| Chart type | Bar, Column, Stacked column, Pie, Line, Area, Stacked area, Stacked line |

Every entry in the Value list is a formula underneath: picking Capacity on Generators sends `Generator.p_nom`. **Write a formula…** at the foot of the Value list, and **Edit formula** under the Value once a formula is the value, swap the drawer's body to a formula view in the same drawer: a back button, "Write a formula" or "Edit formula", and ✕; an optional Name; the expression editor, focused, checked by the server as it is typed, with its problems, At the cursor and Matches below it; and a pinned footer with Cancel and Apply. Apply is enabled only when the check is current and holds no error, a results refusal on an unsolved version included. It returns to the form, focuses the Value and tints its row for about a second. Back, Cancel and Escape return without changes. On an earlier version the view is "View formula", read-only, with no footer. A written formula takes the Name given, else its expression, and the unit the server answers (an owner decision in #2643 review, replacing item 12's "No Name"); a reduction over time is written in the expression, as `mean(Generator.p, over=time)`. Applying keeps the options the formula still offers and resets the rest.

<img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/phase-1/value-list.png?raw=true" alt="Mock-up: the Value list and the request" width="420">

The Value list, and the request the card sends.

### The chart system

The charts themselves are #2577: the eight chart types, values below zero, the legend, the readout, the time window with its zoom and overview strip, and facets that share one legend, one y-axis range, one hover position and one time window. This epic gives it data and places it in a card.

### Out of scope

- **Grouping pushed down into storage** for every value, run values partitioned by measure on git, a cache of extracted tables, and a time window inside the engine. They come back behind the same route if the limit of decision 3 bites.
- **PostgreSQL tuning.** Charts work there through the engine and are a slow path; a measure answers 501.
- **Renewable share** in the run summary, until which carriers count is defined.
- **A second value on one chart,** a ratio of group totals, saving a formula as a custom statistic from a chart.
- **A Columns option** for facets, **Undo** after Remove, a run picker, chart export, click-through to a component, reference lines, and charts on other screens.
- **Charting unsaved changes.** A notice says charts show the saved version.
- **Saving the card list on the server.**

  > **Replaced on 2 December 2026.** No longer out of scope: see `docs/specs/2026-12-02-composable-dashboards-design.md`.

### What every sub-issue shares

- **The stack is one line:** the four sub-issues of #2577, then this epic's seven, each on the one before it. Build this epic with the last PR of #2577 named as the stack's base. Sub-issue 1 is backend only.
- **Nothing here waits on a person.** Where a brief says **Check**, find the answer in the code, take the simplest option that meets the acceptance criteria, and list it under **Needs decision** in the PR. Stop only for a convention the repo's `CLAUDE.md` files say is the owner's.
- Paths are from the repo root. Find a symbol by name; no line numbers are given.
- **The design** is the prototype's Visualisation page. Copy its look; port none of its code. The screenshots below are the reference where the prototype is not at hand.
- **Frontend rules** are in `frontend-next/CLAUDE.md`: text through Lingui (`make -C frontend-next extract` after a string changes), numbers and dates through `i18n.number()` and `i18n.date()`, tests through `renderWithQuery` or `renderWithRouter` with MSW handlers given explicit data, and `expect((await axe.run(container)).violations).toEqual([])` at the end of each component test file.
- **jsdom has no layout.** Give a chart an explicit size in a test, and use the chart folder's `testing.ts` to stub the plot's rectangle.
- **Every PR that changes what the tab looks like** shows the reference and this tree side by side, light and dark at 1440×900.
- **The chart system** is `src/components/chart/` from #2577: its panel, legend, readout, overview strip, facet grid, Share y-axis switch, bucket and `time` functions, and its own data types. It cannot import the SDK, so this epic maps the route's answer onto its props.
- **Words** are in `GLOSSARY.md` from #2577: Chart, Panel, Legend entry, Time window, Resolution, Overview strip, Formula.

### Screenshots

The design prototype, on SciGRID Germany (585 buses, 24 hourly snapshots):

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/page-before-solve.png?raw=true" alt="Design: the page before a solve" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/dispatch-after-solve.png?raw=true" alt="Design: dispatch after a solve" width="420"> |
| Before a solve: input charts. The mode switch at the top goes. | After a solve: a result card with the time window button, the overview strip and the legend. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/customise.png?raw=true" alt="Design: Customise" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/readout-and-data.png?raw=true" alt="Design: Show data" width="420"> |
| Customise: Component, Value, X axis, Colour by, Facet by, Across components, Time resolution, Chart type. | Show data open under the chart. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/full-view.png?raw=true" alt="Design: full view" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/donut-and-empty.png?raw=true" alt="Design: an empty card" width="420"> |
| Full view. | "Nothing to chart", with its reason: the pattern every card state borrows. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/results-block.png?raw=true" alt="Design: the Results block" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/bar.png?raw=true" alt="Design: bar" width="420"> |
| The design's Results block. Its run badges and figures move to the top of the tab. | A long x axis: the largest 100 of 852, with "Show all". The legend lists every colour group. |

Mock-ups of what this epic adds, with invented data. Where their look differs from the design, the design wins.

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-page-light.png?raw=true" alt="Mock-up: half-width cards and a faceted card" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-menu.png?raw=true" alt="Mock-up: a new chart, the menu, the time window" width="420"> |
| Two half-width cards share a row, then a full-width faceted card. | A new chart, the ⋯ menu with Half width, Move up and Move down, and the time window popover. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/phase-1/customise.png?raw=true" alt="Mock-up: Customise on a formula card" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/phase-1/formula-states.png?raw=true" alt="Mock-up: the states of a card" width="420"> |
| Customise on a formula card: the formula on one line under Value, and the request it sends. | The states of a card. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/phase-1/formula-returns.png?raw=true" alt="Mock-up: the design charts as formulas" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-narrow.png?raw=true" alt="Mock-up: a narrow container" width="420"> |
| The design's charts and figures, each as a formula. | A narrow container: half-width cards stack. |

## Why this is not trivial

- **No read can serve a chart.** The series reads answer raw values with no bound, and `POST /runs/{id}/measures:query` only sums measures, with no time reduction and no limit on groups. `generators/p` on a network of the 2019 size is 23.2 million values.
- **The expression engine holds a whole grid in memory** (`calculate_derived_value` in `backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py`), so a large formula must be refused before it is read, not after.
- **A measure read per component is a Python float per value** (`RunValueGroup.values` is a tuple; `VersionValues.read_measure` in `backend/libs/tz_ps_expressions/src/tz_ps_expressions/version_values.py`). A plain measure must take the grouped read instead.
- **The route that works unsaved formulas out is scoped to a run** (`POST /runs/{id}/derived-values:calculate`), so it cannot answer a formula of inputs before a solve. The library can (`Network.calculate_derived_value`).
- **One zero divisor refuses a whole formula** (`DivisionByZeroError`) unless `where` leaves the cell out, so preset formulas that divide carry a `where` guard.
- **Both routes render `Placeholder`,** and nothing in `frontend-next/` yet reads a version's `results_run_id` to decide what a page shows.
- **One answer holds at most 200,000 numbers,** and only the server knows how many series an answer holds, so a time request steps down to a coarser resolution only once the server refuses it, and asks for at most 12 panels. A line wider than its plot draws what M4 keeps.
- **The SDK generates a POST as a mutation,** so the tab writes its own query options around the route, with cancellation and a key that changes with the version.

## Changes by package

- `contracts/openapi/core-api.yaml`: the `values:query` route, `ValueQuery`, `GroupedValues`, and the `query-too-large` problem type.
- `backend/libs/tz_ps_models`: the query and result types.
- `backend/src/tz_ps_conductor`: the grouping module, the `Project` method, the size check and the one-at-a-time lock.
- `backend/libs/tz_ps_http`: the route, its schemas and the problem.
- `backend/libs/tz_ps_datawarehouse`: single-statement inserts in the grouped run-values read. Nothing else.
- `backend/CLAUDE.md`: the naming rule of decision 2.
- `frontend-sdk`: regenerated.
- `frontend-next/package.json`: `@dnd-kit/react`.
- `frontend-next/src/features/visualisation/`: the tab, the card, the Customise drawer with its formula view, the card list store, the default charts, the run summary and the query options.
- `frontend-next/src/routes/…/visualisation.tsx` and the `versions/$version/` twin: wiring only.
- `docs/specs/2026-11-26-network-visualisation-design.md`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Grouping, combining and reducing give the right numbers | HTTP tests on a small network with known values: each `aggregate`, zero to three keys with and without `time`, buckets, `limits` with and without `other`, `split_by_sign` |
| Weighting matches the expression engine | HTTP test: the route with no keys against the derived value `sum(…)` of the same formula, on unequal snapshot weightings |
| A plain measure takes the grouped read and answers the same numbers | HTTP test: both paths on one network |
| A formula of inputs answers before a solve; one reading a result answers 409 | HTTP tests on a version with no run |
| A formula over the limit is refused before anything is read | HTTP test with the limit lowered |
| A year of hourly values across thousands of components answers | A recorded timing and peak memory on a network of the 2019 size, in sub-issue 1's PR |
| The tab shows the right cards for a solved and an unsolved version | Component tests with MSW |
| A card sends the request its settings describe | Component test on the handler's received body |
| The card list survives a reload and is per network | Component test on the store |
| A formula is written, checked and applied | Component tests on the Customise drawer's formula view |
| No accessibility violations | `axe-core` in every component test file |
| The tab works against a real backend | A Playwright spec on git storage |
| 12 panels × 12 entries stays under 150 ms on a large network | A recorded measurement in sub-issue 7's PR |


## Notes from sub-issue 1

These are not part of the epic's text; they record what building `values:query` found.

- **Only a formula's values are reduced.** The start-up and shut-down costs the engine
  carries apart for a mean of `opex` (`Cells.once`) are left out, so a mean over time of
  `opex` through this route differs from the derived value `mean(opex(…))`.
- **Before a solve a capacity reads its input.** `Generator.p_nom` answers the input
  capacity with `results_run_id` null: the version's results are hidden from the engine,
  which would otherwise read `p_nom_opt`. A measure, or an attribute only a solve writes
  such as `Generator.p`, answers 409 `network-not-solved`.
- **A measure inside a larger formula is still read per component.** At the 2019 size
  that read runs out of DuckDB memory, so such a formula is usable only with a selection.
