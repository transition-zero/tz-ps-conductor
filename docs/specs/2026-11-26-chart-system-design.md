# Chart system

## Goal and scope

A reusable chart system for `frontend-next/`, in `src/components/chart/`. It takes plain data and fetches nothing, so any screen can use it. It mounts nothing in a route: it is proven by its component tests, and seen in the app when part 2 lands.

- **Nine chart types:** column, stacked column, bar (horizontal, the value printed after each bar), pie (a donut with a 55% hole, the total and unit in its centre), treemap (the pie's totals as squarified tiles, largest top-left, each labelled with its name and share, its share alone, or nothing, by what fits; no total), line (2px, a dot per point up to 48 points), area, stacked area, stacked line.
- **Value axis:** the unit printed once, ticks at round steps with k and M, hairline gridlines.
- **Values below zero are drawn below zero,** and a stack is split by sign, so storage charging shows under the axis and discharging above it.
- **Colour** is given to the chart, one per entry. A 12-colour palette is added as tokens; "Other" takes the faint colour and a single entry the accent.
- **Legend** under any chart with more than one entry, largest first. Click hides or shows an entry; a double click or ⌥-click shows only that one, and a double click on the only one shown brings back all. Hover or keyboard focus dims every other entry's marks to 0.2, except on a chart of more than 5,000 bars, where dimming would redraw every bar. "Show all" appears below the legend while anything is hidden. The legend scrolls past three rows; a pie's or treemap's scrolls past the plot's height, sits to the right with each share, and moves below the chart in two columns in a card narrower than about 560px.
- **Readout** on hover: the app's own card. Its title is the time bucket or group; each row is a colour dot, label, value and unit, largest first, entries at zero left out, at most 10 rows, then "+ N more". A stacked chart adds a Total row. A crosshair shows on charts over time; on a column chart the other columns dim.
- **Keyboard:** with a chart focused, the arrow keys move the readout one position and Esc clears it.
- **Time window:** the range shown, set by a drag across the plot (at least 6 snapshots), the overview strip, or From and To. Double-click or "Reset zoom" returns it to the page's window, or the whole period when none is set.
- **Resolution:** how values are grouped inside the window: as modelled (the default), daily, weekly or monthly. A card asks for its resolution first and steps down to the next coarser one only once the server refuses the answer as too large (over 200,000 numbers across every series), and the caption names the one drawn.
- **Thinning:** a line, area, stacked area or stacked line with more positions than its plot has pixels draws only the positions M4 keeps: in each pixel column, its first and last, the lowest and highest finite values, and each value that is not finite with the positions either side. Each line keeps its own; a stacked chart keeps one set from every layer's edge, so the layers stay aligned. A dot on the crosshair shows only for a series that kept the position hovered. Each kept position is a real snapshot, so the pointer and the readout land on values as modelled. It is recomputed on every zoom and resize, and a window with no more snapshots than pixels draws every one.
- **The overview strip** under the chart is a silhouette of the whole period with a window box and two handles.
- **Facets:** one chart split into panels that share one legend, one y-axis range, one hover position with a readout on every panel, and one time window with one overview strip. A **Share y-axis** switch, on by default, lets each panel fit its own data instead. Panels arrange themselves by the card's own width: one column in a narrow card, two from 512px, and never more than two.
- **Tall bar charts:** a bar chart over groups grows 18px a row. Taller than its 280px default, it draws its value axis in a strip pinned under the plot (`pinAxis`), so the axis stays in view while the plot scrolls, inside a card past `maxHeight` or in a page that scrolls.
- **Limits:** a card draws at most 12 legend entries plus "Other", and 12 panels (40 in full view). A line or area draws no more positions than M4 keeps for its plot's width. Target: under 150 ms for a legend click or a zoom step at 12 panels × 12 entries.

### How it is built

1. **Shared state.** The visible legend entries, the hovered position, the time window, the y-axis range and the Share y-axis switch. One store per chart, read by every panel. A `Chart` under a `ChartStoreContext` uses that store instead of its own, so a `ChartTimeWindow` placed beside it drives it; `timeWindowControl={false}` then leaves out the chart's own control.
2. **Panel renderer.** TanStack Charts draws one panel: marks, axes, the crosshair. It is the only place that imports the charting library.
3. **Layout.** The facet grid, the legend, the readout and the overview strip.

Added for the series chart:

- **`band`** on an entry: a line chart shades each position from its lower to its upper value behind the line, and counts both in the value axis. A position with no band either side draws as a rule from lower to upper.
- **`dashed`** on an entry: a line chart draws its line dashed, under the solid lines, and its legend swatch as a dash.
- **A value that is not finite** leaves a gap in a line and no readout row; a value with none either side draws as a dot, and a pointer over a gap hovers the gap.
- **`id`** on an entry: its identity in place of its label, so a hidden entry stays hidden when its label changes.
- **`reference`** on an entry: a line chart draws these values dashed in the entry's colour under its line, a lone value as a dot, as part of the entry, with no legend entry or readout row of its own.
- **`readoutValues`** on an entry: the net value the readout gives in place of its values and negative part, so a line may reach further than the readout reports.
- **`VALUE_AXIS_ROOM` and `POSITION_LABEL_ROOM`**: the room a chart keeps left and right of its plot, so a caller can size buckets for the plot before it is drawn. A point scale's first label starts at the plot's left edge and its last ends at its right. A label wider than about 160px, by the library's per-character width estimate (wide Latin and East Asian characters count wider), is cut in the middle with an ellipsis on the axis, so both ends of an id stay, and kept whole in the readout.
- **Category labels on a column or stacked column chart** stay level while every two neighbours are at least 6px apart, by Figtree's character widths at 400, which the renderer holds as a table. Otherwise all of them turn 45°, each ending under its bar, cut in the middle by those widths to 110px, to the room left of their bar and to a strip of 40% of the chart's height; bars too close for turned labels name evenly spaced ones, keeping the first and the last. Every label is drawn, the thinned ones unseen and left out of find in page and of an export, so the library sizes the strip under the plot to the widest of them and thinning never changes it. A facet panel's shared ticks and readout fit the plot it draws, Fit height adds `slantedLabelRoom` under the preferred plot, and a scrolling chart keeps room for its scrollbar under the labels. Charts over time and bar charts keep the library's thinning.
- **`scrolls`** on `Chart`: false keeps a column chart too narrow for its bars at its width, for an export, which cannot scroll. A column chart that scrolls is as wide as every entry needs, hidden or not, so hiding one moves no label.
- **`bucketStartsOf` and `automaticResolutionOf`** take labels already read by `parseLabels`, for a caller that buckets one axis on every window or width change.
- **`zeroRows`** on `Chart`: an entry at zero takes a readout row of its own rather than a place in "N more at 0", for a chart of a few named lines.
- **`onHover`** on `Chart`: the hovered position as an index into its positions, so a zoomed chart reports a position in the whole period.
- **`compactReadout`** on `Chart`: the readout is one line, 176px wide, of the position and the first entry's value there, with no label, swatch or unit, for a chart of one series in a narrow place. A dashed entry gives the value only where every other entry is dashed, so a gap an edit makes reads as "—".
- **`shade`** on `Chart`: a time chart shades snapshots `from` up to `to`, indexes into the period, behind its lines, the plot's height, in the brand colour at 8%, from the first snapshot to the one after the last, as the series page's design draws a selection of the values grid. A shade that runs past a point scale's last position, which sits on the plot's edge, moves back to end there with its width; one outside the window draws nothing. `DataGrid`'s `onCellRangeChange` reports the range, or else the focused cell, and nothing after Escape until the focus moves.

The card, its settings and its request are part 2.

### Out of scope

- **Fetching,** the card, Customise and the list: part 2.
- **A Columns option** for facets. Panels follow the card's width.
- **Other chart surfaces:** the Components tab, the series panel and the Overview adopt the system in later work.
- **Chart export, click-through to a component, a fixed threshold line and wheel zoom.** The library's canvas renderer paints only the bars of a column chart of more than 5,000 bars; every other mark, and every axis, stays SVG.
- **Not configurable:** axis minimum and maximum, a log axis, number format, sort order, colours and legend position.

### What every sub-issue shares

- **The stack is one line:** each sub-issue builds on the one before it, and part 2 builds on sub-issue 4.
- **Nothing here waits on a person.** Where a brief says **Check**, find the answer in the code, take the simplest option that meets the acceptance criteria, and list it under **Needs decision** in the PR. Stop only for a convention the repo's `CLAUDE.md` files say is the owner's.
- Paths are from `frontend-next/` unless they start with another folder. Find a symbol by name.
- **The design** is the prototype's Visualisation page. Copy its look; port none of its code. The screenshots below are the reference.
- **Where the code goes:** `src/components/chart/`, laid out as `src/components/data-grid/` is. It falls under the `src/components` layer in `biome.json`, so it may not import TanStack Query, the SDK, `src/features` or `src/routes`. `frontend-next/CLAUDE.md` names `data-grid/` as the one nested directory there; sub-issue 1 adds this one to that sentence.
- **Text** goes through Lingui; numbers and dates through `i18n.number()` and `i18n.date()`. Run `make -C frontend-next extract` after a string changes.
- **Tests** sit beside the code, render through `renderWithQuery` from `src/test/render.tsx`, assert on what a modeller would see (roles, names, text, the marks in the SVG), and end each file with `expect((await axe.run(container)).violations).toEqual([])`.
- **jsdom has no layout.** Give a chart an explicit size in a test, and put a helper in the chart folder's `testing.ts` that stubs the plot's rectangle for pointer tests.
- **What a spike found on `@tanstack/charts` 1.5.0:** `createChartScene(definition, { width, height })` compiles a chart with no DOM, and `scene.points` and `scene.scales.y.domain` can be asserted on; `<Chart>` mounts under jsdom as `svg.ts-chart` with one path per entry; the SVG root has `role="img"`, a required `aria-label` and `tabindex="0"`; `onRender` hands back the `svg`, the scene and an interaction controller; text and gridlines use `currentColor`.
- **Words,** added to `GLOSSARY.md` by sub-issue 1: Chart (a card), Panel (one facet), Legend entry, Time window, Resolution, Overview strip, and Formula (what a modeller writes as a chart's value: a name, an expression and a unit).

### Screenshots

The design prototype, on SciGRID Germany (585 buses, 24 hourly snapshots):

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/dispatch-after-solve.png?raw=true" alt="Design: stacked columns over time" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/readout-and-data.png?raw=true" alt="Design: the readout" width="420"> |
| Stacked columns over time, with the time window button, the overview strip and the legend. | The readout with its Total row. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/facets.png?raw=true" alt="Design: facets" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/bar.png?raw=true" alt="Design: bar" width="420"> |
| Facet by Bus: panels on one value axis with one legend. This epic adds hover and zoom across the panels. | Bar: one row per component, the value after each bar. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/donut-and-empty.png?raw=true" alt="Design: a pie" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/demand-over-time.png?raw=true" alt="Design: one line" width="420"> |
| Pie as a donut. | A single entry over time takes the accent colour. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/lines-per-bus.png?raw=true" alt="Design: a line per bus" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/design/full-view.png?raw=true" alt="Design: full view" width="420"> |
| One line per bus, 12 drawn. | Full view: the chart grows to the window. |

Mock-ups of what this epic adds, with invented data. Where their look differs from the design, the design wins.

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-page-light.png?raw=true" alt="Mock-up: a faceted card" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-page-dark.png?raw=true" alt="Mock-up: the same, dark" width="420"> |
| A faceted card: a readout on every panel, one legend, one overview strip, storage charging below zero. | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-facets-own-scale.png?raw=true" alt="Mock-up: Share y-axis off" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-network-visualisation/mockups/mock-narrow.png?raw=true" alt="Mock-up: a narrow container" width="420"> |
| Share y-axis off, an entry hidden, and the window zoomed from the strip, with "Show all" and "Reset zoom". | A narrow container: the facet grid drops to two columns. |

## Why this is not trivial

- **`frontend-next/` has no chart.** `package.json` has no charting library, there is no number formatter with k and M steps, and no palette beyond the unused `--chart-1` to `--chart-5`.
- **No charting library does the facet behaviour.** In a spike on TanStack Charts 1.5.0, the shared legend, y-axis range, time window and overview strip were our own code: about 300 of the spike's 400 lines, importing no library.
- **TanStack Charts 1.5.0 has three traps.** A chart using its `zoomX` or `brushX` shows no crosshair or readout, so zoom is our own pointer handling. Its `facetChart` throws when zoomed and shows one readout, so each panel is a separate chart. It pins exact D3 versions, and a newer `d3-zoom` beside it crashed every zoomable chart.
- **The library is young,** and nobody has validated its accessibility. Dependabot does not watch this tree.
- **Unreduced data does not draw.** On stacked areas over 8,760 snapshots, a legend click took 13.6 s at 40 panels × 10 entries. Reduced to 600 points per entry it took 355 ms.
- **A chart drawn to a canvas draws nothing under jsdom,** so the renderer must be testable as SVG.

## Changes by package

- `frontend-next/package.json`: `@tanstack/charts` at exactly 1.5.0.
- `frontend-next/src/components/chart/`: the renderer, the shared-state store, the legend, the readout, the overview strip, the facet grid, and number and unit formatting.
- `frontend-next/src/styles.css`: the 12-colour palette as tokens.
- `frontend-next/CLAUDE.md`: the second nested directory in `src/components`.
- `GLOSSARY.md`, and `docs/specs/2026-11-26-chart-system-design.md`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Each chart type draws, including below zero | Component tests on the renderer's output for each type |
| The legend hides and shows entries without moving colours | Component test |
| The readout follows the pointer and the arrow keys | Component test with pointer and keyboard events |
| A drag, the strip and From and To set one time window | Component tests |
| Hiding a legend entry hides it in every panel and rescales the shared axis | Component test on a faceted chart |
| Share y-axis off gives each panel its own range | Component test |
| Hover shows a readout on every panel at one position | Component test |
| No accessibility violations | `axe-core` in every component test file |
| 12 panels × 12 entries stays under 150 ms per legend click and zoom step | A recorded measurement on synthetic data in sub-issue 4's PR |
