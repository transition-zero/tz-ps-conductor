# Series editing design

Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-11-series-editing-design.md`, with the mockups beside it; after that the spec is, and
this body links to it. The work builds on top of #743, the top of the current import stack (#731 → #743).

## Goal and scope

A person editing a network in the app can:

1. **Define the time axis clearly:** start, end and step instead of a count, or upload the labels as a one-column CSV. The same fields serve the New network dialog and a new "Edit time axis" dialog.
2. **Give a series-capable parameter a series** (for example `p_max_pu` on a generator):
   - upload a one-column CSV of values, which must match the axis's length;
   - upload a two-column CSV of `timestep,value`; when it does not cover every timestep, choose how to fill the gaps;
   - copy another series that already exists;
   - download a CSV template to fill in, and download the series as it stands.
3. **Later in the epic, edit series in a grid:** one attribute across components, by timestep, with paste, fill down and validation.

Left out: snapshot weightings and investment periods (the model has neither); time zones (labels stay zone-free); series on outputs; charts of results (they share the chart decision below, but belong to the results work); cloud upload limits (#692).

### Mockups

Rendered from the app's own components with static data, light and dark at 1440×860. Two screens show options not chosen. One drift: the chart placeholder in 03 is out, since there is no chart in this epic (decision 11).

**New network: None / Define / Upload CSV; start, end, step with a live count** ([dark](2026-10-11-series-editing-mockups/01-new-network-time-axis-dark.png))

![New network: None / Define / Upload CSV; start, end, step with a live count](2026-10-11-series-editing-mockups/01-new-network-time-axis.png)

**New network: a CSV of timestep labels** ([dark](2026-10-11-series-editing-mockups/01b-new-network-time-axis-upload-dark.png))

![New network: a CSV of timestep labels](2026-10-11-series-editing-mockups/01b-new-network-time-axis-upload.png)

**Edit time axis: a 3-hour step ending on the last step that fits** ([dark](2026-10-11-series-editing-mockups/02-edit-time-axis-dark.png))

![Edit time axis: a 3-hour step ending on the last step that fits](2026-10-11-series-editing-mockups/02-edit-time-axis.png)

**Edit time axis while series exist: the series in the way, and Slice to a range** ([dark](2026-10-11-series-editing-mockups/02b-edit-time-axis-blocked-dark.png))

![Edit time axis while series exist: the series in the way, and Slice to a range](2026-10-11-series-editing-mockups/02b-edit-time-axis-blocked.png)

**Series panel as a side sheet (decided)** ([dark](2026-10-11-series-editing-mockups/03-series-panel-dark.png))

![Series panel as a side sheet (decided)](2026-10-11-series-editing-mockups/03-series-panel.png)

**Alternative: the panel docked beside the grid (not chosen)** ([dark](2026-10-11-series-editing-mockups/03b-series-panel-docked-dark.png))

![Alternative: the panel docked beside the grid (not chosen)](2026-10-11-series-editing-mockups/03b-series-panel-docked.png)

**One-column upload that matches the axis** ([dark](2026-10-11-series-editing-mockups/04-upload-single-column-dark.png))

![One-column upload that matches the axis](2026-10-11-series-editing-mockups/04-upload-single-column.png)

**One-column upload of the wrong length: Save off** ([dark](2026-10-11-series-editing-mockups/04b-upload-length-mismatch-dark.png))

![One-column upload of the wrong length: Save off](2026-10-11-series-editing-mockups/04b-upload-length-mismatch.png)

**Alternative: an upload into the draft (not chosen)** ([dark](2026-10-11-series-editing-mockups/04c-upload-into-draft-dark.png))

![Alternative: an upload into the draft (not chosen)](2026-10-11-series-editing-mockups/04c-upload-into-draft.png)

**Two-column upload with gaps and the fill options** ([dark](2026-10-11-series-editing-mockups/05-upload-two-column-fill-dark.png))

![Two-column upload with gaps and the fill options](2026-10-11-series-editing-mockups/05-upload-two-column-fill.png)

**Two-column rows not on the axis: refuse, or ignore them** ([dark](2026-10-11-series-editing-mockups/05b-upload-two-column-unknown-labels-dark.png))

![Two-column rows not on the axis: refuse, or ignore them](2026-10-11-series-editing-mockups/05b-upload-two-column-unknown-labels.png)

**Copy from another series, with a unit warning** ([dark](2026-10-11-series-editing-mockups/06-copy-from-dark.png))

![Copy from another series, with a unit warning](2026-10-11-series-editing-mockups/06-copy-from.png)

**Copy from: networks with another axis, disabled with the reason** ([dark](2026-10-11-series-editing-mockups/06b-copy-from-network-picker-dark.png))

![Copy from: networks with another axis, disabled with the reason](2026-10-11-series-editing-mockups/06b-copy-from-network-picker.png)

**Download CSV and Download template, with a sample** ([dark](2026-10-11-series-editing-mockups/07-template-download-dark.png))

![Download CSV and Download template, with a sample](2026-10-11-series-editing-mockups/07-template-download.png)

**Grid editor: one attribute across components, paste, fill down, a draft bar** ([dark](2026-10-11-series-editing-mockups/08-grid-editor-dark.png))

![Grid editor: one attribute across components, paste, fill down, a draft bar](2026-10-11-series-editing-mockups/08-grid-editor.png)

## Why this is not trivial

- **Labels are opaque strings and series line up with them by position.** The axis is `tuple[str, ...]`, unique and in source order, never sorted, with no zone, frequency or monotonic check (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:193-207`, `values.py:165-211`); parquet keys values by `timestep_index` (`tz_ps_models/series_table.py:12-18`). The UI makes `YYYY-MM-DDTHH:MM` labels (`frontend/src/features/networks/timesteps.ts:13-35`) while an imported NetCDF network carries `isoformat()` labels with seconds (`values.py:163-185`), so a two-column CSV must be matched to labels in the browser and turned into a positional list.
- **The axis cannot change while series exist.** `PUT …/timesteps` answers 409 `timesteps-have-series` for any change, listing the first 20 series in the way (`backend/src/tz_ps_composer/project.py:575-608`, `app.py:224-242`). Only `POST …/timesteps:slice` works then (`project.py:610-645`). Resending the same axis answers 200 even with series, because the no-op check comes first (`project.py:596-601`).
- **Series and components save separately.** `components:batch` refuses any series (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:1615-1624`, `2046-2061`, `2142-2160`); `PATCH …/series` saves many series as one version (`routes.py:669-711`). No route saves both together, and the client draft holds components only (`frontend/src/features/components/draft/draft.ts:15-38`).
- **Every series write is a version, even one that changes nothing** (`routes.py:770-772`), and its title and description are always set by the server (`routes.py:871-892`, `2553-2555`): a client cannot record how a series was made.
- **Series writes are JSON only**, with no size cap and no job (`routes.py:843-847`; `series_patch.feature:71-76`); `GET …/series` has no upper `limit`, so the client reads large series in windows.
- **The grid only marks a series where one is held.** The "series · N" chip comes from the series index (`frontend/src/features/components/grid/columns.tsx:252-261`) and such a cell is not editable (`columns.tsx:356-369`); the grid never reads `series_support`, so an optional field with no series has no way in.
- **Nothing is installed for CSV, charts, dates or virtual lists**, and ag-grid community has no clipboard or range selection (`frontend/package.json:33-79`, `frontend/src/lib/data-grid/edition.ts:29-48`). A new package needs a stated reason and an exact pin (`frontend/CLAUDE.md:38-44`).
- **The draft store has two traps:** a full localStorage silently falls back to an in-memory draft lost on reload, and an entry with an unknown `op` throws the whole draft away (`frontend/src/features/components/draft/store.ts:30-61`, `100-109`).
- **Validation has no bounds.** Values must be numbers or `"Infinity"`, `"-Infinity"`, `"NaN"`; `null`, booleans and other strings are refused (`backend/src/tz_ps_composer/series_patch.py:50-55`, `274-291`); the length must equal the axis (`_series_change_validation.py:144-162`). Fields carry a `unit` and a `default` but no min or max (`schemas.py:489-500`, `tz_ps_models/parameter.py:145-196`).

## Decisions

### 1. Where a CSV is parsed — **Decided**

- **Option A: in the browser, with a small parser of our own,** sending JSON to the routes that exist. No backend change; the preview, matching and fill all happen before anything is written. Excel quirks (a BOM, `;` separators, quoted fields) are the parser's job, tested at the parser's boundary.
- **Option B: in the browser, with papaparse** (a new, pinned dependency). Handles every quirk; adds a package for a few hundred lines of our own.
- **Option C: on the server,** a multipart route like the import's (`tz_ps_http/multipart.py`) where DuckDB (already a core dependency) reads the CSV. Large files never enter the browser, but the preview and fill need a round trip, and series routes grow a second content type.

**Recommendation:** A. Series are at most a few hundred thousand numbers; the browser already holds them for a preview, and A adds no dependency. Revisit with B if real files defeat the parser.

**Decided:** B, papaparse in the browser, pinned exactly; JSON to the existing routes, by @jdunkerley (design review in session, 10 Oct 2026).

### 2. How the time axis is defined — **Decided**

- **Option A: start, end and step, or a one-column CSV of labels,** as one shared field group (#712's `withFieldGroup`) used by New network and Edit time axis. Steps: 15 minutes, 30 minutes, 1 hour, N hours, 1 day. The end is inclusive. Labels stay `YYYY-MM-DDTHH:MM`, zone-free, generated in UTC wall-clock time as today. The count shows live.
- **Option B: keep start and count, add the CSV.** Smallest change, but "how many hours is 2030?" stays the person's problem.
- **Option C: start, end and step only.** No CSV of labels, so a non-regular axis (selected weeks, representative days) cannot be made in the UI.

**Recommendation:** A.

**Decided:** A: start, end and step, or a CSV of labels, as one shared field group, by @jdunkerley (design review in session, 10 Oct 2026).

### 3. Changing the axis once series exist — **Decided**

- **Option A: replace while no series exist; otherwise offer only "slice to a range"** (`timesteps:slice`), and explain the 409 with the series in the way. Uses the API as it is.
- **Option B: a new backend route that replaces the axis and resamples or drops every series** in one version. Powerful, and a large, lossy operation to design.
- **Option C: let the person remove every series first** (one `PATCH …/series`), then replace. Two versions, and the series are gone.

**Recommendation:** A now; B as its own epic if people need it.

**Decided:** A: replace while no series exist, otherwise slice to a range, by @jdunkerley (design review in session, 10 Oct 2026).

### 4. How a two-column CSV's timesteps are matched — **Decided**

- **Option A: normalise date-like labels, otherwise match exactly.** A label that parses as an ISO date-time matches regardless of `:00` seconds or a `T`/space separator; a zone or offset in the file is refused with a clear message; anything else is matched as an exact string (Calliope and other non-date labels).
- **Option B: exact string match only.** Simple and predictable, but a file exported with seconds fails against a UI-made axis.

**Recommendation:** A.

**Decided:** A: normalise date-like labels, otherwise match exactly, by @jdunkerley (design review in session, 10 Oct 2026).

### 5. Filling gaps, and rows not on the axis — **Decided**

- **Fill options:** refuse (the default), forward fill, back fill, linear interpolation, or a constant. The fill runs in the browser, and the preview marks every filled row.
- **Rows whose timestep is not on the axis:** listed (first few, then a count), with a choice to ignore them or cancel.
- **Alternative:** offer only refuse and constant, and leave interpolation to the person's spreadsheet.

**Recommendation:** the full set: forward, back, linear and constant cover the common cases and run on numbers the browser already holds.

**Decided:** the full set: refuse (default), forward, back, linear, constant, by @jdunkerley (design review in session, 10 Oct 2026).

### 6. Recording how a series was made — **Decided**

- **Option A: not recorded.** The version is titled `update series …` by the server.
- **Option B: series writes accept an optional `title` and `description`** (a small backend change, matching `components:batch`'s). The upload records "Upload p_max_pu for wind_north (forward fill, 48 values filled)"; a copy records its source.
- **Option C: keep provenance with the series itself** (new metadata in the document and parquet). Durable, and a storage change.

**Recommendation:** B, in its own small backend rung before the uploads.

**Decided:** B: series writes accept an optional title and description, by @jdunkerley (design review in session, 10 Oct 2026).

### 7. How an upload or copy is saved — **Decided**

- **Option A: written at once, one version per action,** through `PUT …/series/{type}/{attribute}/{component}` with `If-Match`; a 412 offers to reload. The person sees exactly what they saved.
- **Option B: added to the component draft** and saved with other edits. Needs a new draft entry kind (with a migration, since an unknown `op` drops the draft) and still saves as two versions, because the batch refuses series.

**Recommendation:** A. The client skips a write whose values match what is held, since the server versions a no-op.

**Decided:** A: written at once, one version per action, by @jdunkerley (design review in session, 10 Oct 2026).

### 8. How grid edits are saved — **Decided**

- **Option A: a series draft of its own,** held per network (sparse changes keyed by series and timestep, in IndexedDB rather than localStorage for size), shown in a draft bar, and saved as **one `PATCH …/series`**, so one version.
- **Option B: series entries in the component draft,** saved as a batch then a PATCH: two versions, not atomic.
- **Option C: a backend route that saves components and series as one version,** then B's draft. One version for mixed edits; a large backend change.

**Recommendation:** A. A grid of series changes saves atomically today; C can follow if mixed edits become common.

**Decided:** A: a series draft of its own, saved as one PATCH, by @jdunkerley (design review in session, 10 Oct 2026).

### 9. Copying from another series — **Decided**

- **Option A: the same network only.**
- **Option B: any network in the same project whose axis is identical,** picked as network → type → component → attribute from `series:index`, with a unit warning when the units differ.
- **Option C: any project.**

**Recommendation:** B. An identical axis keeps the copy positional and safe; other networks are listed but disabled with the reason.

**Decided:** B: any network in the same project with an identical axis, by @jdunkerley (design review in session, 10 Oct 2026).

### 10. The CSV template — **Decided**

- **Option A: two columns for one series**, headed `timestep,<attribute>` (for example `timestep,p_max_pu`), with every axis label filled in and the value column empty, or holding the current values when the series itself is downloaded. The unit goes in the file name, not a units row, so the file opens cleanly in a spreadsheet.
- **Option B: also a wide template** for one attribute across a type's components (`timestep,wind_north,solar_south,…`), uploaded as one `PATCH`.

**Recommendation:** A first; B in a later rung.

**Decided:** A first; the wide template in a later rung, by @jdunkerley (design review in session, 10 Oct 2026).

### 11. Previewing a series — **Decided**

- **Option A: statistics only** (length, min, max, mean, NaN count).
- **Option B: statistics, plus a chart** with shadcn `chart` (Recharts, with `react-is` pinned to React 19's), as `frontend/CLAUDE.md` already plans; points reduced before drawing. Two new dependencies, shared later with results charts.
- **Option C: statistics, plus a hand-drawn SVG sparkline.** No dependency; not a chart anyone can read values from.

**Recommendation:** A in the panel rung, B in its own rung.

**Decided:** A: statistics only; no chart in this epic, by @jdunkerley (design review in session, 10 Oct 2026).

### 12. The grid for editing series — **Decided**

- **Option A: the existing `DataGrid`** (ag-grid community): one attribute, rows by timestep, a column per component; our own paste handler (tab- and newline-separated text from Excel), fill down and "set a range"; the number editor module registered.
- **Option B: a purpose-built virtual table** (`@tanstack/react-virtual`, a new dependency): full control of selection and paste; everything else rebuilt.

**Recommendation:** A. The grid already virtualises, exports and is styled; only paste and range work are ours.

**Decided:** A: the existing DataGrid with our own paste, fill down and set range, by @jdunkerley (design review in session, 10 Oct 2026).

### 13. Where the series panel opens — **Decided**

- **Option A: a side sheet from the grid,** opened from a series chip or, for an optional field with no series, from a "+ Series" action that keys off `series_support`.
- **Option B: a page of its own** (`…/series/$type/$attribute/$component`), linkable and roomy, reached from the same chip.

**Recommendation:** A for the panel and uploads; the grid editor (decision 12) gets a page.

**Decided:** A: a side sheet; the grid editor has a page of its own, by @jdunkerley (design review in session, 10 Oct 2026).

### 14. An end that does not land on a step — **Decided**

- **Option A: stop at the last step that fits, and say so** ("ends at 21:00, the last step before 23:00").
- **Option B: refuse until the end lands on a step.**

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design review in session, 10 Oct 2026).

### 15. Two-column rows whose timestep is not on the axis — **Decided**

- **Option A: refuse by default, with an opt-in "Ignore these N rows"** whose count goes into the version's title.
- **Option B: ignore them by default,** with a note.

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design review in session, 10 Oct 2026).

### 16. Detecting a CSV header — **Decided**

- **Option A: a first row whose value cell is not a number is a header;** a unit suffix such as `p_max_pu [per unit]` is accepted, and the template's header carries the unit.
- **Option B: always require a header.**
- **Option C: never a header.**

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design review in session, 10 Oct 2026). Decision 10's template header therefore carries the unit, `timestep,p_max_pu [per unit]`, rather than putting it in the file name.

### 17. Making a network with no time axis — **Decided**

- **Option A: the time-axis switch offers None, Define and Upload CSV,** since today an empty count means no axis and start and end cannot say that.
- **Option B: only Define and Upload CSV,** so every network made in the UI has an axis.

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design review in session, 10 Oct 2026).

## Changes by package

- `frontend/src/features/forms`: adopt `createFormHook` (`useAppForm`, `withFieldGroup`) per #712; the time-axis field group.
- `frontend/src/features/networks`: New network's time axis; an Edit time axis dialog on the network page.
- `frontend/package.json`: `papaparse` (and its types), pinned exactly.
- `frontend/src/ui`: a radio group (`shadcn add radio-group`) for the fill options.
- `frontend/src/features/series` (new): CSV parsing (papaparse), label matching, fills, the series panel, upload and copy dialogs, templates, the series draft and grid editor.
- `frontend/src/features/components/grid`: a series action on series-capable cells.
- `frontend/src/lib/data-grid`: paste, fill down, the number editor module.
- `backend/libs/tz_ps_http`: optional `title` and `description` on series writes; contract and SDK.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Start, end and step make the expected labels and count, across a DST change | `renderWithRouter` on New network, MSW asserting the request body |
| A CSV of labels makes the axis; a repeated label is refused before sending | the same, with a `File` |
| Edit time axis replaces when no series exist and offers a slice when the server answers 409 | network page test with MSW 409 `timesteps-have-series` |
| A one-column CSV of the right length is written with `If-Match`; a wrong length disables Save | series panel test, MSW on `PUT …/series/…` |
| A two-column CSV with gaps fills as chosen and marks filled rows | parser and fill tests at the `features/series` module boundary, plus the dialog test |
| Rows off the axis are listed and can be ignored | dialog test |
| Copy offers only networks with an identical axis and warns on a unit mismatch | dialog test with two networks |
| The template holds every label and the header names the attribute | download test reading the saved `Blob` |
| A series write's title and description are kept | backend feature scenario |
| Grid edits, paste and fill down save as one `PATCH …/series` | grid page test |

## Sub-issues

1. #756 Define the time axis by start, end and step, or by a CSV, and commit the spec
2. #757 Edit a network's time axis
3. #758 Open a series panel from the grid
4. #759 Let a series write carry a title and description (backend)
5. #760 Upload a one-column series
6. #761 Upload a two-column series, matching timesteps and filling gaps
7. #762 Copy a series from another component or network
8. #763 Edit series in a grid
9. #764 Upload and download one attribute across many components
