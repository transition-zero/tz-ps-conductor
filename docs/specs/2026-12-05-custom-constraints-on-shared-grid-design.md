# Custom constraints on the shared components grid

The decisions, with their options and answers, are on epic #3114.

## Goal and scope

Custom constraints have their own page, grid and panel
(`frontend/src/features/constraints/custom-constraints.tsx`, about 1,700 lines, and
`constraint-panel.tsx`), built beside the components page rather than on it. Every
feature the components grid gained since (the selection bar's Edit, Duplicate and Export
selected, import, the Changed filter, full view, range edits and paste, starting values)
has had to be built twice for constraints, or never reached them.

This epic moves custom constraints onto the shared components page, `ComponentGrid` and
`FormPanel`, so every grid and form feature reaches them once it exists, and deletes the
old page and panel.

**Left out:** no API, backend or contract change (constraints stay a list on the network,
saved by `components:batch` with `constraints` or `PUT …/constraints`, checked by
`constraints:check`); no change to how the draft stores them (the record's `constraints`
part); no new grid features beyond what the move needs. Series, column views and
statistics, map links and standard types stay off for this type.

**Anti-goals:** a constraint with an expression error must not reach the draft unmarked
(the form and import refuse any error; the grid refuses what the instant check finds and
marks what the server check finds; the save refuses what is left). No regression for any
component type.

## Why this is not trivial

Paths are under `frontend/src/`.

- **The page assumes component reads.** `ComponentsPage` branches to the old page first
  (`features/components/components-page.tsx:266-281`). The card reads the type
  description, the component rows and the series index (`:316-324`) and renders only once
  they answer (`:359-377`); the rows read also drives the "behind" re-read (`:325-334`,
  `:640-659`), the post-save `landing` wait (`:1073-1090`) and `solved` (`:494`).
  Constraints have no rows or series read: their list comes from the network overview
  (`features/constraints/custom-constraints.tsx:673-682`, `:759-760`).
- **The description is a server query.** `componentTypeQueryOptions` calls the registry
  (`features/components/utils.ts:92-96`), read through `useTypeReferences`
  (`features/components/use-type-references.ts:20-23`) by the page and the edit scope
  (`features/components/use-type-edit-scope.ts:92-93`); the server answers 404 for
  `custom_constraints`. The SDK's `ValueType` has only `bool | int | float | string`, so no
  description can say "expression".
- **The edit scope writes the components part, by component rules.** It writes through
  `updateDraft` (`use-type-edit-scope.ts:123-147`; `features/drafts/store.ts:1121-1166`);
  `updateConstraints` differs in signature (`store.ts:1214-1246`). Component names compare
  exactly (`use-type-edit-scope.ts:180-188`, `utils.ts:591-602`); constraint names trim as
  Python does, compare without case and refuse NUL
  (`features/constraints/constraint-draft.ts:279-299`, `:335-355`). `EditScope` exposes
  only `namesInUse` (`features/components/use-edit-scope.ts:55-57`), which the name editor,
  form and import read (`name-editor.tsx:24`, `features/component-panel/form-panel.tsx:222`,
  `features/components/import-dialog.tsx:249-258`).
- **Delete and restore are outside `EditScope`.** They go through `useDeleteComponents`
  (`features/components/use-delete-components.ts:250-269`, `:554`, `:564-565`); the old page
  calls `deleteConstraints` (`custom-constraints.tsx:918-940`).
- **Row identity differs.** `ComponentGrid` keys rows by `row.key`
  (`component-grid.tsx:375`, `:160-167`, `utils.ts:1218`); constraints by `tickId`, an added
  one by its create id (`custom-constraints.tsx:1657`, `utils.ts:1611`). The save maps a
  constraint refusal to that id (`features/drafts/save-version-dialog.tsx:925-926`), so on
  the shared grid a refusal or Go to cell would miss an added constraint.
- **Range writes refuse Name, and lack the constraint rules.** `planCells` skips Name
  (`utils.ts:1245-1249`); the old grid renames over paste, fill and range
  (`custom-constraints.tsx:557-571`, `:1139-1159`). Description rules live in
  `constraint-draft.ts:84-90`, `:286-290`, not in the shared parse (`utils.ts:1268-1271`). A
  saved row a stale draft re-adds cannot be edited today (`constraint-draft.ts:115-126`);
  the shared grid's `editable` does not know this (`component-grid.tsx:570-580`).
- **The instant check is a hook whose facts load lazily.** `useLocalCheck` returns nothing
  while loading and reads a type's fields only once an expression names it
  (`features/expressions/use-local-check.ts:46-57`, `:83-92`); only `syntaxRefusal` is pure
  (`features/expressions/use-constraint-check.ts:70-73`). The write path is synchronous
  (`use-range-writes.tsx:217-240`).
- **The server check works on the whole list.** It sends every expression plus the draft's
  operations and leaves blanks unsent (`use-constraint-check.ts:53-68`, `:99-118`); the
  contract requires `minLength: 1` (`contracts/openapi/core-api.yaml:526`).
- **Expressions can span lines.** The form's editor takes Enter as a newline
  (`constraint-panel.tsx:242-255`); the grid's `TextCellEditor` is an `<input>`
  (`text-cell-editor.tsx:130`).
- **Results do not fit the output path.** The grid lays outputs over the row body
  (`component-grid.tsx:637-645`); today's summaries ("N cells", "N of M", "min x", the
  note, "Duals not stored") are text with their own sorts
  (`custom-constraints.tsx:177-205`, `:234-282`, `:1051-1076`). The only seam is
  `beside`/`besideFields`/`nameNote` (`component-grid.tsx:135-138`, `:1066-1074`), used by
  Global constraints (`components-page.tsx:1416-1420`).
- **Earlier versions.** The page draws its form panel only with an edit scope
  (`components-page.tsx:1560-1564`); the old page reads results and opens a read-only panel
  on an earlier version (`custom-constraints.tsx:673`, `:1008-1017`) and shows
  `ResultsBanner` on every version (`:1617-1625`; the shared page only for Global
  constraints, `components-page.tsx:1346-1355`).
- **The save's required gate covers only components** (`save-version-dialog.tsx:296-322`,
  `:866-876`): an empty expression would be sent and refused with a 422.
- **Undo and the save already handle the constraint part**
  (`features/drafts/use-draft-undo.ts:120-124`, `save-version-dialog.tsx:909-927`); the
  import's Undo needs the mode to supply `importRows` (`use-type-edit-scope.ts:527-549`).
- **Type list, routes, noun, Overview.** The type list adds the token after Global
  constraints (`utils.ts:223-247`); both routes skip its rows prefetch
  (`routes/_shell/projects/$project/networks/$name/components/$type.tsx:37`);
  `typeNounOne` has no entry (`features/networks/utils.ts:213`); the Overview card links
  and aims Go to cell here (`features/networks/constraints-card.tsx:71-76`, `:96-105`).
- **Tests go through the route** (`custom-constraints.test.tsx:70`,
  `constraints-draft.test.tsx:125`, `constraints-save.test.tsx:175`,
  `constraint-results.test.tsx:147`; `frontend/e2e/custom-constraints.spec.ts:60-70`), so
  they move in the PR that switches the page.

## Changes by package

- `frontend/src/features/constraints/constants.ts`: the expression-field registry and the
  frontend `ComponentTypeDescription` (no output fields, per decision 7).
- `features/components/use-type-references.ts`: the description for `custom_constraints`.
- `features/components/use-edit-scope.ts`: `nameProblem`, `deleteRows`, `restoreRow`, an
  `editable(row)` gate.
- `features/components/use-type-edit-scope.ts`: `undefined` for `custom_constraints`; the
  new members for components.
- `features/constraints/use-constraint-edit-scope.ts` (new): `EditScope` over
  `updateConstraints` with the `constraint-draft.ts` rules.
- `features/components/components-page.tsx`: drop the branch; rows from the overview plus
  `constraintPart`; base, loaded, behind, landing, solved; off-features; delete through the
  scope; results columns, the cells panel, `ResultsBanner` on earlier versions.
- `features/components/component-grid.tsx`: rows keyed by `tickId`; the expression column
  (tooltip, one-line editor, server marks) and a multi-line description, which the cell
  does not edit; the scope's `editable` gate.
- `features/components/use-range-writes.tsx`, `utils.ts`: the instant check, multi-line
  refusal, the scope's name rule.
- `features/expressions/use-instant-check.ts` (new): the grid's synchronous check, syntax
  and names over the facts already read; `names-check.ts` (new): the names check it
  shares with the form's `use-local-check.ts`.
- `features/constraints/use-constraint-marks.ts` (new): the list-wide server check and
  the marks it puts on the cells it names.
- `features/components/name-editor.tsx`: `scope.nameProblem`.
- `features/component-panel/form-panel.tsx`, `panel-control.tsx`, `component-panel.tsx`:
  the expression field with the live check, Apply off on error, separate values, view mode.
- `features/constraints/` (new): the check context, `constraint-cells-panel.tsx`, the
  results-columns hook moved from `custom-constraints.tsx`.
- `features/components/import-dialog.tsx`, `import-plan.ts`: the constraints target with a
  check per expression.
- `features/drafts/save-version-dialog.tsx`: `emptyRequired` covers constraint creates.
- `features/networks/utils.ts`: nouns for `custom_constraints`.
- Delete `custom-constraints.tsx` and `constraint-panel.tsx`; move their tests;
  `frontend/e2e/custom-constraints.spec.ts` follows each rung.
- `frontend-sdk/src/expressions/names.ts`: each reference's filter keys, with their
  places; `calls.ts`: each call with its place, which `calledFunctions` reads too.
- No change to `backend/` or `contracts/`.

## Test plan

Page tests render `…/components/custom_constraints` (or an earlier version's) with the
SDK's MSW handlers, each proven to fail when its behaviour breaks. The existing component
page tests stay green unchanged as the components regression guard.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The table is `ComponentGrid` with the shared toolbar (filter, Changed, full view, Export) and no column chooser, statistics or series badge | Page test |
| A Name or Description cell edit writes the constraint part; one Undo takes it back | Page test reading the stored record |
| A name clash ignoring case, a blank name or NUL is refused in the cell and the form; the import refuses a blank name, NUL or a name given twice in any case, and takes a name the table holds in another case as that constraint, to update, skip or rename | Page test per route |
| Selection bar Edit, Duplicate, Export selected and Delete; Delete, Restore and Revert write the constraint part | Page test |
| A save refusal and Go to cell land on an added constraint | Page test with an `invalid-constraints` problem |
| Add a row adds "New custom constraint N" marked missing; the save will not send it | Page test |
| Results show today's summaries and sort by them; a row the draft changes shows none | Page test (from `constraint-results.test.tsx`) |
| Enter on, or a click on, any of a per-cell constraint's four results cells (a "—" included) opens its cells read-only in the side panel with Export cells, on an earlier version too, past the discard prompt; a single-result figure, a note and "Duals not stored" open nothing; Escape or Close returns focus to the cell it was opened from | Page tests |
| Add, Edit and Duplicate open `FormPanel` with the expression editor; an error keeps Apply off, a warning does not; Cmd/Ctrl+Enter applies | Page test with `checkNetworkConstraints` overridden |
| Several names with separate expressions each get their own check | Page test |
| A grid edit, paste or fill with a syntax error or an unknown name is refused and listed; a multi-line expression or description cannot be edited in the cell (Enter or a double-click opens the form, with focus in the description when opened from it); on a row the draft cannot edit (an earlier version, a deleted row, a stale clash) Enter on a description, one-line or not, opens the read-only form, as on an expression; a paste with a line break into an open description editor is refused, while a range paste or fill keeps the line breaks inside a description, its leading and trailing whitespace trimmed as for every type's text fields | Page test |
| Server errors and warnings mark the cells they name; a blank expression is not sent | Page test |
| Import matches `name`, `expression`, `description`; a row with an expression error is listed and not added; a row whose name, ignoring case, two live rows hold (a stale draft's add beside the saved row) is listed and matches neither under Update or Skip, and under Rename is added under the next free name, as Rename adds any taken name; a failed server check keeps the review drawn, says why, and turns Import off whatever the Existing option, until the file is chosen again | Page test with a file |
| An earlier version is read-only and shows results and the banner | Page test |
| The Overview card's link and Go to cell reach the row | Existing `constraints-card` test |
| Add, edit, duplicate, import, save, solve, read Binding and Dual and the cells panel | Playwright `frontend/e2e/custom-constraints.spec.ts` |
