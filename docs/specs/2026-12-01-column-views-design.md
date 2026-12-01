# Column views on the Components grid

The design of epic #2901. Its decisions are recorded on the epic, with their options.

## Goal and scope

On the Components tab, a person picks a **column view** for the grid of one component type
instead of ticking columns one by one. The built-in views are:

- **Essential**: the fields most people need for that type.
- **Unit Commitment**: Essential plus the type's unit-commitment fields.
- **Modified**: the fields that hold a value on any row (and the identity columns).
- **Results**: the type's output fields, once the version has a succeeded solve. It
  replaces the Results switch.
- **Statistics**: the type's statistic (measure) columns, once the version has a succeeded solve.

Optionally, a person can save the current column set as a named view of their own,
stored in their browser's localStorage, keyed by framework and component type.

Both frameworks (PyPSA and Calliope) are covered. Out of scope: views shared between
people or stored on the server, views in the URL, and changes to which columns
"Default columns" shows.

## Decisions

1. View definitions: derived in the frontend from metadata; Essential = `required || default_rank !== null`, Unit Commitment = Essential ∪ `group === "unit_commitment"`.
2. Essential for Calliope: add `default_rank` to the Calliope registry, with the fields proposed in the PR.
3. A type with no unit-commitment fields: Unit Commitment is hidden in the menu.
4. Modified: a field set on any row, or held as a series.
5. Results and Statistics before a succeeded solve: shown disabled, with "Solve the network to see results."
6. The Results view replaces the Results switch; after a solve, output columns are ordinary columns in the Columns popover, and ticking one beside inputs reads Custom. Default columns stays inputs only.
7. Results and Statistics keep the identity columns only; Statistics includes custom statistics.
8. A view writes the column set; any other set reads Custom.
9. Default columns is kept.
10. User-saved views are the last rung of this epic.
11. The picker is a View select in the toolbar beside Columns.
12. The active view is derived from the stored column set, not stored.

## Why this is not trivial

- **The old app had presets; the current one does not.** At `v0.0.1-nightly.20261126` the
  old `frontend/` had four footer buttons in the Columns popover: Essentials
  (`required || default_rank !== null`), All, Outputs only, Default columns
  (`frontend/src/features/components/grid/column-chooser.tsx:290-343` at that tag). They
  did not survive the move to the new frontend: `column-chooser.tsx` on `main` has groups,
  search, "Reset column widths" and "Default columns" only
  (`frontend/src/features/components/column-chooser.tsx:34-261`).
- **Ben's design differs from this brief.** His prototype has Essentials · Advanced · All
  (`pypsa-studio/src/pypsa/column-views.ts:6-14`), as hard-coded lists for 8 PyPSA types
  (:16-25) with a fallback to every input (:40). It treats `start_up_cost` and
  `min_up_time` as "rarely needed" (:32), the opposite of a Unit Commitment view. Its
  placement (a View dropdown in the Columns popover footer, `ColumnsPicker.tsx:95-103`),
  its menu (presets with a column count and a check, `ViewPicker.tsx:179-186`) and its
  "Custom" label for a set that matches no view (`ViewPicker.tsx:36-40`) carry over.
  Saved views exist in its code but are not shown (`lib/saved-views.ts:9, 40-42`); they
  are keyed by type only, not framework, and have no version.
- **The metadata is uneven across frameworks.** `FieldDescription` carries `required`,
  `default`, `is_output`, `series_support`, `default_rank`, `group` and `paired_input`
  (`backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:976-991`), and
  `ParameterGroup.UNIT_COMMITMENT` exists
  (`backend/libs/tz_ps_models/src/tz_ps_models/parameter.py:93-109`).
  - PyPSA tags UC fields on Generator, Link and Process only
    (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/models/__init__.py:1110-1323, 3075-3259`);
    `ramp_limit_up` is in the Operation group (:1040-1046).
  - Calliope's UC group is hand-kept (`tz_ps_calliope/registry/attribute_groups.py:109-115`),
    but **Calliope sets no `default_rank` anywhere**, so a rank-based Essential would be
    just `base_tech` (`component_types.py:235`).
- **Column choice is already persisted.** `useColumnChoice` stores a set under
  `conductor.columns.${framework}/${type}`, the old app's key, with an `#outputs` marker
  and a migration of the old `#solved` key
  (`frontend/src/features/components/use-column-choice.ts:3-58, 107-158`). A view has to
  write through it, and a stored choice from before must still load.
- **"Default columns" already overlaps the views.** `defaultColumns` is the union of ranked,
  required, set on any row, series-held, and the UC group when any row is `committable`
  (`frontend/src/features/components/utils.ts:688-708`), plus `defaultOutputs`
  (`utils.ts:1551-1570`) and the storage statistics (`components-page.tsx:676-691`).
- **"Modified" is cheap but not exact.** PyPSA import stores only non-default values
  (`tz_ps_pypsa/statics.py:343-348`), so `isSet` (`utils.ts:524`) roughly means "differs
  from the default", but a typed value equal to the default is stored too
  (`utils.ts:1057-1065`). A series is known from the series index without loading values
  (`utils.ts:98-105`).
- **Results and Statistics depend on a solve.** Output columns appear only when the version
  holds a succeeded solve (`use-results-shown.ts:3-11`, `components-page.tsx:573`).
  Statistics already exist per row from `queryRunMeasures`
  (`use-statistic-values.ts:49-70`), behind the `run_measures` capability
  (`use-statistic-fields.ts:75-80`), and may still be computing (`use-statistic-values.ts:34-46`).
  No new endpoint is needed.
- **Always-shown columns.** Name is pinned left (`component-grid.tsx:1116`) and required
  fields are always shown (`components-page.tsx:697-705`), whatever the view.

## Changes by package

- `backend/libs/tz_ps_calliope`: `default_rank` on key fields per base_tech (if decision 2 is A).
- `frontend/src/features/components`: a pure `viewColumns(view, …)` over the type
  description, rows, series index, outputs and statistics; a View picker; wiring into
  `useColumnChoice` and the Columns popover; the saved-views store (if decision 10 is A).
- `frontend/e2e/components-grid.spec.ts`: a journey through the views.
- `docs/specs/2026-12-01-column-views-design.md`: the design.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Essential shows required and ranked fields, plus Name | vitest on the Components page with a Generator description |
| Unit Commitment adds the UC group; absent on a type without one | vitest: PyPSA Generator vs Bus |
| Modified shows fields set on any row or held as a series | vitest with rows and a series index |
| Results / Statistics are disabled before a solve, and show outputs / measures after | vitest with and without a succeeded solve |
| With no Results switch, Default columns shows inputs only after a solve | vitest with a succeeded solve |
| Toggling a column after a view reads Custom | vitest on the picker |
| A column set stored before this epic still loads | vitest on `useColumnChoice` |
| Calliope Essential is non-trivial | backend test on the Calliope description (if decision 2 is A) |
| A saved view survives a reload and is scoped to framework and type | vitest on the store; Playwright reload |
| A person picks each view on a real network | Playwright journey in `components-grid.spec.ts` |
