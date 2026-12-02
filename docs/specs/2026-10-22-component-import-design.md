# Component import — design

Epic: [#1065](https://github.com/transition-zero/tz-ps-composer/issues/1065). Its sub-issues are #1066–#1071.

## Goal and scope

On a component type page (`/projects/$project/networks/$name/components/$type`), a person imports a set of components of that one type from a file. The file is CSV, or JSON as an array of objects or as JSON lines. The import goes into the page's draft, beside any other unsaved edits, and is saved later with the existing Save, as one batch. Before anything reaches the draft, a review shows each row as new, changed, unchanged or refused, with the reasons.

**Out of scope:**
- `.xlsx`, which needs a dependency (decision A);
- deleting components the file does not list (decision D);
- a server dry run (decision H);
- moving the component draft out of localStorage (decision J).

The drop-import pieces of epic #1019 were built domain-free for this: `FileDropZone`, `useFileDrop`, `progressToast` and `useWindowDropHandler` (PR #1049).

## Why this is not trivial

Paths are under `frontend/src/` unless given in full. `HTTP` is `backend/libs/tz_ps_http/src/tz_ps_http`.

- **The batch reports one refusal per save.** Each operation is applied in turn, and the first `ValueError` becomes one `BatchRefusedError` at `operations[n]` (`HTTP/routes.py:1674-1682`, `:1836-1844`). There is no dry run. Without full checks in the browser, a file with 30 bad rows would take 30 save attempts.
- **The component draft lives in localStorage and is rewritten as JSON on every edit** (`features/components/draft/store.ts:92-111`). When the quota is full, it keeps the draft in memory without saying so (`:15-16`, `:107-108`). A reload then loses the import.
- **The draft's lookups are linear** (`draft/draft.ts:71-73`, `:106-123`). An import must build its entries in one pass and write them with one `updateDraft`, as `editMany` does (`grid/draft-edits.ts:48-60`).
- **#1045's CSV export does not read back cleanly** (`lib/data-grid/data-grid.tsx:148-204`):
  - its headers are display names;
  - an unset field is written as its default (`grid/columns.tsx:89-93`);
  - curves and series become `curve · N points` and `series · N`;
  - rows the draft deletes are included;
  - its formula guard differs from the one in `features/series/csv.ts:27-40`.
- **The JSON export carries `unmapped`, which a write refuses** (`HTTP/schemas.py:347-372`).
- **The server refuses a plain value for an attribute where that component holds a series** (`HTTP/routes.py:2402-2419`). The import therefore needs the network's series index.
- **Port-family members and Calliope's bracketed attributes are not in the type's field list.** A `bus2` header, or `cost_flow_cap[carriers=power,costs=monetary]`, must be matched against `port_families[].pattern` (`grid/grid-fields.ts:117-131`).
- **References must be checked against other types' rows, against the draft, and against names created by the same file** (`add/sheet-field.tsx:325-362`).
- **The draft interacts with an import:**
  - a row named after a component the draft deletes would become a create of an existing name, which returns 409 on save (`draft.ts:303-313`);
  - a name a draft rename gave up stays taken (`grid/values.ts:91-97`).
- **A window-drop handler on the type page replaces the network import there** (#1049 `features/shell/window-drop.tsx:34-88`). A `.nc` dropped on that page is refused as not a `.csv` or `.json` file.

## Decisions

### A. File formats — **Decided**

- **A1: CSV, plus JSON (an array or JSON lines); no `.xlsx`.**
  - papaparse is installed, and `parseCsv` already guesses the delimiter and reads a decimal comma under `;` (`series/csv.ts:62-116`, `:190-191`).
  - A spreadsheet user saves as CSV first.
- **A2: A1 plus `.xlsx` now.** This needs a new package (SheetJS or exceljs) and your approval (frontend CLAUDE.md, Setting things up). It adds bundle weight and coercion problems: dates, and numbers stored as text.
- **A3: CSV only.** It loses JSON's exact curves and nulls.

**Recommendation:** A1, with `.xlsx` a later issue. Strip a byte-order mark explicitly. Tell the two JSON shapes apart by whether the first character is `[`.

**Decided:** A1: CSV, plus JSON as an array or JSON lines; no `.xlsx`. by @jdunkerley (in session, 2026-10-22).

**Revised 2026-10-23 by @jdunkerley:** JSON may also hold columnar objects, whose `name` is a list and whose other values are each one value or one per name, and a file that opens with `{` is parsed whole before it is read as JSON lines (epic #1100, `docs/specs/2026-10-23-columnar-component-input-design.md`).

**Revised 2026-11-06 by @jdunkerley:** JSON import and export of components were removed, from the component import and from every data grid's Export menu, so both now take and write CSV only. A CSV cannot carry per-component series or curves, which the owner accepted, and an old JSON export no longer re-imports. The text below describes the first design.

### B. Where the import lands — **Decided**

- **B1: Into the draft, as one `updateDraft`.** Rows then show as created or changed in the grid, and the existing save, rebase and refusal paths apply.
- **B2: Straight to a batch save.** There is no review in the grid, and it races any draft already open through `If-Match`.

**Recommendation:** B1.

**Decided:** B1: into the draft, as one `updateDraft`. by @jdunkerley (in session, 2026-10-22).

### C. A file row whose name already exists — **Decided**

The name may exist in the saved network or in the draft.

- **C1: Update (merge).** The file's values are written over the component, and columns it leaves out are kept.
- **C2: Replace.** Every input the file does not set is cleared. A CSV saved with "selected columns" would wipe data.
- **C3: Skip.** Only new names are added.
- **C4: Ask once per import.** The review offers "Update existing" or "Skip existing", defaulting to Update.

Special cases:
- **Duplicate names within the file:** refuse every row that shares the name, listing the row numbers.
- **A name the draft deletes:** refuse it, with "<name> is deleted in your draft".
- **A name the draft creates:** merge the row into that create.
- **Names are trimmed and compared exactly, case included,** as the server compares them (`grid/values.ts:99-100`).

**Recommendation:** C4, plus the special cases above.

**Decided:** Ask once per import, with three choices: **Update existing** (the default, a merge), **Skip existing**, and **Rename** (import the row as a new component under the next free name). Duplicate names within the file are refused. The other special cases are as listed above. by @jdunkerley (in session, 2026-10-22).

### D. Components the file does not list — **Decided**

- **D1: Left alone.** The import only adds and updates.
- **D2: Offered for deletion,** for a full sync. This needs the cascade and referrer plan from `delete/plan.ts`.

**Recommendation:** D1, with D2 a later issue if anyone asks.

**Decided:** D1: left alone. by @jdunkerley (in session, 2026-10-22).

### E. Mapping columns and keys — **Decided**

- **E1: Exact attribute names only.**
- **E2: Match in order:**
  1. the attribute name;
  2. a port-family pattern;
  3. the export's display name;
  4. `name [unit]`, read with `readSeriesHeader`.
- **E3: E2, plus a match on the attribute name ignoring case.**

**Columns that match no field:**
- Unknown columns are ignored with a warning naming them, or else refuse the file.
- Output columns and `unmapped` are ignored with a warning.
- A `component_type` naming another type refuses the row (`HTTP/routes.py:1738-1739`).

**Recommendation:** E2, with unknown columns ignored and warned about.

**Decided:** E2: the attribute name, then a family pattern, then the display name, then `name [unit]`. Unknown columns, output columns and `unmapped` are ignored with a warning. A `component_type` naming another type refuses the row. by @jdunkerley (in session, 2026-10-22).

**Settled in the build (#1066):** two columns that map to one field refuse the file, naming both. A `name [unit]` header whose unit is not the field's is ignored with a warning, since its values would be read in the wrong unit.

### F. Reading values — **Decided**

- **Typing:** each CSV cell is read by the field's `value_type`, as `parseValue` reads it (`grid/values.ts:32-73`). It also reads a decimal comma under `;`, and `inf` and `nan` as `readValue` does (`series/csv.ts:183-204`). JSON values are checked against `value_type`.
- **An empty CSV cell:**
  - **F1:** leaves the field as it is;
  - **F2:** clears it.

  In JSON, `null` clears the field, as a merge patch does.
- **A cell equal to the default, on a field the component leaves unset,** counts as unchanged. This repairs the export writing defaults as values. The cost: an import cannot pin a value that equals the default.
- **Bools:** `true`/`false` only, or also `1`/`0`, `yes`/`no` and `TRUE`/`FALSE`, as spreadsheets write them.
- **References to a component that does not exist:** a required one refuses the row and an advisory one warns, as the add sheet does (`add/sheet-field.tsx:347-362`). A name the same file creates counts as existing only while the row that creates it is applied: when that row is refused, a required reference to it refuses the referring row too, and an advisory one warns (#1069).
- **The formula guard:** one leading `'` before `= + - @` is stripped (`series/csv.ts:27-40`).

**Recommendation:** F1; the default rule; the spreadsheet bool spellings; the reference rule; strip the guard.

**Decided:** F1: an empty cell leaves the field as it is, and a JSON `null` clears it. Also the default rule, the spreadsheet bool spellings, the reference rule (a required reference refuses the row, an advisory one warns) and stripping the formula guard. by @jdunkerley (in session, 2026-10-22).

### G. Series and curve attributes — **Decided**

**A cell for an attribute where that component holds a series:**
- **G1:** skip it with a warning, "holds a series; left as it is";
- **G2:** refuse the row.

**The export's `series · N` and `curve · N points` labels:** skip them silently.

**Curves:** accepted from JSON as an object of points, at least two, checked. Refused from CSV.

**A series array in JSON:**
- **G3:** refuse it, and point to "Upload for all";
- **G4:** write it into the series draft. A series cannot be saved until its component is saved, and the two drafts save as two versions (`features/series/series-draft.ts`).

**Recommendation:** G1, JSON curves, and G3.

**Decided:** G1 and JSON curves, as recommended. **For series arrays, G4:** a JSON array is written into the series draft. Its length must equal the network's timesteps, or the row is refused. **Saving does both in one go:** when the component draft's Save succeeds, it saves the series draft straight after, as a second version with the new version's `If-Match`. That covers series of components the same save created. If the series save is refused, the series draft stays, with its own Save bar. by @jdunkerley (in session, 2026-10-22).

### H. Checking and reviewing — **Decided**

- **H1: A review step before the draft, with every check in the browser.** The flow is read, plan, then a table of rows (new, changed, unchanged, refused, with messages), then "Add N and update M in the draft". It follows the read, plan and preview shape of the wide series upload (`series/wide-upload.ts:53-125`, `wide-upload-dialog.tsx`).
- **H2: Straight into the draft.** Problems show only at save, one per attempt.
- **H3: H1 plus a server dry run.** This means a new `dry_run` on `components:batch`, and gathering every operation's refusal. It is backend and contract work.

**Refused rows:**
- left out of the apply, which goes ahead with the rest;
- or the apply is blocked until the file is fixed.

**Recommendation:** H1, with refused rows left out and their count shown on the button. A plain table, not `CheckTree`.

**Decided:** H1: a review in the browser. Refused rows are left out of the apply, and the button shows the count. by @jdunkerley (in session, 2026-10-22).

### I. Entry points — **Decided**

- **I1: An "Import" button next to Export,** opening a dialog with a `FileDropZone` that accepts `.csv` and `.json`.
- **I2: A window drop on the type page.** The page registers `useWindowDropHandler` with "Drop a .csv or .json file to import <type>", and opens the dialog at its review. A `.nc` dropped there is refused as not a `.csv` or `.json` file. It needs #1049 merged.
- **I3: Both.**

**Recommendation:** I3, with the window drop as its own rung.

**Decided:** I3: the Import button and a window drop on the type page; the drop passes a `.nc` on to the network import. by @jdunkerley (in session, 2026-10-22).

**Revised 2026-10-23 by @jdunkerley:** the type page no longer takes a `.nc`. A dropped `.nc` becomes a new network only on a project page or above (#1096, PR #1098). Merging a `.nc` into a network from its page is #1097.

### J. Size — **Decided**

- **J1: No cap.** This risks the localStorage quota.
- **J2: A cap on rows and file size,** set after timing a batch of 5,000 creates on the server. Also a toast when the draft cannot be stored, where today it says nothing.
- **J3: Move the component draft to IndexedDB,** as the series draft is. It is the larger change.

**Recommendation:** J2, starting at 5,000 rows and 5 MB, with the storage toast.

**Decided:** J2: a cap of 5,000 rows and 5 MB, tuned after timing a batch of 5,000 creates, plus a toast when the draft cannot be stored. by @jdunkerley (in session, 2026-10-22).

### K. Undo — **Decided**

- **K1: One "Undo import" action on the toast.** It restores the draft as it was before, from a snapshot held in memory, as the series grid does (`series/series-grid-page.tsx:292-304`).
- **K2: No undo.** The person reverts rows one by one, or uses Discard.

**Recommendation:** K1.

**Decided:** K1: "Undo import" on the toast, restoring both the component draft and the series draft. by @jdunkerley (in session, 2026-10-22).

### L. A template — **Decided**

- **L1: "Download template" in the dialog.** It writes a CSV of `name` followed by the type's input fields, by attribute name, in grid order.
- **L2: Out of scope.** The export serves as a template.

**Recommendation:** L1.

**Decided:** L1: "Download template" in the dialog. by @jdunkerley (in session, 2026-10-22).

### M. Make the CSV export lossless — **Decided**

This changes #1045's merged export.

- **M1:**
  - write attribute names in the header;
  - write an unset field as empty;
  - leave out rows the draft deletes;
  - share one formula guard with `csv.ts`.

  An export of the type then reads back as all unchanged, and the planner needs no display-name and default rules. A series or a curve is still written as its label, which the import skips, so a CSV carries neither to a new or renamed component; a JSON export does (#1067).
- **M2: Keep the export.** The import absorbs its quirks through E2 and F's default rule.

**Recommendation:** M1, as its own rung before the dialog. E2's display-name match still reads files exported before the change.

**Decided:** M1: make the CSV export lossless, as its own rung. by @jdunkerley (in session, 2026-10-22).

### N. Smaller choices — **Decided**

- **N1:** an import is allowed while the draft is behind the latest version, as any edit is.
- **N2:** one file per import; a drop of several files is refused with "Drop one file at a time".

**Recommendation:** both.

**Decided:** N1 and N2. by @jdunkerley (in session, 2026-10-22).

## Changes by package

- `frontend/src/features/components/import/` (new):
  - `read-components.ts`: CSV through `parseCsv` with the byte-order mark stripped; JSON as an array or JSON lines.
  - `map-columns.ts`: headers to fields.
  - `plan-import.ts`: a pure planner giving each row's state, messages and warnings.
  - `apply-import.ts`: the plan merged into the draft as it stands, keeping its other unsaved edits, in one pass and one `updateDraft` (#1068).
  - `import-dialog.tsx`, and `template.ts`.
- `features/components/component-type-grid-page.tsx`: the Import action, then the window-drop handler.
- `features/series/csv.ts`: export `unguardFormula`.
- `features/components/grid/values.ts`: reading aware of the delimiter.
- `features/components/draft/store.ts`: report a write that storage refused.
- If M1: `lib/data-grid/data-grid.tsx` (the header callback, the shared guard) and `grid/columns.tsx` (an unset field exported as empty).
- `frontend/CLAUDE.md`: Shared pieces rows for the reader and the planner.
- Backend and contract: none on the recommended path.

## Test plan

Frontend, through `renderWithRouter` and MSW, with grids of ten rows or fewer. The planner gets direct tests, as complex logic worth pinning.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A CSV of three new generators reviews as three new rows, and Apply adds three creates to the draft | Import on `renderComponentGrid("generators")`, then the review, then `storedDraft()` |
| A row naming a saved component patches only the file's non-empty columns | `storedDraft()` update patch |
| "Skip existing" leaves saved components untouched | same, with the option |
| Duplicate names in the file refuse every row that shares the name, naming the row numbers | the review's text |
| Unknown and output columns are ignored, with a warning | the review's text |
| `abc` in `p_nom` is refused, with its row and column | the review's text |
| A required reference to a missing bus is refused, and an advisory one warned | buses served; the messages |
| A `bus2` header on links maps to the port family | the `portFamily` fixture; the draft body |
| A `;` file reads `1,5` as 1.5 | upload |
| A JSON array, JSON lines and a #1045 JSON export all read, with `unmapped` dropped and warned about | upload, then `storedDraft()` |
| An export of the type reads back as all unchanged | `captureDownloads()`, then import |
| A cell for a component that holds a series is skipped, with a warning | `serveTypeSeries` |
| A JSON series array goes into the series draft, and one Save writes the components then the series | `capturePatches()` after the batch |
| "Rename" imports an existing name as the next free name | `storedDraft()` create |
| "Undo import" restores the earlier draft | the toast action, then `storedDraft()` |
| The template has `name` and the input fields | `captureDownloads()` |
| A file over the cap is refused | a faked `size` |
| A `.csv` dropped on the type page opens the review, and a `.nc` there is refused as not a `.csv` or `.json` file | a window drop |
| The planner over 5,000 rows finishes within budget | a direct planner test |
