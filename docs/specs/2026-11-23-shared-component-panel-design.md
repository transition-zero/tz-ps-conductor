# One component panel for the map and the Components tab

Date: 23 Nov 2026. Epic #2396. Builds on #2442 (the Add/Edit panel) and on main's map inspector (#2375).

## Why

The map's inspector and the Components tab's Add/Edit panel show the same thing, one component's fields, in two different panels. The owner felt they should be one. The owner also wants the Add panel to take separate values for each name, as the old app does, and wants the map editable on the latest version.

## Goals

- One panel component, with three modes: **view**, **add** and **edit**. Duplicate is add with values filled in from a row.
- The map's inspector becomes the panel in view mode. On the latest version it also has an **Edit** button that switches it to edit mode. On an earlier version it stays view only.
- The Components tab's Add, Duplicate and Edit open the same panel.
- In add mode, each name has its own input, and any field can switch to **separate values**, one per name.
- On the map, the panel and the Split table show the draft.

## Non-goals

- Adding, duplicating or deleting from the map. Placing a bus at a click, or drawing a line between buses, comes later.
- Drawing the draft on the map canvas. The canvas keeps drawing the saved version.
- Editing cells in the Split table. Its cells stay read-only and show the draft.
- Pasting a table or a column of values into the add panel. The old app has both, and they can follow later.
- Editing series or curves in the panel. They stay as notes, as in #2442.

## Anti-goals

- Any edit on the map while it shows an earlier version.
- The map and the table drifting apart again, for example a field shown in one but not the other, or a different control for the same field type.
- Making the common case, adding one name with shared values, heavier than in #2442.

## Owner decisions (23 Nov 2026)

1. Approach: one panel with modes (option 1), not shared parts with two shells, and not map editing in full.
2. On the map: edit the selected component only. No add from the map yet.
3. Grouping: required fields first, then the inspector's parameter groups showing their usual fields, then "Show all N fields". The same in every mode.
4. Stack: #2433 was merged up to #2442 now, so the new work can build on the inspector.
5. PR split: the work was reviewed as rungs above #2442, then collapsed into #2441 (24 Nov). Delete (#2443) is not part of it and is rebuilt on top of #2441.
6. On the map, the panel and the Split table show the draft. The canvas shows the saved version.
7. On the map, the panel is editable on the latest version and read-only on an earlier version.
8. On the map, a component added in the draft opens view only, with the note "Added in the draft; edit it in Components".
9. Context menu: main's `ui/context-menu.tsx` is the base, with #2436's ScrollArea added. The grid's range menu passes its own side and offset. This is settled in the cascade, before R1.

## Approaches considered

1. **One panel with view, add and edit modes (picked).** The panel has one header, one field layout and one set of controls. The controls are read-only in view mode. This removes drift, and map editing only adds an Edit button. It costs a rewrite of the merged inspector and moving its tests.
2. **Shared parts, two shells.** The field rows, grouping and controls are shared, and the inspector and the add panel keep their own frames. It is a smaller change, but the headers, placement and behaviour can still drift. Not picked.
3. **Full map editing now** (add and delete too). The map has no draft today, so this roughly doubles the work. Not picked; later.

## The design

### The panel

- **Where it lives.** A new `features/component-panel/`. `features/inspector/` keeps its store and mounts the panel in view mode. The panel parts that #2442 already split out move here: `PanelRow`, the controls, `useReferenceNames`, `nameProblem`, `parseValue` and `senseWarning`.
- **Header**, in every mode:
  - the type's glyph, the title and the type badge, as in the inspector;
  - a close button.

  The titles are the component's name in view mode, "Add {other}", "Duplicate {name}" and "Edit {name}".
- **Frame.** The host chooses it. The map keeps the inspector's non-modal drawer inside the map pane. The Components tab keeps #2442's card beside the grid. The panel's body is the same in both.
- **Fields.** Built from the component type's schema, as #2442's `gridFields` does, with port-family members. View mode also lists the port members the row holds, as the inspector's `rowsOf` does. Outputs are never shown.
- **Grouping** (decision 3):
  1. A **Required** section, with every required field.
  2. The parameter groups, in the inspector's `GROUPS` order, each a collapsible section that starts open. A group shows its usual fields.
  3. A "Show all N fields" link that shows every field.

  A field is **usual** when any of these holds:
  - it has a `default_rank`;
  - it holds a value or a series;
  - it is a port member;
  - on the Components tab, it is a shown column.

  This is the inspector's rule plus #2442's shown columns.
- **Controls** by field type. Each mode uses the same control. In view mode it is read-only.

  | Field | Control |
  |---|---|
  | Number or text | An input with the unit addon. The framework default is the placeholder. |
  | Carrier reference | As a reference, with the carrier's colour dot, as in the inspector. |
  | Reference | #2442's free-text combobox over the names. It checks for a missing name: a required reference refuses one, an advisory reference only warns. |
  | True/false | A switch. In add and edit, a non-required field also has a "Reset to default (…)" link while it holds a value. A required true/false field shows the default position, marked as not set, until it is touched. |
  | Series or curve | In view mode, the "Time series" badge or a curve summary. In add and edit, #2442's notes "Series are not copied / edited here". |

  The switch replaces #2442's True/False dropdown, so the two panels match (the owner, 24 Nov). A required field's switch shows the default position with a muted "Not set" until it is touched.
- **Label row.** #2442's `AddPanelRow`, now `PanelRow`, in every mode: the label, the attribute name when it differs from the label, a red asterisk when the field is required, the hint, the error and the warning.

### Add mode: separate values for each name

This follows the old app (`frontend/src/features/components/add/`, tests under `describe("several names")` and `describe("separate values")` in `add-component.test.tsx`).

- **Names.** #2442's Names text box becomes one input per name.
  - It starts with one "Name" input, with the next free name filled in.
  - "Add another name", or Enter in a name input, puts a new name after the current one.
    - The new name counts on from the name above, skipping names in use: G1 gives G2, and G09 gives G10.
    - It copies that name's separate values.
  - With two or more names, the label reads "Names" and each name has an × ("Remove name N").
  - Removing down to one name returns to the single form and keeps that name's values.
  - The limit is 100 names, with #2442's current message. "Import a file for more." is added only once Import CSV (#2444) sits below this rung (the owner, 24 Nov).
  - Pasting several lines into a name input replaces it with one name per line, split on newlines and tabs, never on commas.
  - Each name is checked with `nameProblem` and "X is listed twice." Errors show once the name is touched or a submit has been tried.
- **Separate values.**
  - With two or more names, each field row has a "Separate values" link at the right of its label. Its aria-label is "Separate values for {field}". When the field is separate, the link reads "Single value".
  - The link is hidden on series fields and in view and edit modes.
  - Switching to separate copies the shared value to every name. Switching back takes the first name's value, with no prompt.
  - A separate field shows one line per name under its label: the name as a small muted label on the left, that name's control on the right. Each control's aria-label is "{Field} for {name}".
  - Checks run for each cell, and each error shows on its own cell. A reference check also runs for each cell.
- **State.** Each name has a stable id, so its values stay with it when names are added or removed. Shared values are keyed by field, and separate values by field and name id.
- **Submit.**
  - The panel builds one body per name: the shared values, then that name's separate values, then the name. Empty values are left out.
  - It makes one `addComponents` call, so the add is one write and one Undo step.
  - The button reads "Add N {other} to draft". Above it, a line says "Adds G1, G2 and G3." or, past five names, "Adds G1, G2 … and N more".
- **Duplicate** fills the values from the row and starts with one name, the row's next free name. More names can be added, as in Add.
- **One name** looks as it does in #2442: one name input, and no Separate values links.

### On the Components tab

Add, Duplicate and Edit open the shared panel, with all of #2442's behaviour:
- `?add`
- the Discard your input? prompt
- the remembered way to add
- the `beforeunload` guard
- Escape to close, and focus returning to the grid afterwards

These page parts move out of the panel and into the host. `useAddWay.begin("panel")` leaves `submitAdd` and goes into the host's `add` wrapper, before the write, because `onAdded` returns early once the panel was replaced.

The Components tab has no view mode in this work. Its grid already shows the row.

### On the map

- **Edit scope.** Building the `EditScope` moves out of `components-page.tsx` into a shared hook, `useTypeEditScope(project, name, framework, type)`. The Components tab and the map both use it. The hook carries the same rules as today:
  - there is no scope on an earlier version;
  - there is no scope while the rows are at a version the network has moved past.
- **When the map is editable.** It is editable when the map has no `?version` pinned and the hook gives a scope. Otherwise the panel is view only, with no Edit button. On an earlier version, the panel's footer says "An earlier version is read-only."
- **View mode shows the draft.**
  - The panel reads the selected component's draft row. The draft row is found by its selection key, the saved name or a create's own name, through `overlayRows(draft, …)`.
  - A changed field has the Components tab's changed-cell marker.
- **Edit mode.**
  - **Edit** switches the drawer to edit mode, with the values from the draft row.
  - **Apply to draft** writes through `applyEdit`, as on the Components tab: one change and one Undo step, with renames included. The drawer then returns to view mode.
  - **Cancel** returns to view mode. With unsaved input, Cancel, Escape, selecting another component or closing asks "Discard your input?" first.
- **Renames.**
  - The selection (`?selected=type/name`) stays on the canvas's saved name, which is the draft row's key, so the canvas still highlights the component.
  - The header shows the draft name, with the saved name underneath as "Saved as {name}".
- **A component deleted in the draft** opens in view mode with a note "Deleted in the draft". It has no Edit button.
- **A component added in the draft** is drawn on the canvas, and selecting it there opens it. It can also be opened from the Split table's ⋯ menu, through Open in inspector.
  - It opens in view mode, with no Edit button (decision 8).
  - `?selected=type/<its draft name>` finds it among the draft rows, so a reload or Back/Forward shows it. When the draft renames it, the old address shows "Component not found", as for any missing component.
- **The Split table** reads `overlayRows(draft, …)` in place of `overlayRows(undefined, …)`, with the changed-cell and added and deleted markers the Components tab uses. Its cells stay read-only. These were the owner's calls (24 Nov), since changed by drawing the draft on the map (`2026-11-19-network-map-design.md`, "Editing in the inspector" and "Split"):
  - **The bus filter and the type counts use the drawn network.** A filtered table shows the rows at that bus as drawn, with their draft values, rows the draft adds included. A row added in a draft behind the latest version and a struck row are left out of the filter.
  - **Rows are keyed as selection is:** an added row by its draft name, every other row by its saved name. The name cell flies to the component when it has a plotted place. A struck row, a row added in a draft behind the latest version and a bus without coordinates do not fly. Every row's ⋯ menu has Open in inspector.
- **The Discard your input? prompt** (the owner, 24 Nov) guards the panel's own Cancel and Escape, and also any change to `?selected` or `?version` while edit mode holds input. That needs a router blocker on search changes, not only on a pathname change as the Components tab has. Back/Forward and the map menu's Select go through it.
- **Escape in edit mode** returns to view mode, after the prompt when the panel holds input. Escape in view mode closes the drawer, as today.
- **Undo, Save and Move changes** are as they are elsewhere in the shell: the draft count badge and Save in the crumbs. The builder checks that they show on the Map tab.

### Rungs (decision 5)

The work was built as three rungs, each reviewed on its own, and collapsed into #2441 on 24 Nov. Delete (#2443) stays separate and is rebuilt on top of #2441; the deferred #2444–#2446 follow it.

- **R1, the shared panel.**
  - It builds `features/component-panel/`.
  - The inspector becomes view mode, and the Components tab's add, duplicate and edit use the panel.
  - The new grouping and the switch control come in here.
  - The inspector's tests and #2442's panel tests move to the panel.
- **R2, separate values for each name** in add mode.
- **R3, editing on the map.**
  - It brings `useTypeEditScope`, the draft in view mode, Edit and Apply, and the draft in the Split table.

### Specs to update

- `docs/specs/2026-11-19-network-map-design.md`. Its "The inspector is read-only" and "No editing" now apply only to an earlier version. Its draft rules come from this design.
- `docs/specs/2026-11-20-components-tab-design.md`. Its Add/Edit panel section points to the shared panel, and gains separate values.

### Tests

- The panel at its public boundary:
  - each mode;
  - the grouping and "Show all N fields";
  - each control in view mode and in edit.
- Separate values: port the old app's `several names` and `separate values` tests to the panel.
- On the map:
  - view mode on an earlier version has no Edit button;
  - on the latest version, Edit and Apply write the draft, and Undo takes it back;
  - a rename keeps the selection;
  - a deleted component has no Edit, and an added one opens view only;
  - Discard your input? guards Escape and a new selection;
  - the Split table shows a draft change.
- Each test is proven to fail without its behaviour.

## Left to the builder

- File names and exports inside `features/component-panel/`.
- How the host passes its frame, for example as children or a `frame` prop.
- The skeleton and read-failed states. These keep the inspector's.
- Whether R1's grouping change needs a new string catalogue entry for "Required". It does if no "Required" string exists yet.
