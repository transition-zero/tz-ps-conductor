# Series editing in frontend-next

The decisions are on epic #2644.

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
- `frontend/src/features/components/grid/columns.tsx` (the chip, Add series, the header's "N series" badge), `components/add/source-series.ts` (Duplicate's series), `components/rebase/rebase-series.tsx` (Re-apply's series rows), `frontend/src/lib/chart/` (uPlot line chart and min–max reduction).

The specs it follows: `docs/specs/2026-10-28-series-editing-redesign-design.md`, `2026-11-10-one-draft-for-components-and-series-design.md` (decision 7C: Load and Copy write at once on a saved component, into the draft on a created one), `2026-11-20-components-tab-design.md` (series were left to this epic, `:15`, `:40`; the draft's series part survives the port untouched, `:216`) and `2026-11-23-shared-component-panel-design.md`.

**Out of scope** (decision 3):
- Sparklines in the grid (removed from the design, `2026-11-20-components-tab-design.md:28`).
- The prototype's formula bar, Day/Week/Month stepping, and series checks (stuck values, spikes, out of range).
- The cost calculator, which reads series (`2026-11-20-components-tab-design.md:40`): its own epic.

## Mockups

Canvas: https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta (private to the owner's account; 19 boards). Drawn in `frontend-next/`'s tokens; approved as the look (decision 4). A caption's "Proposal" is listed under Calls made in the mockups or as an Open decision below.

| Board | What it draws |
| --- | --- |
| [Main](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Main) | The grid: "Series · 168 steps" chips, the hover card (mean over a max band, Mean, Peak), "+ Add series" on an empty cell, the header's "14 series" badge, a draft-only series in amber. |
| [Panel](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Panel) | The side panel for one saved series: statistics, chart, value grid; Load CSV, Copy from…, Download, Remove, Open in editor. |
| [Editing](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Editing) | Editing in the panel: amber cells, the range menu (Clear to the static value, Revert 6 cells), a cell that is not a number, the draft line over the saved one. |
| [Empty](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Empty) | The panel for a field with no series yet. |
| [LoadFile](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-LoadFile) | Load CSV: choose a file, or download the template. |
| [LoadFit](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-LoadFit) | Load CSV: column picker, fit to the time axis, preview. |
| [Copy](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Copy) | Copy from another series, same attribute first, with the fit. |
| [Guard](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Guard) | `frontend/`'s guard against unsaved edits, now only before Import a sheet (decision 9); Remove series, into the draft. |
| [Page](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Page) | The full page: one attribute, `frontend/`'s filters, 8 components a page, a line each. |
| [One](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-One) | The full page for one component: the time window sets the grid's rows; the readout scrolls the grid. |
| [Year](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Year) | The whole year: a daily mean line over a min–max band; dragging a window. |
| [Import](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Import) | Import a sheet: a "goes to" per file column, the fit, the 20,000,000-value cap. |
| [Older](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Older) | Read-only: an earlier version. |
| [Output](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Output) | Read-only: an output series after a solve, on the full page. |
| [Save](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Save) | Save version and Re-apply, with series lines. |
| [AddPanel](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-AddPanel) | Series fields in the Edit and Add panels: "Time series · 168 steps" with Open; Load CSV and Copy under a field in Add. |
| [DarkPanel](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-DarkPanel) | Dark: the side panel while editing. |
| [DarkPage](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-DarkPage) | Dark: the full page. |
| [States](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-States) | Loading, a failed read, a file over 50 MB, an import over the cap, a page loading 8 series. |
| [Drop](https://claude.ai/artifact/8HyXQofhBx2DfNvbip1cta#artboard-Drop) | A `.csv` dropped on the window: the overlay's wording over the series panel, the full page and the open Load and Import dialogs. |

## Why this is not trivial

- **The draft holds series, but nothing in `frontend-next/` edits them.** The record's series part, its save routes and Re-apply are there (`frontend-next/src/features/drafts/series-draft.ts:83-89`, `save-version-dialog.tsx:127-131`, `reapply-draft-dialog.tsx:538-544`), but the store's `updateDraft` edits the component part only (`frontend-next/src/features/drafts/store.ts:985-1018`) and `updateConstraints` the constraint part (`store.ts:1021-1053`). A series action, its Undo (`store.ts:1083`) and its write log are new.
- **A series only the draft holds is invisible.** The grid, the range writes and the import read the saved series index (`frontend-next/src/features/components/components-page.tsx:293-294`, `:441-444`), so such a cell shows its scalar and takes a write (`2026-11-20-components-tab-design.md:270`).
- **The series cell is inert today.** It reads "Series · N steps" (`frontend-next/src/features/components/component-grid.tsx:253-268`, `:598-599`) and takes no edit (`component-grid.tsx:422-433`); the panel says "Series are not copied" or "not edited here" (`frontend-next/src/features/component-panel/form-panel.tsx:861-865`); the import skips series cells (`frontend-next/src/features/components/import-plan.ts:663-671`).
- **The chart system does not reduce data, and unreduced data does not draw.** It takes plain data and fetches nothing (`docs/specs/2026-11-26-chart-system-design.md:5`), draws no more points per entry than the plot is wide (`:18`), and a legend click over 8,760 unreduced snapshots took 13.6 s (`:79`). An entry is one `values` array (`frontend-next/src/components/chart/types.ts:14-19`): there is no band.
- **The chart is one library behind one renderer.** `@tanstack/charts` and D3 are imported only by the renderer (`frontend-next/lint/no-charts-library.grit:1-9`). `frontend/`'s chart is uPlot (`frontend/package.json:59`, `frontend/src/lib/chart/line-chart.tsx`, 725 lines) and is not ported. `Chart` reports its time window (`types.ts:73`) but not its hovered position, which only `ChartPanel` does (`types.ts:93-94`); the store and the time window control are not exported (`chart/index.ts:1-22`, #2634 D11a).
- **Two write paths.** Load, Copy, Import and Remove on a saved component write a version at once in `frontend/` (`useWriteNetworkSeriesItem`, `useDeleteNetworkSeriesItem`: `frontend/src/features/series/series-save.tsx:137`, `series-sheet.tsx:955`); cell edits go into the draft. `frontend/` guards one against the other (mockup Guard).
- **Reads are windowed.** `frontend/` reads a long series in 50,000-value windows (`frontend/src/features/series/series-read.ts:15-17`) and a set in parts of at most 2,000,000 values (`series-read.ts:100-107`; `frontend-next/src/features/drafts/series-read.ts:22-28`). The draft warns over 2,000,000 values (`store.ts:41-42`, `:222-233`). Import a sheet stops at 20,000,000 (`frontend/src/features/series/import-sheet.ts:3`), a file at 50 MB (`load-series-dialog.tsx:51`).
- **The value grid is AG Grid, virtualised.** `DataGrid` renders every row only with `fitRows`, kept to short lists (`frontend-next/src/components/data-grid/data-grid.tsx:264`). The panel and the page put 8,760 rows, and a multi-year series many more, in it.
- **Files arrive through one window-wide drop.** `useWindowDropHandler` takes a `label`, `accept`, `onDrop`, `off` and `modal`; the deepest route's handler wins, the last registered within a route, and a `modal` handler alone takes drops over its dialog (`frontend-next/src/features/shell/use-window-drop-handler.ts:16-29`, `:45-49`). `window-drop.tsx` draws the overlay and words the refusal ("Couldn't import …", `frontend-next/src/features/shell/window-drop.tsx:69-76`). The Components page already sends a `.csv` to component Import CSV and a `.nc` or folder to the network drop (`frontend-next/src/features/components/components-page.tsx:911-945`); `new-network-dialog.tsx:123-130` is the `modal` precedent. `frontend/`'s dialogs each have their own drop zone (`frontend/src/features/series/import-sheet-dialog.tsx:88-103`, `load-series-dialog.tsx:434`), which are not ported. A series `.csv` must not take over the component Import's drop silently (decision 18).
- **The pure logic is large.** `fit.ts` (1,285 lines), `csv.ts` (295), `pasted-file.ts` (76), `import-sheet.ts` (41) and `copy-source.ts` (68) are React-free and tested in `frontend/`; where they live in `frontend-next/` is decision 8.

## Changes by package

- `frontend-next/src/features/series/` (new layer, with its `biome.json` override, `frontend-next/CLAUDE.md:45`): the hover card, the side panel, the value grid, Load CSV, Copy, Import a sheet, Remove, the full page, and the pure logic if decision 8 is A.
- `frontend-next/src/features/drafts/`: a series action in the store beside `updateConstraints`, with Undo and the write log; a removal marker in the record's series part, sent as `null` on Save (decision 9, C1); Re-apply's per-series choice (decision 14).
- `frontend-next/src/features/components/`: the grid reads the draft's series part as well as the index; the chip opens the panel; Add series on an empty cell; the header's "N series" badge; the import reads the draft's series part.
- `frontend-next/src/features/shell/`: no change; the series panel, the full page and the Load and Import dialogs register handlers with `useWindowDropHandler` (decision 18).
- `frontend-next/src/features/component-panel/`: series fields with Open; Load CSV and Copy in Add; Duplicate copies series (decision 10).
- `frontend-next/src/components/chart/`: a `band` entry, `onHover` on `Chart`, and the exports (decision 5, if A).
- `frontend-next/src/routes/`: the full page's routes, for the current and an earlier version (decision 12).
- `frontend-sdk/`: none, unless decision 8 is B.
- `contracts/`, `backend/`: none. Every read and write exists: `GET`/`PATCH …/series`, `series:index`, `series:csv` (the template and Download, `core-api.yaml:6320-6340`), `GET`/`PUT`/`DELETE …/series/{type}/{attribute}/{component_name}` (`:6392-6552`), and the output reads (`:7170-7471`). Decisions 6B or 7B would add one.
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
| Re-apply lists each series with Keep or Drop | page test on the dialog |
| No accessibility violations | `axe-core` at the end of every test file |
| Edit a cell, load a CSV, save, and read the values back after a reload | Playwright journey, `frontend-next/e2e/series.spec.ts` |
| The panel and the page stay usable at the 2019 zonal scale | measurement recorded in each PR (decision 16) |
