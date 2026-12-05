# Custom constraints on the shared components grid

## Intent

Custom constraints have their own page, grid and panel
(`frontend/src/features/constraints/custom-constraints.tsx`, about 1,700 lines, and
`constraint-panel.tsx`), built beside the components page rather than on it. Every
feature added to the components grid since has had to be built a second time for
constraints, or has not reached them: the selection bar's Edit, Duplicate and Export
selected, import, the Changed filter, full view, range edits and paste, and starting
values. The two tables have drifted apart, and they keep drifting.

This epic moves custom constraints onto the shared components page, grid and form, so
that every grid and form feature reaches them once it exists, and nothing is built
twice.

## Goals

- The custom constraints table is the shared components page and `ComponentGrid`: the
  same toolbar, filter, Changed filter, full view, selection bar (Edit, Duplicate,
  Export selected, Delete), range edits, paste, fill down, Undo and starting values as
  every other type.
- Add, Edit and Duplicate open the shared component form (`FormPanel`), with
  everything it has: Cmd/Ctrl+Enter, several names at once, separate values, starting
  values and the discard prompt.
- "Import CSV…" imports constraints through the shared import.
- The old constraints page and panel are deleted.

## Non-goals

- No change to the API, the backend or the contract. Constraints stay a list on the
  network, saved in the same version as the components (`components:batch` with
  `constraints`, or `PUT …/constraints`), checked by `constraints:check`.
- No change to how the draft stores constraints: they stay in the record's
  `constraints` part, so a draft carries over unchanged.
- No new grid features in this epic beyond what the move needs.

## Anti-goals

- A constraint with an expression error must not reach the draft unmarked. The form and
  import refuse an expression with any error, as the panel does today. The grid refuses
  one the browser's instant check finds (decision 5), and marks any error the server
  check finds afterwards; saving refuses an error left (`/problems/invalid-constraints`).
  The rule covers writes to an expression; a component delete or rename that breaks an
  existing expression is caught by the save's check, not by re-checking every constraint
  on every component write.
- No regression for components: the shared page and grid keep every behaviour they
  have for every other type.

## Decisions (owner, 2026-12-05)

1. **Approach A: constraints as a frontend-described type.** The frontend describes
   custom constraints as a type of its own and the shared page renders it; no backend
   change (approach B), no pluggable row-source refactor (approach C).
2. **Per-cell results move to the side panel.** The grid stays one row per
   constraint. A per-cell constraint's result opens its cells in the side panel instead
   of as lines under its row.
3. **The shared form gains an "expression" field type** that draws the expression
   editor with its live check, rather than the shared page opening the old constraint
   panel.
4. **Result columns are always shown**, as the current page now does: Value, Slack,
   Dual and Binding, empty until the network is solved.
5. **The grid edits expressions as text, gated by the instant check.** A cell edit,
   paste or fill down into Expression is refused only by the browser's instant check
   (syntax and unknown names in `useConstraintCheck`). The server check's findings then
   mark the cell, and saving refuses any error left. The shared write layer stays
   synchronous.

Decisions 6–16 (Add a row, result summaries, the cells view, the expression registry,
the edit scope, the description seam, the name rule, range renames, multi-line
expressions, pastes while the check loads, and landing the first two rungs) are recorded
with their options and answers on epic #3114.

## Approaches considered

| | How | Trade-off |
| --- | --- | --- |
| **A (chosen)** | The frontend builds a type description for custom constraints and the components page renders it; the shared write layer gains a constraints mode that writes to the draft's constraint part. | Frontend only, contract unchanged; costs a few named constraint-specific seams in shared code. |
| B | The backend serves `custom_constraints` as a component type in the registry, the component reads and the batch. | Most uniform in the frontend, but a contract change and backend work, and the draft still keeps constraints in their own part. |
| C | The components page and grid take a pluggable row source, with a components and a constraints implementation. | Cleanest boundary on paper; a large refactor of the page and grid for one second source, with regression risk across every grid. |

## How it works

### The type

- A frontend `ComponentTypeDescription` for `custom_constraints` (the token the type
  list already splices in beside Global constraints, `components/utils.ts`), with
  fields:
  - `name`: string, required, the row's name, as for any component.
  - `expression`: string, required, an **expression field** (below).
  - `description`: string, optional.

  It declares no output fields: the result columns are drawn through the grid's `beside`
  seam (Results, below), and an output field as well would draw each column twice.
- Its `display` keeps the `custom_constraint` glyph and the Network section placement
  it has today.

### Rows and writes

- The rows are the saved constraint list with the draft's constraint part laid over
  it, as `constraintRows` does today, as `DraftRow`s: the same `status` and `changed`
  marks the grid already reads for components.
- The shared edit scope (`EditScope`, built by `useTypeEditScope`) gains a constraints
  mode: every write it makes (cell edits, range writes, paste, fill down, Add a row,
  the form's applies, import, delete, restore, revert, rename) goes to the draft's
  constraint part through `updateConstraints`, in the same entry format the components
  part uses. Undo and the save already handle that part.
- The constraint rules the old page enforces move to the edit scope's constraints
  mode, so every route keeps them: the name rule (`constraintNameProblem`), names unique
  among constraints (`clashOf`, `takenBesides`), the description rule.

### The expression field

- The shared form and the shared grid recognise an expression field by a frontend
  registry naming which (type, field) take an expression, since the SDK's `ValueType`
  has no such value: for now `custom_constraints.expression`.
- In the form it draws `ExpressionEditor` with `useConstraintCheck`, as the old panel
  does: an error keeps Apply to draft off, a warning does not.
- In the grid an expression is edited as one line of text. A cell edit, a paste and a
  fill down into an expression cell are checked by the instant check before they are
  written; one with an error is refused and listed, as a refused cell is today. The
  server check runs over the list as it does for the old panel, and its errors and
  warnings mark the cells they name (decision 5).

### Results

- The output columns are filled from the network's results read
  (`useConstraintResults`) once the network is solved; empty before.
- A row keeps today's summaries and their sorting: Value "N cells", Binding "N of M",
  Slack and Dual "min x", "Not applied" with its reason, "Duals not stored". They are
  drawn through the grid's `beside` / `besideFields` / `nameNote` seam, which Global
  constraints' results already use, with their comparators (`byBinding`). (Builder's
  call, agreed in review.)
- A per-cell constraint's Value cell shows that it holds cells; opening it shows the
  cell-by-cell results as a read-only view in the side panel's slot, with the same
  figures the old lines under the row showed (`ShownResult`, `cellsCsv`). Opening it
  while a form with unsaved input is open goes through the discard prompt, as switching
  panels does today, and it works on an earlier version. (Builder's call, agreed in
  review.)
- The results banner (`ResultsBanner`) and the "not solved" state stay as they are.

### What is off for constraints

Series, column views and statistics, map links and standard types do not apply to a
constraint, and the shared page leaves them out for this type.

### Add a row

The shared Add a row stays for constraints. A new constraint's empty Expression is a
required field left empty: the grid marks it as missing, as it marks any required field,
and saving refuses it. (Builder's call, agreed in review.)

### Import

- "Import CSV…" uses the shared import (`import-dialog.tsx`, `import-plan.ts`),
  matching `name`, `expression` and `description` columns.
- Each imported expression is checked as the form checks it; a row whose expression has
  an error is listed in the import's review and not added.

## Proposed slicing (for the epic's sub-issues, after approval)

1. The constraints type description and the edit scope's constraints mode; the
   components page renders constraints on the shared grid, with Name and Description
   editable and Expression read-only in the grid. The old panel still opens for Add and
   Edit.
2. The expression field in the shared form and grid; Add, Edit and Duplicate open the
   shared form; the old panel is deleted.
3. Results: output columns from the results read, and per-cell results in the side
   panel.
4. Import with the expression check.
5. Delete the old page and move its tests to the shared page; a Playwright journey
   (add, edit, duplicate, import, save, solve, read the results).

## Left to the builder

- The exact shape of the expression-field registry and where it lives.
- How the constraints mode is selected in `useTypeEditScope` (a mode argument, or a
  separate hook that returns the same `EditScope`).
- How the grid marks a per-cell Value cell and how it opens the panel.
- The order of the work inside each rung.
