# Column views on the Components grid

The design of epic #2901. Its decisions are recorded on the epic, with their options.

## Goal and scope

On the Components tab, and in the Map's component table, a person picks a **column view**
for the table of one component type instead of ticking columns one by one. The built-in
views are:

- **Essential**: the fields most people need for that type.
- **Unit Commitment**: Essential plus the type's unit-commitment fields.
- **Modified**: the fields that hold a value on any row or as a series (and the required fields).
- **Results**: the type's output fields beside the identity columns, once the version has a
  succeeded solve. It replaces the Results switch.
- **Statistics**: the type's statistic (measure) columns and the network's custom
  statistics beside the identity columns, once the version has a succeeded solve.

A person can also save the current column set as a named view of their own, stored in
their browser's localStorage, keyed by framework and component type; saved views are the
epic's last rung (decision 10).

Both frameworks (PyPSA and Calliope) are covered on the Components grid. The Map's
component table exists only for a framework that declares buses, PyPSA today; a Calliope
network shows the Map's empty state. Out of scope: views shared between people or stored
on the server, views in the URL, and changes to which inputs "Default columns" shows.
Default columns shows the inputs before a solve, adds the default outputs after one, and
never shows statistics (decision 6).

## Decisions

1. View definitions: derived in the frontend from metadata; Essential = `required || default_rank !== null`, Unit Commitment = Essential ∪ `group === "unit_commitment"`.
2. Essential for Calliope: add `default_rank` to the Calliope registry, with the fields proposed in the PR.
3. A type with no unit-commitment fields: Unit Commitment is hidden in the menu.
4. Modified: a field set on any row, or held as a series.
5. Results and Statistics before a succeeded solve: shown disabled, with "Solve the network to see results."
6. The Results view replaces the Results switch; after a solve, output columns are ordinary columns in the Columns popover, and ticking one beside inputs reads Custom. After a solve Default columns adds the default outputs and no statistics (owner ruling, 2 December 2026); before one it is inputs only.
7. Results and Statistics keep the identity columns only; Statistics includes custom statistics.
8. A view writes the column set; any other set reads Custom.
9. Default columns is kept, as the view **Default**, first in the View dropdown (amended by the owner, 3 December 2026; it was its own menu entry and a button at the foot of Columns).
10. User-saved views are the last rung of this epic.
11. The picker is a View dropdown at the top of the Columns popover, and the toolbar holds one button, "Columns · <view>" (amended by the owner, 3 December 2026, after a toolbar View select beside Columns; the placement follows the earlier design prototype, moved from its footer to the top).
12. The active view is derived from the stored column set, not stored. With no stored choice, Default is named first; otherwise views that tie go to the first in menu order, so picking Modified can read Essential.

## How the views are derived

- **Identity columns** are Name, the required fields, and each input field that names a
  component of a type in the `nodes` section (a PyPSA Bus, a Calliope Node), port family
  members such as a Link's `bus2` among them, read from the framework's type list
  (`identityColumns`). Until that list is read, as on the Map table of an earlier
  version, every field that names a component counts.
- **Results** is the identity columns and every output column the grid lists, port
  family members among them. A type that declares no output has no Results entry.
- **Statistics** is the identity columns, every measure the framework offers the type,
  and the network's custom statistics. It can be picked while a run's measures are still
  computed; their cells wait. It waits, reading "Loading…", until the framework's
  measures and the network at the rows' version (which lists the custom statistics) are
  read, and says "Couldn't read the statistics." where either read failed: it is never
  picked from a list that may be another version's or incomplete. Where the server keeps
  no run measures, Statistics is disabled with the
  `run_measures` capability's `detail`, which wins over the solve reason, and it is
  listed on every type: the measures list is then never read, so what a type offers is
  unknown. Otherwise a type with no measure and no custom statistic has no Statistics
  entry.
- **Before a succeeded solve** the output and statistic columns are not listed, and
  Results and Statistics are disabled with "Solve the network to see results."
- **While Statistics reads "Loading…"** and the stored choice names a statistic, the
  trigger names no view, as while the type's fields load: the statistic is not listed
  yet, so the choice would read as another view.
- **Matching** compares the stored set with each pickable view over every column the grid
  lists (inputs, and after a solve outputs and statistics), so an output ticked beside
  the inputs reads Custom. Picking a view stores exactly its columns. Any choice a person
  makes drops the old app's `#solved` choice, so its outputs never join a view picked
  since; with no choice made, they join the choice once the version's outputs and the
  type's description are both in. The old key is removed only once the new choice is
  stored, so where storage refuses it the old key stays for the choice that is.
- **A stored choice a table cannot show is set aside.** A choice that names an output or
  statistic the table does not list, and holds no listed input outside the identity
  columns, as Results and Statistics store, shows the table its default columns instead,
  and nothing is written from that read. Any other name the table does not list, such as
  a port no row sets now, leaves the choice shown as stored. The rule applies on both
  tables while the version has no succeeded solve (`useColumnChoice`, given the table's
  listed and identity columns).
  - A view picked then is stored exactly, as decision 8 says, so the outputs do not
    come back on a solved version.
  - A column a person toggles then is stored with those outputs and statistics, so the
    Components grid's choice keeps them.
  - A column toggled so that no listed input outside the identity columns is left drops
    those outputs and statistics, so the person's untick stands rather than the defaults
    coming back.
- **Export.** The Global constraints' results sit beside mu, so "CSV (all columns)"
  waits for their read, and "CSV (shown columns)" waits only while mu is shown.
- **Default columns** is `defaultColumns`, and after a solve also `defaultOutputs`: the
  ranked outputs, or, where the type ranks none, each output, port-family members among
  them, whose paired input is in the default inputs. It never holds a statistic.

## The Map's component table

The Map draws a table only for a framework that declares buses (PyPSA today).

- **One choice, one set of views.** The Map's component table reads and writes the same
  stored choice as the Components grid, and offers the same View picker, saved views
  included, in its Columns popover. Both tables work out their series
  (`useTypeSeries`: the version's saved series, with the draft's added and without its
  removed) and their columns and views (`useColumnViews`) in the same hooks, in
  `frontend/src/features/components/`, so a view picked in one is the view the other
  names, with the same columns, for the same type, version and draft.
- **After a solve** it reads its rows with their outputs, as the grid does, and lists the
  output and statistic columns with their values; Results and Statistics are disabled
  under the same conditions and with the same reasons as on the grid. A failed outputs
  read shows the table's read error, where before it showed the inputs.
- **Reads.** The View picker waits for the framework's types on every version, as the
  views' identity columns and statistics need them. On an earlier version the rows show
  without them, as before, so while that read is pending or where it fails the View
  field in Columns is disabled and Columns offers "Default columns" in its footer, so a
  column choice can still be undone; where it fails the field stays focusable and says
  "Couldn't read the component types." in its tooltip. A read that
  fails again after it once answered keeps what it answered, a re-read not found among
  them: a version gone since is the page's to find. While the table is closed, nothing
  is read for its statistics.
- **Toolbar.** "Columns ·" is read only by a screen reader below 48rem, as on the grid.
  The Map table's toolbar also holds the type strip, the bus filter's chip and its
  actions, so below 36rem the Columns button drops the view's name and its chevron, and the chip keeps
  only its Clear button (the map draws the bus's name in its own chip). The type strip
  keeps 140px or more from 360px wide, and 100px at 320px.
- **Full view.** The Map's Full view is a modal, so the toasts (a saved view's, a delete's
  Undo) are drawn inside it, as in the grid's. Escape in the View menu or its dialogs
  closes only them.

## Saved views

- **Menu.** The View dropdown lists the type's saved views in a "Saved views" group after
  the built-in views, each with its column count. Each saved view has a rename and a
  delete action beside it, shown on hover or keyboard focus and always on a touch screen.
  While the columns read Custom, "Save current columns as a view…" under the dropdown
  opens a dialog that names the current set. Ties go to the first in menu order, so a
  saved view with Essential's columns is checked beside Essential and the trigger reads
  Essential.
- **Store.** One localStorage key, `conductor:column-views`, through zustand `persist`
  (`use-saved-views.ts`), which wraps the views in its envelope:
  `{"state": {"views": {"<framework>:<type>": [{"name": …, "columns": […]}]}}, "version": 1}`. An entry of another shape, a blank name, or a name
  used before it in any case is left out on read, and is gone from storage once the next
  write in that `<framework>:<type>` scope stores what was read. Views a newer version of the app stored
  are read as none and never written over: a save warns that it was not saved. Storage
  the browser blocks refuses each write the same way.
- **Save** stores the columns the grid shows, Name aside, or, while the stored choice is
  set aside (a Results choice before a solve), that choice alone, as it will show once
  a solve lists it. Of those it keeps each the grid lists; each result column this
  version does not list; each port family member no row holds now; and each statistic,
  unless the statistics read says the type or network has none of that name. It says
  "Saved view <name>" in a polite toast, as the trigger may still name a built-in view.
- **Names** are compared without case, and are at most 80 characters. A name the View
  menu gives a built-in view, or "Custom", is refused. A name already used asks before
  it replaces that view: the dialog says so and its button reads Replace. Rename onto
  another view's name asks the same. A name the menu cuts short shows in full on hover,
  on a view that cannot be picked too, which keeps its rename and delete actions, named
  "Rename <name>" and "Delete <name>". The open dropdown keeps each saved view as it
  first listed it, so a view another tab changes meanwhile is refused, not acted on in
  its new form.
- **Every write decides on what storage holds now,** not on what the tab last rendered,
  as another tab may have written since. Replace writes only where the view it would
  replace is still the one the person was asked about; otherwise it asks again. A rename
  acts only where its view is as it was when the dialog opened; one deleted, renamed (in
  case alone too) or replaced in another tab changes nothing and says so. A write is one
  write to storage, of its own `<framework>:<type>` scope over every other scope as
  storage holds it. A scope the browser refused to store is shown in this tab only, never
  written by a later save of another scope, and is let go once another tab changes that
  scope or clears or removes the views, or a later write of it is stored. An accepted
  write records nothing of the kind, so a view another tab deletes stays deleted here.
- **Delete** acts only on the view as the dropdown first listed it (same name and columns); one
  another tab replaced or renamed, in case alone too, is not deleted, and a warning says
  so. It has an Undo, offered only where the browser stored the delete. It puts the
  view back before the view that followed it, else after the one before it, else last,
  as either may be gone; it refuses, saying so, where a view has taken its name since.
  In Full view the toasts are drawn inside it, so Undo is inside the modal.
- **Storage events** from localStorage alone are read; session storage under the same
  key is another store.
- **Known limit.** localStorage has no compare-and-set: two tabs writing in the same
  instant can each read before the other writes, and the later write wins. Rereading
  immediately before each write, in one synchronous task, is as close as it gets; the
  desktop app has one window.
- **Dropped on read.** A saved column the type no longer has is left out of the view
  without changing what is stored. A port family's member is judged by its family's
  pattern, as a member is listed only while a row or series holds it. A measure is left
  out once the framework's measures are read and the type is not offered it, and a
  custom statistic once the network at the rows' version is read and has none of that
  name.
- **Gating.** A saved view none of whose saved columns is left cannot be picked, and says
  "This type no longer has any of its columns." A view saved with Name only can be
  picked. A saved view whose columns outside the identity columns are all statistics is
  gated as Statistics is, a member of an identity column's port family counting as an
  identity column though no row holds it (the `run_measures` detail, the solve reason,
  the read failure,
  "Loading…"). Any other that a version with no succeeded solve would set aside, as it
  names results and no listed input outside the identity columns, says "Solve the
  network to see results." Picking a saved view stores exactly its own columns, as
  decision 8 says, not the required fields beside them, which show as they always do.

## Why this is not trivial

- **The old app had presets; the current one does not.** At `v0.0.1-nightly.20261126` the
  old `frontend/` had four footer buttons in the Columns popover: Essentials
  (`required || default_rank !== null`), All, Outputs only, Default columns
  (`frontend/src/features/components/grid/column-chooser.tsx:290-343` at that tag). They
  did not survive the move to the new frontend: `column-chooser.tsx` on `main` has groups,
  search, "Reset column widths" and "Default columns" only
  (`ColumnChooser` in `frontend/src/features/components/column-chooser.tsx`).
- **The earlier design prototype differs from this brief.** It has Essentials · Advanced ·
  All, as hard-coded lists for 8 PyPSA types with a fallback to every input. It treats
  `start_up_cost` and `min_up_time` as "rarely needed", the opposite of a Unit Commitment
  view. Its menu (presets with a column count and a check) and its "Custom" label for a
  set that matches no view carry over, and so does its placement, a View dropdown inside
  the Columns popover, moved from its footer to the top (decision 11). Saved views exist in its code but are not shown; they are keyed by type
  only, not framework, and have no version.
- **The metadata is uneven across frameworks.** `FieldDescription` carries `required`,
  `default`, `is_output`, `series_support`, `default_rank`, `group` and `paired_input`
  (`FieldDescription` in `backend/libs/tz_ps_http/src/tz_ps_http/schemas.py`), and
  `ParameterGroup.UNIT_COMMITMENT` exists
  (`ParameterGroup` in `backend/libs/tz_ps_models/src/tz_ps_models/parameter.py`).
  - PyPSA tags UC fields on Generator, Link and Process only
    (`component_types` in `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/__init__.py`);
    `ramp_limit_up` is in the Operation group there.
  - Calliope's UC group is hand-kept (`_NAMES_BY_GROUP` in `tz_ps_calliope/registry/attribute_groups.py`).
    Its `default_rank` is hand-kept too (`DEFAULT_INPUTS` in
    `tz_ps_calliope/registry/default_fields.py`): one ranked list per component type,
    across every base_tech, because `base_tech` is a value on a Tech, not a type.
    Without it a rank-based Essential would be just `base_tech`.
  - Calliope holds many of its ranked values on labelled members of a family, such as
    `cost_flow_cap[costs=monetary]`, which the grid lists after the base
    (`memberField` in `frontend/src/features/components/utils.ts`).
- **Column choice is already persisted.** `useColumnChoice` stores a set under
  `conductor.columns.${framework}/${type}`, the old app's key, and migrates the old
  `#solved` key (`useColumnChoice` in
  `frontend/src/features/components/use-column-choice.ts`). A view has to write through
  it, and a stored choice from before must still load. Before this epic it also kept an
  `#outputs` mark, which decided whether default outputs joined a choice made with the
  Results switch off; the mark went with the switch, a set stored beside it loads as
  stored, and the mark is removed when the choice is read.
- **"Default columns" already overlaps the views.** `defaultColumns` is the union of ranked,
  required, set on any row, series-held, and the UC group when any row is `committable`
  (in `frontend/src/features/components/utils.ts`). Before this epic the grid's defaults
  also added the ranked outputs and the storage types' energy-capacity statistics; with
  decision 6 a solved grid's defaults keep the default outputs and drop the statistics,
  and an unsolved grid's are inputs only.
- **"Modified" is cheap but not exact.** PyPSA import stores only non-default values
  (`_import_statics` in `tz_ps_pypsa/statics.py`), so `isSet` roughly means "differs
  from the default", but a typed value equal to the default is stored too
  (`parseValue`). A series is known from the series index without loading values
  (`componentSeriesQueryOptions`).
- **Results and Statistics depend on a solve.** Output and statistic columns are listed
  only when the version holds a succeeded solve (`solved` in `components-page.tsx`).
  Statistics already exist per row from `queryRunMeasures`
  (`measureQueryOptions` in `use-statistic-values.ts`), behind the `run_measures` capability
  (`useStatisticFields`), and may still be computing (`computingIn` in `use-statistic-values.ts`).
  No new endpoint is needed.
- **Always-shown columns.** Name is pinned left (its column in `ComponentGrid`) and required
  fields are always shown (`pinned` in `components-page.tsx`), whatever the view.

## Changes by package

- `backend/libs/tz_ps_calliope`: `default_rank` on the key inputs of each component
  type, one list across base_tech.
- `frontend/src/features/components/utils.ts`: a labelled member of a family takes its
  base's `default_rank`, so Essential shows the values the base's family holds; a
  member named by a port number does not. This rung's scope was widened for it.
- `frontend/src/features/components`: a pure `viewColumns(view, …)` over the type
  description, rows, series index, outputs and statistics; a View picker; wiring into
  `useColumnChoice` and the Columns popover; the saved-views store; `useColumnViews`,
  the columns, outputs, statistics and views both tables share.
- `frontend/src/features/map`: the Map table reads its rows with their outputs and shows
  the View picker; the Map's Full view draws the toasts inside it.
- `frontend/src/features/components/use-type-series.ts`: a type's series with the draft's,
  shared by both tables.
- `frontend/e2e/column-views.spec.ts`: a journey through the views.
- `docs/specs/2026-12-01-column-views-design.md`: the design.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Essential shows required and ranked fields, plus Name | vitest on the Components page with a Generator description |
| Unit Commitment adds the UC group; absent on a type without one | vitest: PyPSA Generator vs Bus |
| Modified shows fields set on any row or held as a series | vitest with rows and a series index |
| Results / Statistics are disabled before a solve, and show outputs / measures after | vitest with and without a succeeded solve |
| With no Results switch, Default columns shows the default outputs and no statistics after a solve, and inputs only before one | vitest with and without a succeeded solve |
| Toggling a column after a view reads Custom | vitest on the picker |
| A column set stored before this epic still loads | vitest on `useColumnChoice` |
| Calliope Essential is non-trivial | backend test on the Calliope description |
| A labelled member of a ranked family shows in Essential; a port past the first does not | vitest on the Components page with a Calliope Tech and a PyPSA Link |
| A saved view survives a reload and is scoped to framework and type | vitest on the store; Playwright reload |
| A person picks each view on a real network | Playwright journey in `column-views.spec.ts` |
| Each view picked in the Map table shows the grid's columns for it, and is the grid's view; one picked on the grid is the Map table's | vitest across the Map page and the Components page (`map-table-views.test.tsx`) |
| Results and Statistics in the Map table are disabled before a solve with the grid's reason; Results shows each row's outputs after one | vitest on the Map page |
| A view saved in the Map table is picked there and offered on the grid; its toast is drawn inside the Map's Full view, and Undo of a delete works in Split and Full view | vitest on the Map page |
| A series only the draft adds gives Modified the same columns in both tables | vitest across the Map page and the Components page |
| On an earlier version the Map table's View menu waits for the framework's types, and a failed read of them is shown | vitest on the Map page |
