# Series editing redesign

Owner: @jdunkerley. Designed in chat on 2026-10-26 and 2026-10-28; epic #1257.

It redesigns what #754 shipped (closed, 9/9 merged). It replaces the series side sheet's
layout, the upload and wide-upload dialogs and the per-attribute series grid page, and
keeps their parsing, matching, draft and save machinery where it still fits. It overlaps
#755 (chart a network's series, open, no sub-issues), whose decisions it settles for these
screens (decision 1).

## Goal and scope

A modeller gives components their series the way they usually work: **load a series from
a CSV for one value, or load a sheet of series for one attribute and map its columns to
components.** Values stay editable and correctable, and copying from another loaded
series stays. The entry point is the component type grid, visible enough to find.

### Mockups

Five boards, A to E. Each is a still of the design canvas.

![A: the type grid](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1259/A-type-grid.png?raw=true)

![B: one series](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1259/B-one-series.png?raw=true)

![C: load one series from a CSV](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1259/C-load-one-series.png?raw=true)

![D: every series for one attribute](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1259/D-every-series-one-attribute.png?raw=true)

![E: import a sheet and map its columns](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1259/E-import-sheet.png?raw=true)

- **A, where series start: the type grid.** A cell holding a series shows a
  **"Series · N"** chip, N being the length the series index already answers, and opens B.
  A series-capable cell without one shows its value and an outlined **"Add series"**
  button, which opens C. A column header holding series says how many ("3 series"), and
  links to D for that attribute; the page header has **Edit series**, also to D. **No
  sparklines in the grid.**
- **B, one series:** a panel with the component and attribute, "8,760 hourly values · min ·
  mean · max", a small chart of the year, and a grid of timesteps and values with range
  selection, **Set selected cells**, **Fill down** and **Undo**; a cell that is not a
  number is marked on the cell. At the bottom: **Load from CSV**, **Copy from another
  series**, **Remove series**, and Done.
- **C, load one series from a CSV:** the target and what it holds now ("No series yet ·
  1.0 at every timestep"), the file (rows, columns), a **Time column** and a **Value
  column**, then **Fit to the network's timesteps**: the file's resolution and span against
  the network's; when the years differ, **match by month, day and hour** or **by position
  from the start**; **between the file's values**, a straight line or hold the last value;
  empty values filled the same way; a preview of the file's points against the loaded
  hourly series. The button says what it writes ("Load 8,760 values").
- **D, every series for one attribute:** an attribute picker with each attribute's series
  count; filters on **name, bus, carrier** and other categorical fields, and on **with or
  without a series**; "412 of 2,643 generators match"; **components 8 at a time**, with
  Previous, "Page 1 of 52" and Next. A multi-line chart of the page ("Showing 1 to 7 Jan ·
  drag to zoom") and a grid of that page only, with the same range tools as B. A column
  without a series says so ("1.0, no series") and offers **Add series**. **Import a
  sheet**, and **Download CSV of the 412 matched**. Only the page's series are read.
- **E, import a sheet and map its columns:** the file, its time column, "4 of 6 columns
  matched"; for each file column a mini chart of its first week, a **Goes to** component
  picker matched by name, and a result: **Replaces its series**, **New series**, or **Not
  imported** ("No generator by this name"). A component no column reaches is named ("ccgt_es
  gets no column and keeps 1.0."). The same fitting as C, and a summary ("1 new series · 3
  replaced · 2 columns not imported") on the Import button.

### Left out until the owner says otherwise

- Charts beyond those shown: no sparklines in the grid, no results charts (#755 sub-issue 4,
  #1149).
- Applying one series to many components.
- Editing several attributes at once.
- Output series in D were read from the whole results body until the output series reads
  of `docs/specs/2026-11-02-output-series-reads-design.md`; D now pages them as it pages
  inputs (decision 8).
- Changing the time axis, which #754 settled (slice only, once series exist).

## Why this is not trivial

Line references are on `main` (314139929).

**What exists today, from #754 and later.**

- **The grid's entry point is hidden.** "+ Series" is `opacity-0` until the cell is hovered
  or focused (`frontend/src/features/components/grid/columns.tsx:279`), and it is not
  offered on a row the draft creates (`columns.tsx:264`). The chip reads `series · N` from
  the series index (`columns.tsx:109`, `:318-345`), which the type grid page reads without a
  value (`frontend/src/features/components/component-type-grid-page.tsx:176-179`). No column
  header carries a count; `seriesCount` already counts an index
  (`frontend/src/features/networks/network-components.tsx:20-32`).
- **The side sheet is B's starting point.** `SeriesSheet` shows statistics and a head-and-tail
  list of values, not a grid (`frontend/src/features/series/series-sheet.tsx:268-309`,
  `:513-552`). Its actions write at once: Upload CSV, Copy from, Upload for all, Edit in
  grid, Download CSV, Download all, a template menu, and Remove series as a `DELETE` with
  `If-Match` (`series-sheet.tsx:383-487`, `:621-706`).
- **The series grid page is D without paging.** `…/components/$type_/series/$attribute`
  shows one attribute, a column per component of the whole type
  (`frontend/src/features/series/series-grid-page.tsx:331-343`), reading every series of the
  attribute (`series-grid-page.tsx:317-323`). It already has range selection, Set selected
  cells, Fill down, paste, Undo and a draft bar (`series-grid-page.tsx:349-472`, `:574-617`).
  Only the sheet links to it (`series-sheet.tsx:246-259`, `:410-422`).
- **Grid edits go into a series draft of their own,** in IndexedDB
  (`frontend/src/features/series/series-draft-store.ts:5-8`): sparse text cells keyed by type,
  attribute, component and timestep (`frontend/src/features/series/series-draft.ts:8-17`). It
  saves as one `PATCH …/series` (`series-draft-save.ts:33-102`), and the component Save
  dialog saves it straight after a component save
  (`frontend/src/features/components/save/save-dialog.tsx:200-206`). The component import
  writes series into it too (`frontend/src/features/components/import/import-dialog.tsx:326-329`).
- **The draft is not built for loads.** It holds only cells as text: no removal and no
  whole-series entry (`series-draft.ts:8-17`). Every edit clones the whole draft
  (`series-draft.ts:46`), and Undo keeps 20 whole drafts (`frontend/src/features/components/undo-history.tsx:11`).
  A load of a sheet of 2,000 hourly series is 17.5 million cells.
- **The type grid page never shows the series draft.** Only the series grid page renders
  `SeriesDraftBar` (`series-grid-page.tsx:491-498`); the component draft bar has no series
  count (`frontend/src/features/components/draft-bar.tsx`). The Save dialog counts series
  edits only when both drafts share a base (`save-dialog.tsx:105-108`). Edits made in B on the
  type grid page would be invisible until Save.

**Reads that must narrow for "only the page's series are read".**

- **The route can already read one page.** `GET …/series` takes `type`, `attribute` and
  `component`, each repeatable, ANDed (`contracts/openapi/core-api.yaml:3070-3074`,
  `:3105-3113`; `backend/libs/tz_ps_http/src/tz_ps_http/routes.py:723-741`). The warehouse keeps
  only the selected series before it copies any row
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/git_document_store/_input_series.py:45-56`,
  `:76-85`). `series:index` answers every length with no value read (`core-api.yaml:3256-3270`;
  `backend/src/tz_ps_composer/project.py:584-602`).
- **The component reads already skip series** since #1236: `list_components` reads
  `_get_network_no_series` (`routes.py:1924`), so the client's whole-type read
  (`frontend/src/features/components/rows/component-rows.ts:13-53`) costs no series value.
  The server filters only by `name_prefix` (`core-api.yaml:4083-4090`), so D's filters run in
  the browser over rows it already holds.
- **Four client paths read the whole attribute today,** and each must narrow:
  - the series grid page (`series-grid-page.tsx:317-323`);
  - the draft's save, which reads every series of each edited attribute to rebuild the edited
    ones (`series-draft-save.ts:56-62`);
  - Download all (`frontend/src/features/series/wide-series-actions.tsx:78-90`);
  - the wide upload, to tell unchanged columns apart
    (`frontend/src/features/series/wide-upload-dialog.tsx:107-115`).
- **Reading is windowed by values, not components.** `readAttributeSeries` divides a 50,000
  value window among the components (`series-read.ts:13-15`, `:132-168`), so a page of 8 hourly
  series takes two requests.

**Writes.**

- **Every series write is a version, and can carry a title and description**
  (`core-api.yaml:3198`, `:3437`, `:3505`; `routes.py:835-884`). The server versions a no-op
  (`core-api.yaml:3433`), so the client skips one (`series-draft-save.ts:84-96`).
- **A `PATCH` is staged whole within the warehouse's DuckDB memory limit, or fails with 500**
  (`core-api.yaml:3177-3179`). The default is 1 GiB
  (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/duckdb_limits.py:13`). A sheet of
  2,000 hourly series is 17.5 million numbers, about 200 MB of JSON.
- **Series and components still save separately:** the batch refuses series, so a component
  save and its series draft are two versions (`save-dialog.tsx:200-206`).

**Fitting a file to the axis.**

- **Parsing, matching and filling already run in the browser,** with papaparse pinned
  (`frontend/package.json:50`; `frontend/src/features/series/csv.ts:1`, `:79`). The file is read
  whole with `File.text()` (`frontend/src/features/series/upload-series-dialog.tsx:297`,
  `wide-upload-dialog.tsx:272`), with no size limit; the component import caps at 5 MB
  (`frontend/src/features/components/import/import-dialog.tsx:60`, `:112`).
- **Matching is by label only.** A date-time label matches whatever its seconds or separator,
  anything else exactly; **a label with a zone or offset is refused**
  (`frontend/src/features/series/match.ts:20-42`, `:66-72`), and **a repeated timestep is
  refused** (`match.ts:84-90`), which is what a local-time file does at the autumn DST change.
  C's file column is named `utc_time`. Nothing matches across years or resolutions.
- **Filling is by position, and refuses at the ends.** Linear interpolation weights by index,
  not by elapsed time, and refuses a gap with no value after it (`frontend/src/features/series/fill.ts:33-42`,
  `:81-92`). A 3-hourly 2019 file ends at 21:00, so a straight line cannot fill 22:00 and
  23:00 of 31 December.
- **Axis labels are zone-free wall-clock times,** `YYYY-MM-DDTHH:MM` when the app makes them
  (`frontend/src/features/networks/timesteps.ts:48-73`), an `isoformat()` with seconds when a
  file brings them (`backend/libs/tz_ps_models/src/tz_ps_models/values.py:172-200`), and any
  string otherwise. An axis may be monthly or yearly, up to 100,000 steps
  (`timesteps.ts:19-26`, `:46`). A non-date axis cannot be matched by month, day and hour.
- **The wide upload refuses a column that names no component**
  (`frontend/src/features/series/wide-upload.ts:59-67`); E maps or skips it instead.
- **Copy from another series exists:** any type, component and attribute of any network in the
  project whose axis is identical, positionally (`frontend/src/features/series/copy-source.ts:5-53`;
  #754 decision 9).

**Charts.**

- **No chart library is installed** (`frontend/package.json:40-66`), and nothing in `src` draws
  one. `frontend/CLAUDE.md:68` confines `ag-charts-*` imports to `src/lib/data-grid/`. #1197
  decision 36 left the library to the owner, naming AG Charts Community as the candidate; #755
  decision 1 is still Open and recommends Recharts. The `frontend/CLAUDE.md` lines #755 cites
  for Recharts are no longer there.
- **Every board but A draws a chart,** and D's zooms. A year of hours on 8 lines is 70,080
  points, too many for one SVG path each without reduction. Values include `"NaN"` and the
  infinities as strings (`series-read.ts:226-255`).

## Decisions

### 1. Decided by @jdunkerley in chat (2026-10-26 and 2026-10-28) — **Decided**

- Users usually load a series: a CSV for one value, or a sheet of series for one attribute,
  mapped to components.
- Applying one series to many components is not needed. Copying from another loaded series is
  useful.
- Manual entry is rare, but values must be editable and correctable.
- Interpolation is liked but needs work.
- The current series experience is confusing, and the "+ series" control is too subtle.
- **No sparklines in the grid** (2026-10-28), because they would need every series' values
  read.
- **Board D shows components 8 at a time, with filters** (2026-10-28).

**Decided:** as above, by @jdunkerley in chat (2026-10-26 and 2026-10-28).

### 2. Which chart library — **Decided**

B, C, D and E each draw one; D needs drag to zoom.

- **Option A: uPlot,** pinned, behind a small `src/lib/chart` wrapper. Canvas, about 50 KB,
  fast at 100,000 points, drag-to-zoom built in. Styling and the tooltip are ours. A new layer
  entry in `scripts/check-boundaries.ts`, as `frontend/CLAUDE.md:66-67` requires.
- **Option B: AG Charts Community,** the grid's maker and #1197's candidate; `frontend/CLAUDE.md:68`
  already reserves its import path. Canvas. Its zoom is, as far as the research found, an
  Enterprise feature, so D's drag to zoom would be ours. To confirm before choosing.
- **Option C: shadcn `chart` (Recharts),** #755's recommendation. SVG, styled with our tokens;
  needs `react-is` pinned and points reduced before drawing; zoom is ours.
- **Option D: our own SVG line,** min–max reduced. No dependency. Enough for B, C and E's small
  charts; D's zoom and hover are ours to build.

Whichever is chosen, the same chart serves #755, which this epic then supersedes for the series
screens; #755 keeps run outputs.

**Recommendation:** A. It is the only option with zoom and long series both built in, and a
wrapper keeps the choice replaceable. Reduce points min–max per pixel (#755 decision 2A).

**Decided:** A, uPlot, for the series charts; the run-results charts are decided separately later. By @jdunkerley in chat (2026-10-28).

### 3. Where fitting and interpolation run — **Decided**

- **Option A: in the browser,** extending `match.ts` and `fill.ts` into one fit module that the
  C and E dialogs share. No contract change; the preview is instant; the write is the JSON the
  routes already take. Costs: the whole file is in memory (`File.text()`), so a cap is needed,
  as the component import has (5 MB, `import-dialog.tsx:60`).
- **Option B: on the server,** a multipart route as `networks:import` is (#1019), with DuckDB
  reading the CSV. Large files never enter the browser, but every change of a fit option is a
  round trip, the preview needs a second route, and the series routes grow a second content
  type. A contract change.
- **Option C: the browser, with papaparse streaming in a worker,** to lift the cap later
  without a server change.

**Recommendation:** A, with a cap of 50 MB (a sheet of about 300 hourly columns), stated on the
drop zone. #1100's columnar input and #754 both chose the browser for the same reasons; C is
the way past the cap if real files need it.

**Decided:** A, in the browser, with a 50 MB cap. By @jdunkerley in chat (2026-10-28).

### 4. Which time formats, and how a zone is read — **Decided**

- **Option A: ISO 8601 only:** `YYYY-MM-DD`, then `T` or a space, `HH:MM`, optional seconds,
  optional `Z` or offset. A zoned time is converted to UTC and the zone dropped, and the fit
  says so ("times converted from UTC+01:00"). Anything else is refused with an example of what
  is read.
- **Option B: A, plus Excel's `d/m/yyyy h:mm`, read day first,** with the assumption shown and
  refused when a day is above 12 in the month column.
- **Option C: refuse a zone, as today** (`match.ts:66-72`).

**Recommendation:** A. The axis is zone-free wall-clock time (`timesteps.ts:50-51`), and UTC is
the reading that keeps every hour once. B can follow when a real file needs it.

**Decided:** A, ISO 8601 only; a zoned time is converted to UTC. By @jdunkerley in chat (2026-10-28).

### 5. How the fit matches years, resolutions, leap years and DST — **Decided**

Each part is a sub-choice; the recommendation is the first unless said.

- **"Match by month, day and hour"** (years differ): each axis step takes the file's value at
  the same month, day and time of day, in the file's year.
  - **A file with no 29 February** (2019) against a leap axis (2028): **29 February takes 28
    February's values**, or is filled by the between-values method (a 25-hour straight line).
  - **A file with 29 February** (2024) against a common year (2030): its 29 February is left
    out, and the summary says so.
  - **Weekdays are not aligned:** 1 January 2019 is a Tuesday, 1 January 2030 a Tuesday too,
    but 2028 starts on a Saturday. A load profile wants weekday alignment; **leave it out**,
    or add "match by week and weekday" as a third choice.
- **"Match by position from the start":** the file's first time lands on the axis's first, and
  **elapsed time is kept**, so a 3-hourly file stays 3-hourly; or **rows are counted**, so row
  n lands on step n whatever the steps. A non-date axis fits by label match only, as below.
- **A coarser file** (3-hourly into hourly): the between-values method fills the steps, **and
  holds the nearest value past the file's last point**, so 22:00 and 23:00 of 31 December are
  filled (`fill.ts:81-92` refuses today); or refuse there, as today.
- **A finer file** (15-minute into hourly): **the mean over each axis step**, or the value at
  the step's start.
- **The straight line weights by elapsed time,** not by row as `fill.ts:33-42` does; the two
  agree only on a regular file.
- **DST in a local-time file:** the repeated autumn hour **keeps its first value** (or the mean),
  the missing spring hour is filled by the between-values method, and the summary lists both.
  Today a repeat is refused (`match.ts:84-90`). With decision 4A, a file with offsets has no
  repeat.
- **An axis that is not regular** (representative days, a CSV of labels): fit by label match
  only, as today; the year and resolution choices are not shown. C reads a file with no time
  column by position when its row count equals the axis's, and its summary says so (owner,
  2026-10-29).

**Recommendation:** the first option of each, without weekday alignment in this epic.

**Decided:** the first option of each sub-choice, with no weekday alignment in this epic. By @jdunkerley in chat (2026-10-28).

### 6. How D reads its page of series — **Decided**

- **Option A: the existing `GET …/series`, with `type`, `attribute` and the page's eight
  `component` names.** No contract change, and the warehouse copies only those
  (`_input_series.py:76-85`). The filters and the page are worked out in the browser from the
  component rows (already whole, `component-rows.ts:13-53`) and `series:index`. Components
  with no series on the page cost nothing.
- **Option B: a new route** that takes the filters and a page of components and answers the
  page's series, so the server does the filtering. A contract change, and a second copy of
  filtering the client already does.
- **Option C: the component list's pages carry their series' values.** Breaks #1236's rule
  that component reads touch no series, and the list knows no attribute.

**Recommendation:** A. The client already holds every row the filters need, and the route
already narrows.

**Decided:** A, the existing `GET …/series` with the page's eight components. Also: B and D must show visibly that a page's series are loading, because today's panel looks broken on large sets. By @jdunkerley in chat (2026-10-28).

### 7. What D's "other categorical fields" are — **Decided**

- **Option A: every input field of type `string` or `bool`** of the component type
  (`ValueType`, `core-api.yaml:1733-1736`), with references (bus, carrier) first, as one
  multi-select each over the values the rows hold. Works for every framework with no list.
- **Option B: a fixed set per framework** (PyPSA: bus, carrier; Calliope: node, tech). Short
  and predictable; a list to keep.
- **Option C: name, bus and carrier only,** as the mockup shows, with "with or without a series".

**Recommendation:** A, with fields that hold one value across the whole type left out, so the
bar stays short.

**Decided:** A, text and true/false inputs, references first, with single-valued fields left out. By @jdunkerley in chat (2026-10-28).

### 8. What happens to today's series grid page and the side sheet — **Decided**

- **Option A: replace both.** The type grid opens B in place of the sheet; D replaces the grid
  page; `…/series/$attribute` redirects to D with the attribute chosen, keeping `?version=` for
  the read-only view (`series-grid-page.tsx:86-95`). An output attribute keeps today's
  read-only page, since paging saves no read there (`series-read.ts:58-70`).
- **Option B: keep the grid page beside D** as "every component at once".
- **Option C: replace, with no redirect.**

**Recommendation:** A. Two pages for one job is the confusion the owner named; the redirect keeps
version links working.

**Decided:** A, replace both; the old URL redirects to D, keeping `?version=`. By @jdunkerley in chat (2026-10-28).

**Reopened for outputs** by `docs/specs/2026-11-02-output-series-reads-design.md`: D pages an
output as it pages an input, from `…/results/series` at a named version, with its holders from
`…/results/series:index`, and the server writes its CSV.

### 9. What the sheet's other actions become — **Decided**

B shows Load from CSV, Copy from another series and Remove series only. Today's sheet also has
Download CSV, Download all, Download template, the wide template and Upload for all
(`series-sheet.tsx:383-475`).

- **Option A: drop them from B.** Download CSV and the sheet import live on D (Download CSV of
  the matched set, Import a sheet). Templates go: C and E read any file with a time column, and
  C also reads a one-column file by position when its rows equal the axis.
- **Option B: keep one-series Download CSV in B** as a menu item.
- **Option C: keep everything** behind a "More" menu.

**Recommendation:** B. A one-series download is cheap (the panel has read it) and is how a person
corrects a series in a spreadsheet.

**Decided:** B, keep a one-series Download CSV in B. By @jdunkerley in chat (2026-10-28).

### 10. How B, C, D and E reach the draft, Undo and the save — **Decided**

- **Option A: cell edits go to the series draft; loads, copies and removals write at once.**
  Set, Fill down, paste and typing in B and D are draft cells with the existing Undo
  (`series-grid-page.tsx:349-368`), saved through the draft bar as one `PATCH`. C, E, Copy and
  Remove each write one titled version straight away, as #754 decided (its decisions 6 and 7).
  A load into a series that the draft has edited first asks to save or discard those cells, or
  the draft goes stale on its base. The draft keeps its shape and its memory cost.
- **Option B: everything goes to the draft.** The draft gains whole-series entries (values as
  numbers) and removals, with a migration of the stored shape; Undo then holds 20 copies of
  whatever was loaded (`undo-history.tsx:11`), so a whole-series entry must be shared between
  snapshots, not cloned (`series-draft.ts:46`). One save for everything, and a load can be
  undone before it is saved.
- **Option C: everything writes at once,** with no series draft. Simplest, but every Fill down
  is a version and Undo is a restore.

Either A or B also needs:
- **the series draft shown on the type grid page,** in the component draft bar or beside it,
  since B edits there and nothing shows them today (`draft-bar.tsx`);
- **the draft's save narrowed to the edited components,** not the whole attribute
  (`series-draft-save.ts:56-62`).

**Recommendation:** A. Loads are the common case and are already one titled version each; cell
edits are the rare correction that wants Undo. B's memory cost and migration buy an undo for the
rare mistake a version restore already covers.

**Decided:** A, cell edits go to the series draft; loads, copies and removals write at once. By @jdunkerley in chat (2026-10-28).

**Revised (2026-11-11):** narrowed by decision 7 of
`docs/specs/2026-11-10-one-draft-for-components-and-series-design.md`, which chose C: on a
component the draft creates, Load from CSV and Copy go into the draft as a whole series, since
there is no saved component to write to. On a saved component they still write at once, and
Remove and Import a sheet keep A everywhere.

### 11. Undo when both drafts are on one page — **Decided**

B opens over the type grid, which has the component draft's Undo and Ctrl/Cmd+Z
(`component-type-grid-page.tsx`, `DataGrid`'s `onUndo`).

- **Option A: one history per draft, scoped by focus:** inside B, Undo undoes series cells;
  outside it, component edits.
- **Option B: one merged history** across both drafts, in the order the edits were made.

**Recommendation:** A. It is how the two pages work apart today; B needs a history that spans two
stores.

**Decided:** A, one history per draft, chosen by focus. By @jdunkerley in chat (2026-10-28).

**Revised (2026-11-11):** reopened by decision 9 of
`docs/specs/2026-11-10-one-draft-for-components-and-series-design.md`, which chose B: with one
draft there is one history, in the order of the edits, and Ctrl/Cmd+Z and the bar's Undo step
back through component and series edits alike, inside B too.

### 12. How E writes a large sheet — **Decided**

- **Option A: one `PATCH`,** one version, refused before sending above a size the server's
  default 1 GiB staging takes safely (say 20 million values, stated in the summary).
- **Option B: one `PATCH` per group of columns,** several versions titled "1 of 3" and so on.
  No size ceiling; not atomic, and a failure part way leaves some written.
- **Option C: a new route** that stages the sheet in parts and commits once. A contract and
  warehouse change.

**Recommendation:** A, with the limit tied to decision 3's file cap, so one never blocks the other.

**Decided:** A, one `PATCH`, refused above about 20 M values. By @jdunkerley in chat (2026-10-28).

### 13. Download CSV of the matched set — **Decided**

- **Option A: the matched set, read in pages of components and written as one wide CSV in the
  browser,** with a cap (say 10 million values, about 120 MB of CSV) that refuses with the count.
- **Option B: the page only.** Cheap, but not what the button says.
- **Option C: a server route that writes the CSV with DuckDB** (`GET …/series.csv` or
  `Accept: text/csv`), streamed, with no browser cap. A contract change.

**Recommendation:** A now, through `writeWideCsv`, which the import reads back; C as a follow-up if
the cap is hit.

**Decided:** A, the matched set in the browser, capped at about 10 M values. By @jdunkerley in chat (2026-10-28).

**Followed by C** (#1287, decided by @jdunkerley 2026-10-29): `POST …/series:csv` takes the type,
the attribute, the components and the version, and streams the file `writeWideCsv` would write,
a block of timesteps at a time. D downloads it through the generated client, so a refusal is a
toast, and with unsaved draft edits it saves the draft first. The browser's cap and its merge of
the draft into the file are gone.

### 14. How Copy from another series picks its source — **Decided**

- **Option A: any component and attribute, in any network of the project with an identical axis,**
  as today (`copy-source.ts`; #754 decision 9).
- **Option B: the same attribute by default,** with "any attribute" one click away, and the source
  network's axis fitted through decision 5 when it differs, instead of being disabled.
- **Option C: the same network only.**

**Recommendation:** B. The same attribute is the usual copy (a solar profile to another solar
plant), and fitting makes another year's network usable, which is the same need as C's "years
differ".

**Decided:** B, the same attribute first, with another network's axis fitted. By @jdunkerley in chat (2026-10-28).

### 15. Add series on a component the draft creates — **Decided**

"+ Series" is not offered on a created row (`columns.tsx:264`), because a series write needs the
component saved.

- **Option A: keep it off,** with the button disabled and its tooltip saying to save first.
- **Option B: allow it into the series draft** (decision 10B), saved after the component as
  `save-dialog.tsx:200-206` already orders it.

**Recommendation:** A with decision 10A; B only with 10B.

**Decided:** A, keep it disabled until the component is saved. By @jdunkerley in chat (2026-10-28).

**Revised (2026-11-11):** reversed by
`docs/specs/2026-11-10-one-draft-for-components-and-series-design.md` (decisions 6 and 7):
"Add series" is offered on a created row, and the series is saved with the component in one
version.

### Claude's calls

Reversible, and listed for the owner to overturn:

- **E matches a column to a component by name ignoring case and surrounding spaces;** two
  components equal under that are matched by exact name only.
- **"Series · N" counts values** from `series:index`, formatted as the grid formats numbers.
- **A header's series count links to D for that attribute**; the page's Edit series opens D on
  the first attribute holding a series, or the first series-capable one.
- **D's filters and page live in the URL search,** so a page can be linked and Back works.
- **C and E show the fit only when it does something:** the same years and resolution hide the
  year and between-values choices ("Same resolution, so nothing is filled.", as board E shows).

## Changes by package

- `frontend/package.json`: the chart library, pinned exactly (decision 2).
- `frontend/src/lib/chart` (new, decision 2A): a line chart with min–max reduction, a time axis,
  hover and drag to zoom; an import rule in `scripts/check-boundaries.ts` and `frontend/CLAUDE.md` confining `uplot` to this directory.
- `frontend/src/features/components/grid`: the visible Add series button, the "Series · N" chip,
  the header's series count; Edit series on the type grid page.
- `frontend/src/features/series`:
  - `series-sheet.tsx` becomes B: chart, a grid of one series with the range tools, the bottom
    actions;
  - a fit module from `match.ts` and `fill.ts`: years, resolutions, leap days, DST, zones;
  - a C dialog in place of `upload-series-dialog.tsx`, and an E dialog in place of
    `wide-upload-dialog.tsx` and `wide-upload.ts`;
  - D, a new page in place of `series-grid-page.tsx`: attribute picker, filters, paging, chart,
    grid, Import a sheet, Download CSV;
  - `series-read.ts`: a read of named components; `series-draft-save.ts` narrowed to the edited
    components; the series draft shown on the type grid page;
  - `copy-series-dialog.tsx`, `copy-source.ts`: decision 14.
- `frontend/src/routes`: D's route; a redirect from `…/series/$attribute`.
- `frontend/CLAUDE.md`: the shared-pieces table, for each piece that moves or goes.
- No backend or contract change, if decisions 3, 6, 12 and 13 take their recommendations.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A held series shows "Series · N" from the index, and no series value is read to draw the grid | type grid page test, MSW failing any `GET …/series` |
| Add series is visible without hover and opens C; a header counts its series | the same |
| B edits, Set selected cells, Fill down and Undo change the series draft, and the type grid page shows it | `renderWithRouter` on the type grid with B open |
| Remove series writes one version with `If-Match` | B test, MSW on `DELETE …/series/…` |
| A 3-hourly 2019 file fits an hourly 2030 axis by month, day and hour, a straight line or held value between points, held at the end | fit tests at the `features/series` module boundary |
| 29 February: a 2019 file into 2028 takes 28 February; a 2024 file into 2030 leaves it out and says so | the same |
| A zoned time is read as UTC; a local-time file's repeated hour keeps its first value | the same |
| Match by position keeps elapsed time; a non-date axis fits by label only; C reads a one-column file whose rows equal the axis by position | the same, plus the C dialog test |
| C writes one titled version with the fitted values | C dialog test, MSW on `PUT …/series/…` |
| D reads only the page's eight series, by `component` | D page test, MSW asserting the query |
| D's filters (name, categorical fields, with or without a series) and paging narrow the matched set | the same |
| Saving D's draft reads only the edited components | D page test, MSW asserting the query |
| E matches columns by name, lets a column be re-pointed or skipped, and writes one `PATCH` | E dialog test |
| E refuses a sheet past the size limit before sending | the same |
| Download CSV writes the matched set and reads back through E as unchanged | D test reading the saved `Blob`, then E |
| The old series grid URL lands on D with the attribute and version kept | route test |
| Copy offers the same attribute first, and fits another axis | copy dialog test |

### Testing at the 2019 zonal scale (owner, 2026-10-28)

Each rung is tried, at least by experiment, against `Historical_2019_zonal.nc`: 2,643 generators, 8,760 hourly timesteps, and 1,967 series holding 17.2 M values. The PR reports, for its screens:
- the time to first paint and to usable;
- the browser memory;
- the server reads it caused.

Boards B and D show visibly when a page's series are loading. A screen that reads more than its page, or stalls at this scale, does not pass.
