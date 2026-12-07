# One draft for components and series

Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-10-one-draft-for-components-and-series-design.md`; after
that the spec is, and this body links to it.

## Goal and scope

A person edits components and their series in one draft, sees one bar, and saves once. A
series can be edited on a component that exists only in the draft. A save of components and
series becomes one version, or, if the owner keeps two writes, a pair that the person sees as
one save and that recovers when the second write fails. A draft behind the latest version is moved once, for
both parts.

In scope:

- one draft lifecycle: one base version, one Draft behind state, one bar, one Save, one Discard, one
  Move changes, one Undo;
- series edits on components the draft creates, and series edits that follow a rename or a
  delete in the draft;
- the save: one version, with the backend change that needs (decisions 4 and 5);
- what the series sheet's Load, Copy and Remove, and the attribute page's Import a sheet, do
  while a draft is pending (decision 7);
- the size of the draft, and how it is stored (decisions 2 and 3).

Left out:

- **The component import.** Since #1559 (2026-11-06) it reads CSV only and writes no series:
  a cell that opens with `[` is refused (`frontend/src/features/components/import/plan-import.ts:130-131`)
  and a cell on a component that holds a series is skipped with a warning (`plan-import.ts:312-314`).
  The version-mismatch path that #1080 added, and `applySeries`, were removed with JSON import.
  Nothing in the import changes here.
- Constraints, custom statistics and time-axis edits, unless decision 10 brings them in.
- The disabled-button tooltip in general (`frontend/src/ui/components/button.tsx:6` sets
  `disabled:pointer-events-none`, so a `title` on a disabled button never shows). This epic
  removes the case on "Add series" by enabling it; other disabled buttons with a `title` are a
  separate issue.

## Why this is not trivial

- **Two stores with two bases.** The component draft is one JSON value per network in
  localStorage, read synchronously (`frontend/src/features/components/draft/store.ts:9-10`,
  `:73-94`) and kept in step across tabs by the `storage` event (`store.ts:143-166`). The
  series draft is in IndexedDB, read asynchronously, with no cross-tab notice
  (`frontend/src/features/series/series-draft-store.ts:5-8`, `:61-86`). Each has its own
  `baseVersion` (`draft/draft.ts:34-37`, `series/series-draft.ts:14-17`).
- **Two bars, two Saves, two Draft behind states.** The components layout shows `DraftBar`
  (`frontend/src/features/components/components-layout.tsx:81-87`), and the type grid shows
  `SeriesDraftBar` under it (`component-type-grid-page.tsx:493-499`); the series page shows its
  own (`series/attribute-series-page.tsx:853-855`). A component draft behind the latest version offers a per-field
  Move changes (`draft-bar.tsx:137-143`, `draft/rebase.ts:140-172`); a series draft behind the latest version offers
  "Keep my changes", which only moves its base (`series/series-draft-bar.tsx:107-118`).
- **The one Save is two versions.** `SaveVersionDialog` posts `components:batch`, then
  `saveSeriesDraftAfter` sends `PATCH …/series` with `If-Match` of the new version
  (`components/save/save-dialog.tsx:150-215`, `series/series-draft-save.ts:178-221`). It runs
  only when both drafts share a base (`series-draft-save.ts:187-189`, `save-dialog.tsx:107-111`).
  Save and run solves the second version (`save-dialog.tsx:216-219`).
- **The backend refuses both in one request.** A batch body that holds a series is refused
  (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2112`, `:2931-2945`), and the batch is
  parsed by pydantic (`routes.py:1956`), so a series in it would make a Python float per value,
  which `backend/CLAUDE.md` ("The warehouse write", "Handover & object store") forbids. The
  series PATCH is streamed into DuckDB as bytes instead (`routes.py:1163-1193`,
  `backend/src/tz_ps_composer/series_patch.py:179-221`).
- **The warehouse keeps the two as separate writes.** `update` takes `ComponentsChange` and
  `write_series` takes `SeriesChange` (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:115-122`,
  `:175-194`, `:601-632`); `backend/CLAUDE.md` states that a series change goes through
  `write_series`, not `update`. `write_series` refuses a series for a component the current
  document lacks (`warehouse.py:620-624`), so the series of a created component cannot be
  written before, or apart from, the component. Each of the three network warehouses
  implements both (git `git_json_network_warehouse.py:962`, `:990`; non-versioned
  `json_network_warehouse.py:514`, `:539`; PostgreSQL `postgresql/network_warehouse.py:300`,
  `:331`), with sync, async and threaded wrappers.
- **The batch save reads no series.** `NetworkWithoutSeriesValues` holds stand-ins and raises
  on a series it did not read, and on any change to the time axis, constraints or derived
  values (`backend/src/tz_ps_composer/network_without_series_values.py:70-87`, `:210-259`). A
  combined write cannot go through `Network.save`; it attaches the series at the warehouse.
- **Series edits are keyed by the saved name.** The grid opens a series by `row.key`
  (`component-type-grid-page.tsx:325-328`), the saved name. The follow-on save looks that name
  up in the rows read after the batch (`series-draft-save.ts:84-88`), so a series edit on a
  component the same save renames, or deletes, is held back with "… is no longer in …".
- **A created component has no series UI.** "Add series" is disabled on a created row
  (`components/grid/columns.tsx:336-345`), by owner decision 15 of
  `docs/specs/2026-10-28-series-editing-redesign-design.md` (line 456), and the series page
  lists saved components only (`attribute-series-page.tsx:144`, `:478`).
- **The draft's memory cost.** Every series edit clones the whole series draft
  (`series-draft.ts:45`), and Undo keeps 20 whole drafts (`components/undo-history.tsx:11`).
  The two Undo histories were chosen per draft, by focus (decision 11 of the 2026-10-28 spec,
  line 396); one history over one record clears itself on the other part's edits, because a
  change it did not make drops it (`undo-history.tsx:21-24`, `:42-48`).
- **Loads write at once, by decision.** The sheet's Load from CSV, Copy and Remove, and Import
  a sheet, each write a version (decision 10A of the 2026-10-28 spec, line 368;
  `series/series-sheet.tsx:378-431`, `:446-511`; `series/import-sheet-dialog.tsx:149-195`, up
  to `IMPORT_CAP` of 20 million values, `series/import-sheet.ts:3`). On a created component
  there is nothing yet to write to.
- **Other edits that write at once put the draft behind the latest version.** Constraints
  (`networks/network-constraints.tsx:58-60`, `networks/edit-constraint-dialog.tsx:114-116`),
  custom statistics (`statistics/custom-statistics.tsx:70-72`) and the time axis
  (`networks/edit-time-axis-dialog.tsx:347`, `:462`) each move the network on, and either bar
  then reads Draft behind (`draft-bar.tsx:48-50`, `series-draft-bar.tsx:61-62`). A time-axis edit
  renumbers the timesteps (`warehouse.py:136-144`), so a series draft's cell indexes then name
  other timesteps.

## Decisions

### 1. Which frontend builds this — **Decided**

- **Option A: `frontend/`.** Users get it now: the desktop app, the image and the wheel build
  from `frontend/` (`frontend-next/CLAUDE.md`, opening paragraph). It rewrites the component
  draft store, both bars, the Save dialog and the series sheet in a tree that is to be
  replaced. `frontend-next/` then ports the store and the save, since `frontend/` decides
  how code is built there ("Design and code"), and its draft epic (E3a, not yet filed; #1571
  lists its controls) takes this epic's draft shape.
- **Option B: `frontend-next/` only, as part of E3a.** No work in a tree that is going away,
  and the prototype already draws one draft with one badge, Undo, Discard, Save version, Save
  and solve, and Move changes (#1571, "Not built here"). But `frontend-next/` has no component
  grid or series editing yet (`frontend-next/src/routes/_shell/projects/$project/networks/$name/components/$type.tsx`
  is a `Placeholder`), so this waits for E3a and the grid epics, and the desktop app keeps two
  drafts until the switch.
- **Option C: the backend now, the frontend in `frontend-next/` later.** The one-version write
  (decisions 4 and 5) lands and is used by `frontend/`'s existing pair in place of two
  requests, with no draft rework there; the one draft is built once, in E3a.

**Recommendation:** A. The pain is in the shipped app today, and the draft model (store, keys,
save, move changes) is the part `frontend-next/` ports rather than redesigns.

**Decided:** A, `frontend/`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 2. One draft, or two drafts with one lifecycle — **Decided**

- **Option A: one record per network in IndexedDB,** holding `baseVersion`, the component
  entries and the series changes. One write covers a rename or a delete and its series, so the
  two parts cannot disagree, and there is one base. The component draft becomes an
  asynchronous read: `useDraft` is used in 15 files and `readDraft` at 8 sites
  (`use-draft.ts`, `components-layout.tsx:68`, `grid/draft-edits.ts:79`,
  `delete/use-delete-components.ts:101`, `import/import-dialog.tsx:274`,
  `rebase/rebase-dialog.tsx:189`, `networks/move-drafts.ts:21`), and each page gains the
  loading state the series pages have (`series-sheet.tsx:338`, `attribute-series-page.tsx:866`).
  Cross-tab sync moves from the `storage` event (`store.ts:143-166`) to a `BroadcastChannel`.
  Only one tab now writes the draft, and the others read it: see
  `2026-11-28-single-writer-draft-design.md`.
  A one-time migration reads both old stores into the record.
- **Option B: two stores, one lifecycle.** Components stay in localStorage and series in
  IndexedDB, but the series part takes its base from the component draft, and one bar, Save,
  Discard and Move changes drive both. Less churn: no read becomes asynchronous. A rename or delete
  writes both stores, not atomically, so a failed second write leaves series keyed to a name
  the component part no longer holds; the save must then find and flag them. A draft with only
  series edits still needs a base of its own somewhere, so "one base" is a rule kept in code,
  not a shape.

**Recommendation:** A. One record makes one base and one rename true by construction, and the
desktop app's IndexedDB has room (decision 3).

**Decided:** A, one IndexedDB record per network, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 3. How large a draft may get, and how series are held in it — **Decided**

The estimates below are mine and are to be measured in sub-issue 3. An hourly year is 8,760
timesteps. A draft cell is its index and its text (`series-draft.ts:5-12`), about 15–20 bytes
as JSON, so one fully edited series is about 150–175 KB. Chromium, which Electron uses, gives
localStorage about 5 MB per origin, about 30 such series; IndexedDB may use a share of the
free disk. Twenty million values, `IMPORT_CAP`, as text cells would be about 400 MB on disk
and several times that in memory, before the clone per edit (`series-draft.ts:45`) and the 20
Undo snapshots (`undo-history.tsx:11`).

- **Option A: text cells only, as today,** with cell edits the only series entries (loads stay
  out, decision 7A). A draft stays small. The clone per edit becomes a copy of the changed
  series only, so Undo snapshots share the rest.
- **Option B: text cells over an optional numeric series.** A whole series (a load, a copy,
  "Start from the static value", a created component's first series) is one `Float64Array`
  per series, 8 bytes a value, shared between Undo snapshots and never cloned; typed cells sit
  over it as text, so a cell that is not a number still shows and can be fixed. This is what
  decision 7B or 7C needs. A cap, such as a warning above a set count of values, keeps a draft
  inside memory.
- **Option C: numbers only.** Smallest, but a cell typed as "abc" can no longer be kept and
  shown (`series-draft.ts:6-7`, `badCells` at `:110-118`), so a bad cell is refused at once
  rather than flagged.

**Recommendation:** B, with a cap on the numeric part: it lets a created component hold a
series without the cost of 8,760 text cells, and keeps the bad-cell flow.

**Decided:** B, text cells over an optional numeric series, with a cap on the numeric part, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

**Measured in sub-issue 3** (2026-11-11), in Electron 45 (Chromium 156), with one hourly
year of 8,760 values, each a random value with six decimals:

| Held as | In the tab's memory | In IndexedDB | As JSON |
| --- | --- | --- | --- |
| Text cells | 215 KB (about 25 bytes a cell) | 90 KB (about 10 bytes a cell) | 156 K characters |
| One `Float64Array` | 70 KB (8 bytes a value) | 71 KB | not stored as JSON |

- Undo: 20 snapshots of a draft of ten such series, one series edited each time, held
  58 MB when each edit cloned the whole draft and 1.6 MB when it copies only the edited
  series (measured in Node 26, the same V8). The store now copies only the edited series.
- `IMPORT_CAP`, 20 million values, would be about 490 MB of the tab's memory as text cells,
  and 160 MB as numbers.
- localStorage in that Electron took about 51 million characters before it refused a
  write, not the 5 MB estimated above; the draft no longer uses it.
- The cap, `DRAFT_VALUE_CAP` in `frontend/src/features/components/draft/store.ts`, is 2
  million values across the draft, text cells and numbers together: about 50 MB of memory
  as text and 16 MB as numbers. A draft that passes it warns once and is still kept.

### 4. One version per save, or an ordered pair — **Decided**

- **Option A: one version.** One request writes the component operations and the series
  together, under one `If-Match`. History shows one version per save, Save and run solves it,
  and no version holds new components without their series. Needs the backend change in
  decision 5.
- **Option B: the ordered pair, as today, shown as one save.** No backend change. The batch
  goes first, then the PATCH at the new version (`series-draft-save.ts:178-221`). The recovery
  exists: a refused series write keeps the series edits on the new base
  (`series-draft-save.ts:190-200`, `:227-228`), and the one bar then shows only those, with the
  reason. Each save with series still makes two versions, the first of them a network whose new
  components lack their series, and a 412 on the second write leaves the series edits behind
  the latest version the person just made.
- **Option C: series first, then components.** Not possible for a created component, which
  `write_series` refuses (`warehouse.py:620-624`).

**Recommendation:** A. A version that holds half a save is a real network someone can open,
restore or solve.

**Decided:** A, one version per save, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 5. The shape of the one-version write (only with 4A) — **Decided**

The series must reach the warehouse as streamed bytes, and the batch as a parsed model, so one
JSON body cannot carry both. Two parts:

- **The route.**
  - **Option A: `POST …/components:batch` also takes `multipart/form-data`,** a `batch` part (the
    `ComponentBatch` JSON) then an optional `series` part (a `SeriesPatch`), streamed as
    `update_network_series` streams its body. JSON alone keeps working. `tz_ps_http/multipart.py`
    reads one file part today (`multipart.py:1-6`, `:83`) and gains a second. The series names
    are the names after the batch.
  - **Option B: a new route, `POST …/changes`,** multipart in the same way. The batch route stays
    JSON-only, and the contract gains one operation.
- **The warehouse form.**
  - **Option A: `write_series` takes an optional `ComponentsChange`.** The adapter builds the
    document from the components change, then checks the series against it, where the git
    adapter now checks against the parent (`git_json_network_warehouse.py:1007-1052`,
    `:1197-1199`). The rule "a series change goes through `write_series`" still holds.
  - **Option B: `ComponentsChange` carries `series_to_write` and `removed_series`,** written by
    `update`. Keeps "one union of content forms", but breaks the rule that `update` carries no
    series change, which `backend/CLAUDE.md` states.
  - **Option C: a new content form, `ComponentsAndSeriesChange`,** in the `update` union.
    Explicit, and a third path in each adapter.

**Recommendation:** route A (one save, one route; the SDK keeps one operation) and warehouse
A (the series check and the carried parquet already live in `write_series` in each adapter).

**Decided:** route A (multipart `components:batch`) and warehouse A (`write_series` takes an optional `ComponentsChange`), by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 6. How a series edit is keyed, and what a rename or delete does to it — **Decided**

- **Option A: by the component's draft key.** A saved component's series is keyed by its saved
  name, as a draft entry is (`draft/draft.ts:5-10`); a created one's by its own name, which a
  rename in the draft changes (`draft.ts:258-259`), and its series move with it. The save maps
  each key to the name after the batch (`currentName`, `draft.ts:73-77`). A delete keeps the
  component's series edits beside its delete entry, out of the save, so Restore
  (`draft.ts:400-403`) brings them back; reverting a create drops them.
- **Option B: by the current name, as today.** Every rename moves the keys, for saved and
  created components alike, and the save sends them as they are. A rename reverted, or moved
  under a new name by a rebase (`rebase.ts:240-266`), moves them again.
- **Option C: a stable id per created component** (`crypto.randomUUID`). Renames never move
  anything, but the draft shape and the batch's `sources` (`draft.ts:360-380`) change, with a
  migration of stored drafts.

**Recommendation:** A. It reuses the draft's own key, so one lookup finds a component's entry
and its series, and a delete is undone with its series intact.

**Decided:** A, by the component's draft key, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 7. The series sheet's Load, Copy and Remove, and Import a sheet, while a draft is pending — **Decided**

Owner decision 10A (2026-10-28) made loads, copies and removals write at once. A created
component has no version to write to.

- **Option A: they write at once, as now,** and are disabled on a created component, with the
  reason on the control. The sheet keeps its "save or discard first" prompt
  (`series-sheet.tsx:446-511`), now naming the whole draft, since saving it saves components
  too. A created component gets its series by typing, paste or "Start from the static value"
  only.
- **Option B: all of them go into the draft** as whole numeric series (decision 3B). One save
  for everything, and a load can be undone before it is saved. Import a sheet's 20 million
  values (`import-sheet.ts:3`) then sit in browser memory and on disk until the save, and
  reopen decision 10.
- **Option C: into the draft only on a created component, otherwise at once.** Load and Copy
  work on a new component; everything else keeps decision 10A. Two behaviours for one button,
  told apart by whether the component is saved.

The wide "Download CSV of the matched" asks to save the series draft first
(`series/wide-series-actions.tsx:93-112`); with one draft that prompt saves the components as
well, in every option.

**Recommendation:** C. It answers finding 6 for the common case, a new plant with a profile from
a file, without moving large imports into the browser.

**Decided:** C, into the draft on a created component, otherwise at once, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 8. How a draft behind the latest version is moved — **Decided**

- **Option A: one Move dialog for both parts.** The component rebase stays as it is
  (`draft/rebase.ts:140-267`). A series edit is carried, and flagged when its component is gone
  or renamed at the target, when the target holds a different series for it than the base did
  (a mine-or-theirs choice per series), or when the time axis changed (the edit is then
  dropped, listed). Reading the base and target series for the edited series only keeps the
  cost to what was edited.
- **Option B: the component rebase, and the series carried as "Keep my changes" does now**
  (`series-draft-bar.tsx:107-118`): each edited cell replaces what the target holds, flagged
  only when the component is gone. Cheaper, but a teammate's new profile under an edited cell is
  overwritten unseen, and a renumbered axis shifts every cell.
- **Option C: a draft behind the latest version keeps its components and drops its series,** listing what was
  dropped.

**Recommendation:** A. The axis check alone is needed whichever option is chosen; the per-series
conflict is what makes Move changes safe to click.

**Decided:** A, one Move dialog for both parts, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 9. Undo over one draft — **Decided**

Owner decision 11 (2026-10-28) chose one history per draft, by focus. With one record, a
history that sees an edit it did not make clears itself (`undo-history.tsx:21-24`).

- **Option A: one history, in the order of the edits.** Ctrl/Cmd+Z and the bar's Undo step back
  through component and series edits alike. Simple and matches one bar; inside the series sheet,
  Undo can take back a component edit made before the sheet opened.
- **Option B: two histories over the two parts,** each snapshotting only its part, and the focus
  chooses, as now. Keeps decision 11, at the cost of a history keyed to a part of the record.

**Recommendation:** A, since the epic's point is one draft; reopen decision 11 on the spec.

**Decided:** A, one history in the order of the edits; reopens decision 11 of the 2026-10-28 spec, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

### 10. Constraints, custom statistics and the time axis (walkthrough finding 17) — **Decided**

- **Option A: out of scope.** They keep writing at once, and the draft falls behind the latest version after each.
- **Option B: out of the draft, but the draft follows them.** After a write that cannot clash
  with component or series entries (constraints, custom statistics), the draft's base moves
  onto the new version when that version's parent is the base, as a network rename already does
  (`networks/move-drafts.ts:28-40`). A time-axis edit still puts the draft behind the latest version (decision 8).
- **Option C: in the draft and in the one version.** The backend's components save refuses a
  change to constraints or derived values (`network_without_series_values.py:70-87`,
  `:210-222`), a custom statistic is a change that keeps the parent's results while any
  component change drops them (`warehouse.py:154-159`), and the constraint check reads the saved
  model (`backend/CLAUDE.md`, "The constraint check reads no series"), so a constraint on a
  created component cannot be checked before the save. A second epic's worth of work.

**Recommendation:** B. It removes the false Draft behind that finding 17 produces, without mixing
edits the backend keeps apart.

**Decided:** B, out of the draft, and the draft follows their saves, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1095#issuecomment-6780806951).

## Changes by package

- `backend/libs/tz_ps_datawarehouse`: with 5A, `write_series` takes an optional
  `ComponentsChange` on the port, its sync, async and threaded forms, and the git, non-versioned
  and PostgreSQL adapters; the contract suite and `tests/test_async_forms.py` cover it; the
  memory test (`tests/test_warehouse_memory.py`) holds a combined write to the per-value bound.
- `backend/src/tz_ps_composer`: `Project.write_series` takes the components change that
  `_ComponentEdits` built, with the stand-ins' kept series, and reports both.
- `backend/libs/tz_ps_http`: `components:batch` takes multipart (5A), with a second streamed
  part in `multipart.py`; refusals locate a series as the PATCH does, and an operation as the
  batch does.
- `contracts/openapi/core-api.yaml`: the batch's multipart body and its problems;
  `frontend-sdk/` regenerated.
- `frontend/src/features/components/draft/`: one store (decision 2), the series part and its keys
  (decisions 3, 6), the migration of both old stores, `BroadcastChannel` sync.
- `frontend/src/features/components/`: one bar, one Save calling the combined write, one Discard,
  one Undo (decision 9), the Move dialog's series items (decision 8); "Add series" enabled on
  created rows (`grid/columns.tsx:336-345`).
- `frontend/src/features/series/`: the series sheet and the series page read and write the one
  draft and list created components; `SeriesDraftBar`, `saveSeriesDraftAfter` and the standalone
  `SaveSeriesDraftDialog` go; Load and Copy per decision 7.
- `frontend/src/features/networks/`: `move-drafts.ts` moves one record; decision 10B's follow-on.
- `frontend/CLAUDE.md`: the shared-pieces rows for the drafts and saves change.
- `docs/specs/2026-10-28-series-editing-redesign-design.md`: a dated revision note on decisions
  10, 11 and 15 as this epic settles them.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| One request writes created, renamed and deleted components and their series as one version, under one `If-Match` | BDD at HTTP, a new `component_batches_with_series.feature`, on every warehouse kind |
| A series for a component the same request creates is written; one for a component it deletes is refused, and nothing is written | the same feature |
| A stale `If-Match` refuses the whole write; a write that changes nothing makes no version | the same feature |
| No series value becomes a Python float on the combined write | `libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py`, a combined write beside the series write |
| The draft survives a reload with components and series, and an old pair of drafts migrates into it | screen test through `renderWithRouter`, reload by unmount and the store's forget |
| One bar shows the counts of both parts; one Save makes one version; Save and run solves it | screen tests on the type grid page and the Save dialog |
| "Add series" works on a created row; the series is saved with the component | screen test on the type grid page and the series sheet |
| A rename in the draft carries the series edit to the new name; a delete hides it and Restore brings it back | screen tests on the type grid page |
| Load from CSV on a created component goes into the draft; on a saved one it writes at once (with 7C) | screen tests on the series sheet |
| Moving flags a series changed at the target, a component gone, and a changed time axis | screen tests on the Move dialog |
| One Undo steps back through component and series edits (with 9A) | screen test on the type grid page |
| A constraint save moves a pending draft onto its version, not to Draft behind (with 10B) | screen test on the network page |
| A person adds a generator, gives it a profile, renames it, saves once and sees one version with the profile | e2e journey, `frontend/e2e/component-draft.spec.ts`, against the real backend and the git warehouse |

## Sub-issues

1. #1809 Write components and their series as one version in the warehouse
2. #1810 Take components and series in one request
3. #1811 One draft store for components and series
4. #1812 One bar, one Save, one Discard and one Undo
5. #1813 Series on components the draft creates
6. #1814 Move a draft behind the latest version, series included
7. #1815 Keep the draft current across constraint and statistic saves
