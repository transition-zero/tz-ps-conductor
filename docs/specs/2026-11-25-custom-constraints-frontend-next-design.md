# Custom constraints in frontend-next

## Goal and scope

`frontend-next/` is to have every feature of `frontend/`, and then `frontend/` is retired. This epic brings over **custom constraints**: the list, the expression editor, the live check, and the results of a solve. A modeller adds, edits and deletes a network's custom constraints in the Components tab, in the same draft as their component edits, saves them in one version, and reads each constraint's value, slack, dual and binding once the network is solved.

The design prototype predates custom constraints and draws none of this. The screens are drawn in its patterns and in #2521's field styling, in the mockups on the epic, #2537 (canvas: https://claude.ai/artifact/3Gend4TEwr31ZyX52GbXFX).

`frontend/` is the reference implementation for behaviour:

- `frontend/src/features/networks/network-constraints.tsx`: the section on the network page, its list, Add, Edit, Delete, and the results of custom and global constraints;
- `edit-constraint-dialog.tsx`, `constraint-editor.tsx`: the sheet and the expression box (completions on Ctrl+Space or Alt+Space, the live check);
- `constraint-check.ts`, `expression-problems.ts`, `expression-fields.ts`, `expression-reference.tsx`: the check, its problems, the names offered, "At the cursor" and the preview of what a reference matches;
- `constraint-results.tsx`, `constraint-cells.tsx`: value, slack, dual, binding, the values per cell, "Duals not stored";
- `frontend/src/lib/expressions/expression-text.tsx`: the expression coloured by token.

`frontend-next/` on `main` has the Components tab's type list with a Network section, the draft (`features/drafts/`), the Results switch and banner (`features/components/results-switch.tsx`, `results-banner.tsx`), and the Overview's read-only Constraints card (`features/networks/constraints-card.tsx`, #2236). The component Edit panel this epic copies, and the rest of #2396's editing, are in #2396's open stack (#2441 and up). `FloatingField` and `FieldHelp` are in #2521.

**Out of scope:**
- **The statistics table and custom statistics,** a later epic that reuses this epic's expression editor.
- **Typing an expression into its grid cell** (decision 3): a follow-on.
- Charting a constraint's values, and the prototype's Sweep a constraint dialog (`src/pages/net/settings/SweepDialog.tsx`).

## Why this is not trivial

- **Saving is three routes today.** The Save dialog sends a JSON `ComponentBatch`, a multipart `ComponentBatchWithSeries` when the draft holds series, or `PATCH …/series` for a draft of series only (the `write` choice in `save()`, `frontend-next/src/features/drafts/save-version-dialog.tsx`). Custom constraints are saved only by `PUT …/constraints`, which makes its own version (`contracts/openapi/core-api.yaml`, `NetworkConstraints`). One Save making one version needs the batch to carry them, and `ComponentBatch.operations` in `core-api.yaml` requires at least one operation.
- **The draft record is shared with `frontend/`.** Its format is `frontend/`'s so a draft carries over (`frontend-next/src/features/drafts/record.ts:28-34`). `frontend/` rebuilds the record from components and series only (`frontend/src/features/components/draft/record.ts:95-125`), so it would drop a field it does not know.
- **The check and the preview read the saved version.** `constraints:check` and `expressions:preview` answer for the current version and take no version, so a component the draft adds is unknown to them (#936), and an earlier version cannot be checked. `frontend/` turns the check off when read-only (`frontend/src/features/networks/network-constraints.tsx:64-68`).
- **Global constraints' results live in the same `frontend/` section.** Value, slack, dual, binding and "Not applied" with its reason come from the network's results read (`GlobalConstraintResult`), not from the global constraint component, whose only output column is `mu`.
- **A framework may take no custom constraints** (`supports_constraints` on the framework; `constraints:check` answers `/problems/constraints-not-supported`).
- **Refusals point at components today.** The Save dialog's refusal list navigates by the entry's component type (`goTo` in `save-version-dialog.tsx`).

## Changes by package

- `contracts/openapi/core-api.yaml`: `constraints` on the batch (decision 6); an optional draft on `constraints:check` and `expressions:preview` (decision 9).
- `backend/`: `components:batch` writes the constraint list in the same version, checks it after the operations, and refuses an error with `/problems/invalid-constraints`, located as `PUT …/constraints` locates it (`constraints.<n>.expression`, with `position` and `end`); the check and preview against a draft.
- `frontend-sdk/`: regenerated.
- `frontend-next/src/features/expressions/` (new layer, with its `biome.json` override): the expression editor, reusable by the statistics epic.
- `frontend-next/src/features/constraints/` (new layer): the grid, the panel, the results columns.
- `frontend-next/src/features/drafts/`: the record's `constraints` field, the save routes, the change list, Undo, Discard, Move changes, refusals that point at a constraint.
- `frontend-next/src/features/components/`: the type list's entry; the Global constraints table's results (decision 7).
- `frontend-next/src/features/networks/constraints-card.tsx`: names only, the ⓘ, the links.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A batch with constraints writes one version holding both; constraints alone write one | backend route test on `POST …/components:batch` |
| A constraint with an error refuses the whole batch, located at the constraint | backend route test |
| The check against a draft knows a component the draft adds | backend route test on `constraints:check` |
| Add, edit and delete a constraint in a draft, save it as one version | frontend-next page test, Components tab |
| Undo and Discard a constraint change; Move changes onto a version that deleted the edited constraint lists the conflict | frontend-next page test |
| An error keeps Apply to draft off; a warning does not | frontend-next page test, the panel |
| A long expression keeps the row one line high, and a hover shows it whole | frontend-next page test |
| With Results on: values for a solved version, a per-cell constraint, a mixed-integer solve | frontend-next page test |
| An earlier version is read-only | frontend-next page test |
| The Overview card shows names, the ⓘ shows the expression, a row opens the constraint | frontend-next page test, Overview |
| Add a constraint, save and solve, read its binding and dual | Playwright journey |
