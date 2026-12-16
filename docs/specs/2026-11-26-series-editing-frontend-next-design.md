# Series editing in frontend-next

The decisions are on epic #2644, and summarised under Decisions below.

## Goal and scope

`frontend-next/` is to have every feature of `frontend/`, and then `frontend/` is retired. This epic brings over **series input and editing**: a modeller sees which cells hold a series, previews one on hover, opens it in a side panel to read and edit its values, loads it from a CSV, copies it from another series, removes it, and edits a whole attribute's series on a full page whose chart and time window drive a value grid. Cell edits go into the one network draft and are saved with the component edits in one version.

The approach is `frontend/`'s operations and set view, plus the design prototype's hover card, side panel and full page (decision 1). Charts are drawn by the chart system (#2627, merged 26 Nov, `frontend-next/src/components/chart/`).

`frontend/` is the reference implementation for behaviour (26 files and 8,595 lines in `frontend/src/features/series/`, besides tests):

- `series-sheet.tsx`, `series-statistics.tsx`, `series-cells.tsx`, `use-series-cell-editing.ts`, `series-grid-tools.tsx`: the sheet for one series, its statistics, cell edits, paste, fill down, clear;
- `load-series-dialog.tsx`, `fit-section.tsx`, `fit.ts`, `csv.ts`, `pasted-file.ts`, `column-picker.tsx`: Load from CSV and fitting a file to the network's time axis;
- `copy-series-dialog.tsx`, `copy-source.ts`: Copy from another series;
- `import-sheet-dialog.tsx`, `import-sheet.ts`: Import a sheet, one column per component;
- `attribute-series-page.tsx`, `series-set.ts`, `series-set-filters.tsx`, `wide-series-actions.tsx`: the full page for one attribute, its filters, pager and Download;
- `series-draft.ts`, `series-draft-save.ts`, `series-write.ts`, `series-save.tsx`, `series-read.ts`, `shown-version.tsx`: the draft, the writes, the windowed reads, read-only versions;
- `frontend/src/features/components/grid/columns.tsx` (the chip, Add series, the header's "N series" badge), `components/add/source-series.ts` (Duplicate's series), `components/rebase/rebase-series.tsx` (the Move changes series rows), `frontend/src/lib/chart/` (uPlot line chart and min–max reduction).

The specs it follows: `docs/specs/2026-10-28-series-editing-redesign-design.md`, `2026-11-10-one-draft-for-components-and-series-design.md` (decision 7C: Load and Copy write at once on a saved component, into the draft on a created one), `2026-11-20-components-tab-design.md` (series were left to this epic, `:15`, `:40`; the draft's series part survives the port untouched, `:216`) and `2026-11-23-shared-component-panel-design.md`.

**Out of scope** (decision 3):
- Sparklines in the grid (removed from the design, `2026-11-20-components-tab-design.md:28`).
- The prototype's formula bar, Day/Week/Month stepping, and series checks (stuck values, spikes, out of range).
- The cost calculator, which reads series (`2026-11-20-components-tab-design.md:40`): its own epic.

## Mockups

The mockups are on epic #2644 (19 boards). Drawn in `frontend-next/`'s tokens; approved as the look (decision 4). A caption's "Proposal" is listed under Calls made in the mockups below.

| Board | What it draws |
| --- | --- |
| Main | The grid: "Series · 168 steps" chips, the hover card (mean over a max band, Mean, Peak), "+ Add series" on an empty cell, the header's "14 series" badge, a draft-only series in amber. |
| Panel | The side panel for one saved series: statistics, chart, value grid; Load CSV, Copy from…, Download, Remove, Open in editor. |
| Editing | Editing in the panel: amber cells, the range menu (Clear to the static value, Revert 6 cells), a cell that is not a number, the draft line over the saved one. |
| Empty | The panel for a field with no series yet. |
| LoadFile | Load CSV: choose a file, or download the template. |
| LoadFit | Load CSV: column picker, fit to the time axis, preview. |
| Copy | Copy from another series, same attribute first, with the fit. |
| Guard | `frontend/`'s guard against unsaved edits, now only before Import a sheet (decision 9); Remove series, into the draft. |
| Page | The full page: one attribute, `frontend/`'s filters, 8 components a page, a line each. |
| One | The full page for one component: the time window sets the grid's rows; the readout scrolls the grid. |
| Year | The whole year: a daily mean line over a min–max band; dragging a window. |
| Import | Import a sheet: a "goes to" per file column, the fit, the 20,000,000-value cap. |
| Older | Read-only: an earlier version. |
| Output | Read-only: an output series after a solve, on the full page. |
| Save | Save version and Move changes, with series lines. |
| AddPanel | Series fields in the Edit and Add panels: "Time series · 168 steps" with Open; Load CSV and Copy under a field in Add. |
| DarkPanel | Dark: the side panel while editing. |
| DarkPage | Dark: the full page. |
| States | Loading, a failed read, a file over 50 MB, an import over the cap, a page loading 8 series. |
| Drop | A `.csv` dropped on the window: the overlay's wording over the series panel, the full page and the open Load and Import dialogs. |

## Why this is not trivial

- **The draft holds series, but nothing in `frontend-next/` edits them.** The record's series part, its save routes and Move changes are there (`frontend-next/src/features/drafts/series-draft.ts`, `save-version-dialog.tsx`, `reapply-draft-dialog.tsx`), but the store's `updateDraft` edits the component part only and `updateConstraints` the constraint part (`frontend-next/src/features/drafts/store.ts`). A series action, its Undo and its write log are new.
- **A series only the draft holds is invisible.** The grid, the range writes and the import read the saved series index (`frontend-next/src/features/components/components-page.tsx`), so such a cell shows its scalar and takes a write (`2026-11-20-components-tab-design.md:270`).
- **The series cell is inert today.** It reads "Series · N steps" (`frontend-next/src/features/components/component-grid.tsx`) and takes no edit; the panel says "Series are not copied" or "not edited here" (`frontend-next/src/features/component-panel/form-panel.tsx:861-865`); the import skips series cells (`frontend-next/src/features/components/import-plan.ts`).
- **The chart system does not reduce data, and unreduced data does not draw.** It takes plain data and fetches nothing (`docs/specs/2026-11-26-chart-system-design.md:5`), draws no more points per entry than the plot is wide (`:18`), and a legend click over 8,760 unreduced snapshots took 13.6 s (`:79`). An entry is one `values` array (`frontend-next/src/components/chart/types.ts:14-19`): there is no band.
- **The chart is one library behind one renderer.** `@tanstack/charts` and D3 are imported only by the renderer (`frontend-next/lint/no-charts-library.grit:1-9`). `frontend/`'s chart is uPlot (`frontend/package.json:59`, `frontend/src/lib/chart/line-chart.tsx`, 725 lines) and is not ported. `Chart` reports its time window (`types.ts:73`) but not its hovered position, which only `ChartPanel` does (`types.ts:93-94`); the store and the time window control are not exported (`chart/index.ts:1-22`, #2634 D11a).
- **Two write paths.** Load, Copy, Import and Remove on a saved component write a version at once in `frontend/` (`useWriteNetworkSeriesItem`, `useDeleteNetworkSeriesItem`: `frontend/src/features/series/series-save.tsx:137`, `series-sheet.tsx:955`); cell edits go into the draft. `frontend/` guards one against the other (mockup Guard).
- **Reads are windowed.** `frontend/` reads a long series in 50,000-value windows (`frontend/src/features/series/series-read.ts:15-17`) and a set in parts of at most 2,000,000 values (`series-read.ts:100-107`; `frontend-next/src/features/drafts/series-read.ts:22-28`). The draft warns over 2,000,000 values (`frontend-next/src/features/drafts/store.ts`). Import a sheet stops at 20,000,000 (`frontend/src/features/series/import-sheet.ts:3`), a file at 50 MB (`load-series-dialog.tsx:51`).
- **The value grid is AG Grid, virtualised.** `DataGrid` renders every row only with `fitRows`, kept to short lists (`frontend-next/src/components/data-grid/data-grid.tsx:264`). The panel and the page put 8,760 rows, and a multi-year series many more, in it.
- **Files arrive through one window-wide drop.** `useWindowDropHandler` takes a `label`, `accept`, `onDrop`, `off` and `modal`; the deepest route's handler wins, the last registered within a route, and a `modal` handler alone takes drops over its dialog (`frontend-next/src/features/shell/use-window-drop-handler.ts:16-29`, `:45-49`). `window-drop.tsx` draws the overlay and words the refusal ("Couldn't import …", `frontend-next/src/features/shell/window-drop.tsx:69-76`). The Components page already sends a `.csv` to component Import CSV and a `.nc` or folder to the network drop (`frontend-next/src/features/components/components-page.tsx`); `new-network-dialog.tsx:123-130` is the `modal` precedent. `frontend/`'s dialogs each have their own drop zone (`frontend/src/features/series/import-sheet-dialog.tsx:88-103`, `load-series-dialog.tsx:434`), which are not ported. A series `.csv` must not take over the component Import's drop silently (decision 18).
- **The pure logic is large.** `fit.ts` (1,285 lines), `csv.ts` (295), `pasted-file.ts` (76), `import-sheet.ts` (41) and `copy-source.ts` (68) are React-free and tested in `frontend/`; where they live in `frontend-next/` is decision 8.

## Decisions

Each is argued, with the options not taken, on epic #2644. All were decided by the owner in the design session or the decisions review on 26 Nov, unless dated otherwise.

1. **The approach:** `frontend/`'s operations and set view, plus the prototype's hover card, a side panel for one series, and a full page whose chart and time window drive a value grid.
2. **Where values are edited:** in the side panel and on the full page.
3. **What is left out:** sparklines (a hover card on the chip instead), the formula bar, Day/Week/Month stepping and series checks.
4. **The look:** the 19 boards.
5. **The chart system's additions:** this epic adds a `band` on `ChartEntry`, `onHover` on `Chart`, and the exports, in rung 2.
6. **Where values are reduced:** in the browser, after the draft's edits are overlaid. No backend change.
7. **The hover card's read:** the whole series, after 350 ms, under the query key the side panel uses.
8. **`frontend/`'s pure logic:** copied into `frontend-next/src/features/series/` with its tests.
9. **Load, Copy, Import and Remove on a saved component:** Load, Copy and Remove go into the draft, Import a sheet writes a version at once (C). Remove is a removal marker in the draft's series part, sent as `null` on Save (C1). The guard against unsaved edits is needed only before Import a sheet.
10. **Duplicate:** copies the source's series into the draft.
11. **A series field in the Edit and Add panels:** Open replaces the component panel with the series panel, with Back.
12. **The full page:** inside the Components tab (`…/components/$type/series?attribute=`, and under `versions/$version/`); 8 components a page; the time window filters the grid's rows; the readout scrolls the grid.
13. **The range menu:** "Clear to the static value" and "Revert N cells".
14. **Move changes:** `frontend/`'s per-series Keep or Drop, in rung 10; the Save dialog's series lines join #2576.
15. **Outputs and earlier versions:** read-only, in this epic.
16. **Measuring at scale:** every rung with a screen, on `Historical_2019_zonal.nc`, plus a multi-year series on the panel and the page.
17. **The stack's base:** rung 1 on `main`.
18. **A `.csv` dropped on the window:** over the series panel it loads into that series; on the full page it always opens Import a sheet.
19. **A chart of several series** (during the build): amber edits only with one series; with several, an edited stretch draws solid over its series' dashed saved line, in that series' colour.
20. **The removal marker's field** (27 Nov): `seriesRemoved` on the record, `removed` on the series part. Not a `null` inside `series`, which `frontend/` would refuse.
21. **A draft-only series' step count** (27 Nov): its values' length, then the axis its series part rests on, then the network's timesteps when the network is at that version; otherwise no count.
22. **Move changes' wording for a removal over a static value** (27 Nov): "# series removal is left out: that value is no longer a series."
23. **How a draft edit is marked in the grid** (27 Nov): the amber corner mark, not the Main board's tinted cell; a Design change.
24. **The full page's read** (27 Nov): each of the page's 8 components' series is read whole (decision 6), and the time window pans and zooms them with no new read. #2652's acceptance criterion is amended to match.
25. **Add series over a series the draft removes** (27 Nov): it starts from the component's static value, though the removed series shows as unset (decision 9, C1). Add series is off for a component with no static value.
26. **The full page's undrawn states and small wording** (27 Nov), as built:
    - A failed read borrows the panel's "Could not read the series." alert with Retry; no match reads "No generators match."; a type with no series attribute reads "No attribute of these generators takes a series.".
    - Download's item is "CSV of the N matched"; "Clear filters" always shows, as drawn; filter labels are field names, as drawn.
    - A paste that takes no cell, because every pasted cell fell on a column with no series or past the grid's edge, shows only what it left out as the notice's title, such as "1 pasted cell on a column with no series left out.".
27. **Load CSV when the network moves to another version** (2 Dec, #2701): a file is never loaded against a version or time axis it was not checked on. Reset, not refuse:
    - In the dialog, a move clears the file and its fit, with "The network moved to another version or time axis, so the file was cleared. Choose it again." in the line under File, where States C draws a refused file.
    - The series panel closes Load CSV with a warning toast: "The network moved to another version, so Load CSV was closed. Open it again."
    - The full page puts a dropped column aside with a warning toast carrying the dialog's wording.

### Calls made in the mockups

Small choices drawn as proposals; listed for a glance, not as decisions:

- The side panel is 400 px wide; the component panel is 360.
- The version chip counts one change per edited series, however many cells, as `changeCount` already does.
- The hover card buckets a short series by 4 hours (a week as daily means is 7 points).
- On the full page, a component with no series draws its static value as a dashed line, with "+ Add series" in its header.
- Remove's dialog says the attribute is left unset (the patch never uncovers a static value, decision 9); States' "Too many values" alert title; the hover card opens at once with what it has and skeletons for the rest.
- The values count shown beside the import cap before it is reached.

## Changes by package

- `frontend-next/src/features/series/` (new layer, with its `biome.json` override, `frontend-next/CLAUDE.md:45`): the hover card, the side panel, the value grid, Load CSV, Copy, Import a sheet, Remove, the full page, and the pure logic (decision 8).
- `frontend-next/src/features/drafts/`: a series action in the store beside `updateConstraints`, with Undo and the write log; a removal marker in the record's series part, sent as `null` on Save (decision 9, C1); Move changes' per-series choice (decision 14). Rung 1 counts a removal marker in the version chip but draws it nowhere as a removal: the rung that builds Remove also shows the marker in the grid and in the Save, Discard and Move changes lists.
- `frontend-next/src/features/components/`: the grid reads the draft's series part as well as the index; a series cell is a chip, amber while the draft holds the series; the chip opens the panel; Add series on an empty cell; the header's "N series" badge; the import reads the draft's series part.
- `frontend-next/src/features/shell/`: no change; the series panel, the full page and the Load and Import dialogs register handlers with `useWindowDropHandler` (decision 18).
- `frontend-next/src/features/component-panel/`: series fields with Open; Load CSV and Copy in Add; Duplicate copies series (decision 10).
- `frontend-next/src/components/chart/`: a `band` entry, `onHover` on `Chart`, and the exports (decision 5).
- `frontend-next/src/routes/`: the full page's routes, for the current and an earlier version (decision 12).
- `frontend-sdk/`: none (decision 8).
- `contracts/`, `backend/`: none. Every read and write exists: `GET`/`PATCH …/series`, `series:index`, `series:csv` (the template and Download, `core-api.yaml:6320-6340`), `GET`/`PUT`/`DELETE …/series/{type}/{attribute}/{component_name}` (`:6392-6552`), and the output reads (`:7170-7471`).
- `GLOSSARY.md`: Hover card, Series panel, if not already there.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A series only the draft holds shows as a chip and takes no scalar write | frontend-next page test, Components tab |
| Hovering a chip 350 ms opens the card; opening the panel reads nothing more | page test with MSW request counting |
| The panel shows statistics, the chart and every value; earlier versions and outputs are read-only | page test, side panel |
| Typing, paste, fill down, Clear and Revert land in the draft; Undo takes back a whole write; a cell that is not a number keeps Save off | page test, side panel |
| A year reduces to buckets with a min–max band; a one-hour spike shows | chart component test (`components/chart`) and page test |
| Load CSV fits a 3-hourly 2019 file to an hourly axis and puts the series in the draft; Copy and Remove go into the draft too, and Undo takes each back | fit tests at the module boundary; page test on the dialog |
| Import a sheet writes a version at once, and the guard asks first when the draft edits a series it replaces | page test |
| Copy offers the same attribute first and fits another axis | page test on the dialog |
| The full page filters, pages 8 at a time, and its window sets the grid's rows | page test on the route |
| Import a sheet matches columns by name, refuses over 20,000,000 values before sending | page test on the dialog |
| A `.csv` dropped on the window while Load or Import is open loads into that dialog; over the series panel and on the full page it goes where decision 18 says, and the overlay names the target; a `.nc` still reaches the network drop | page tests dropping on the window through the shell's `WindowDrop` |
| Duplicate carries the source's series into the draft; Save writes one version holding both | page test, Add panel |
| Move changes lists each series with Keep or Drop | page test on the dialog |
| No accessibility violations | `axe-core` at the end of every test file |
| Edit a cell, load a CSV, save, and read the values back after a reload | Playwright journey, `frontend-next/e2e/series.spec.ts` |
| The panel and the page stay usable at the 2019 zonal scale | measurement recorded in each PR (decision 16) |
