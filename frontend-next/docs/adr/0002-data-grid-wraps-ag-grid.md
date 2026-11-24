# 0002 DataGrid wraps AG Grid

Status: accepted, recorded 2026-11-24 from the code as built

`src/components/data-grid/` is the only code that imports AG Grid. These are the choices
in it that AG Grid's behaviour forced.

## A column passes an allow-list of `ColDef` keys

`EditionNeutralKeys` in `columns.ts` lists the keys a column may set. It is not an
`Omit`: most `ColDef` keys need an enterprise module, and each AG Grid release adds
more. Add a key only when a community module serves it.

## The edition is one file a licensed build replaces

`loadGridEdition` in `edition.ts` is the fork seam. A licensed build replaces the file
with one that sets the key, imports the enterprise modules lazily and answers
`"enterprise"`. It must never reject, and must resolve before the first grid mounts: a
grid reads its modules once, when it is created.

## An editor writes its own edit

An editor (`editor.tsx`) hands its edit to the caller and then calls `close`. The grid
never writes a value into a row. `close` returns focus to the cell, even from a portal
the editor opened. The editor opens over its cell at the cell's size, so one that fills
it reads as the cell itself.

The editor commits on Enter itself, so `suppressKeyboardEvent` in `columns.ts` keeps
Enter from the grid while a cell is edited: the grid would only close the editor.

## A popup editor carries two of AG Grid's class names

- The grid ends a popup edit on a mousedown outside it unless an ancestor of the target
  has the class `ag-custom-component-popup`. A portal an editor opens, such as a
  popover, carries `editorPortalClass`.
- The grid wraps an open popup editor in an element with the class `ag-popup-editor`
  and `role="dialog"`, though it is a cell being edited. Code that asks whether a dialog
  is open excludes `editorPopupClass`.

## A shortcut from outside the grid ends the popup edit first

A popup lives outside the viewports whose focus loss commits an edit. A shortcut
handled outside the grid calls `endPopupEdit`, which commits what the editor holds and
returns false when the editor refuses it.

## Row classes are `rowClassRules`, not `getRowClass`

The grid never removes a class that `getRowClass` stops returning.

## Columns are fitted on first render, not by `autoSizeStrategy`

`autoSizeStrategy` hides the body until it has sized the columns, and a grid that
renders no header in time is left hidden. `fitContent` fits in `onFirstDataRendered`
instead, and turns column virtualisation off, because only a rendered header can be
measured.

`DEFAULT_WIDTH` is 200, AG Grid's own width for a column that sets none, which Reset
column widths restores.

## The label is set twice

The grid's API does not exist at the first effect. `onGridReady` sets the `aria-label`
at mount, and an effect follows a later change of it.

## A column's `cellClass` replaces its type's

AG Grid does not merge the two, so a numeric column that sets `cellClass` restates the
numeric type's classes.

## One theme, driven by the tokens

`theme.ts` holds no literal colour and no second theme for dark: the tokens switch on
`.dark`. AG Grid mirrors a right-aligned header, which puts its filter button at the
left edge beside the previous column's. The theme keeps it at the right edge.
