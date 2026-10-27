# Grid cell range design

Owner: @jdunkerley

## Goal and scope

A user selects a rectangle of cells in a grid, then sets every selected cell to one value,
clears them, pastes a block into them, or copies them out. This works in the component type
grid and the series grid, on AG Grid Community, through the shared `DataGrid` wrapper.

In scope:
- **Selecting a range:** drag, Shift+click, Shift+Arrow and Ctrl/Cmd+A. Escape clears it.
- **Setting every cell to one value:** from the cell editor with Ctrl/Cmd+Enter, and from the grid's right-click menu.
- **Clearing a range:** Delete or Backspace, which resets each cell to its default.
- **Pasting into a range:** anchored at the range's top-left, with a smaller block tiled across a larger range.
- **Copying a range:** Ctrl/Cmd+C as tab-separated text without headers; Ctrl/Cmd+Shift+C, or Copy with headers in the right-click menu, with them.
- **Undo:** one persistent Undo for these bulk edits, shared by both grids.
- **A right-click menu** on the range, which holds what the toolbar held for it.

Out of scope:
- more than one rectangle at once;
- a fill handle dragged from a cell corner;
- AG Grid Enterprise's `cellSelection`, though the wrapper prop is shaped so a licensed fork could map onto it.

## Why this is not trivial

- **Community has no range selection or clipboard.** Both are Enterprise modules. The wrapper registers Community modules only (`frontend/src/lib/data-grid/edition.ts:31-51`), and grid options never pass through: `DataGrid` sets every `AgGridReact` prop itself (`data-grid.tsx:485-535`). A range must therefore be built in the wrapper as an edition-neutral prop, as `groupBy` and filters are mapped per edition (`columns.ts:60-68,137`). The series editing design already recorded that "ag-grid community has no clipboard or range selection" (`docs/specs/2026-10-11-series-editing-design.md:95`).
- **A range and its clipboard can be built on Community.** That takes:
  - an anchor/focus range store that reports changes;
  - hit-testing from native DOM events, because AG Grid's cell mouse events arrive a tick late;
  - a `cellClassRules` highlight, with a deferred, coalesced `refreshCells`;
  - Shift+Arrow that uses the range's own focus column;
  - TSV copy.

  Setting one value into many cells, clearing, and pasting into a range are built on top.
- **The component draft never holds an invalid value.** A refused edit stays in the editor (`features/components/grid/editors.tsx:126-134`), and `editField` writes only parsed values (`draft/draft.ts:125-173`). A bulk set must therefore parse each cell with `parseValue` (`grid/values.ts:32-73`) and skip and list the cells that fail. The series draft is different: it keeps invalid text and shows it (`series/series-draft.ts:38-58`).
- **Some cells cannot be written.** `editableIn` excludes deleted rows, series cells and curves (`grid/columns.tsx:497-509`). Names rename and rewrite references (`columns.tsx:409-437`). Bool cells edit through a toggle with no editor (`columns.tsx:348-362`).
- **A bulk write already exists for one field.** `editMany` writes one field across many rows in one `updateDraft` (`grid/draft-edits.ts:48-60`), and only the cost calculator uses it. Generalised to many fields, it is the write path, and one `updateDraft` is one `draftRevision` bump (`draft/store.ts:102-123,169-180`).
- **The series grid has a typed range and an undo of its own.** `RangeDialog` asks for a column and From/To labels (`series/series-grid-tools.tsx:63-285`), and `pastedEdits` pastes from the focused cell (`:39-61`). Undo there is a page-local stack of up to 20 whole drafts (`series-grid-page.tsx:292-316,556-566`). The component grid has no undo stack, only per-cell revert, per-row reset and a one-shot Undo toast (`add/add-component-sheet.tsx:511-540`).
- **The keyboard hook is narrow.** The wrapper's only key handling is `suppressKeyboardEvent` for Enter and Space (`lib/data-grid/columns.ts:108-133`). `onPaste` passes the focused cell and the rows shown from it down (`data-grid.tsx:69-72,466-483`).
- **jsdom cannot drag.** Unit tests drive ranges by keyboard and clicks (`gridTestId`); a drag is covered in a Playwright journey (`frontend/e2e/support/grid.ts`).

## Decisions

Decisions 1–9 were answered by @jdunkerley in chat on 2026-10-26, and 10 on 2026-10-27.

### 1. Where the range lives — **Decided**

- **Option A: the shared `DataGrid` wrapper, used by both grids.** The series grid's typed range in `RangeDialog` becomes a selected range.
- **Option B: the component grid only.**

**Recommendation:** A.

**Decided:** A, by @jdunkerley (2026-10-26).

### 2. Gestures — **Decided**

Drag, Shift+click, Shift+Arrow, and Ctrl/Cmd+A to select all shown cells. Escape clears the range. Sorting or filtering clears it.

**Decided:** all four gestures, and Escape clears, by @jdunkerley (2026-10-26).

### 3. Setting one value into every selected cell — **Decided**

- **Option A:** Ctrl/Cmd+Enter in the cell editor applies the typed value to the whole range.
- **Option B:** a **Set selected cells** action opens a small box. Decision 10 moved it from the toolbar to the right-click menu.
- **Option C:** both.

**Decided:** C, both, by @jdunkerley (2026-10-26).

### 4. Cells that cannot take the value — **Decided**

Skip and list them, as the bulk cost calculator does (`components/bulk-cost-rows.ts:8-34`). These cells are skipped:
- series and curve cells;
- deleted rows;
- cells whose column refuses the parsed value.

Name cells are never written by a bulk action. Not taken: refusing the whole action.

**Decided:** skip and list, by @jdunkerley (2026-10-26).

### 5. Delete or Backspace on a range — **Decided**

It resets each cell to its default (`null`), and skips required fields, listing them.

**Decided:** by @jdunkerley (2026-10-26).

### 6. Paste into a range — **Decided**

The paste is anchored at the range's top-left, or at the focused cell when there is no range. A block smaller than the range tiles across it. Cells past the edge are dropped, with a toast counting them, as the series grid does now.

**Decided:** by @jdunkerley (2026-10-26).

### 7. Copy a range — **Decided**

Ctrl/Cmd+C copies tab-separated text without headers. **Ctrl/Cmd+Shift+C, or Copy with headers in the right-click menu, copies with headers.** Chrome and Firefox keep Ctrl/Cmd+Shift+C for their element inspector, so the menu is how a browser reaches it. Values are written as their text, with Excel-compatible quoting.

**Decided:** both, the Shift form added by @jdunkerley (2026-10-26).

### 8. Row checkboxes and cell ranges — **Decided**

Both are kept. Delete selected and the bulk cost calculator act on checked rows, and the range actions act on the range.

**Decided:** by @jdunkerley (2026-10-26).

### 9. Undo — **Decided**

- **Option A:** a persistent Undo for bulk edits, shared by both grids. This would be a hook generalised from the series grid's 20-step whole-draft history.
- **Option B:** the one-shot Undo toast.

**Decided:** A, by @jdunkerley (2026-10-26).

### 10. A right-click menu instead of toolbar buttons — **Decided**

The toolbar grew Set selected cells, Copy with headers and Delete beside the filter, and squeezed it. Community has no context menu, so the wrapper builds one on its range.

- **Where:** the `DataGrid` wrapper owns the menu and its Copy and Copy with headers; a page adds items through `menuItems`, each given the range. The series grid gets Copy without asking.
- **Items:** Copy, Copy with headers; Clear and Fill down where the page takes them; on the component grid, Set selected cells… and Delete.
- **Delete** deletes the checked rows when any are checked, and otherwise the rows the range covers.
- **A right-click outside the range** makes the clicked cell the range, as a spreadsheet does; inside it, the range stays. Off the range's columns no menu opens.
- Set selected cells, Copy with headers and Delete leave the toolbar, and so does the series grid's Fill down.

**Decided:** all five, by @jdunkerley (2026-10-27).

## Changes by package

- **`frontend/src/lib/data-grid/`:**
  - a `cellRange` prop, and the range as `{rowIds, colIds}` in display order, given to the editor of a cell it holds (`DataGridEditorProps.range`) and to a page's menu items (`menuItems(range)`), so no page keeps a copy;
  - the range store and its hit-testing on the grid's wrapper `div`;
  - the highlight class and its theme token in `ui/styles.css`;
  - keys: Shift+Arrow, Ctrl/Cmd+A, Escape, Delete/Backspace, Ctrl/Cmd+C and Ctrl/Cmd+Shift+C, and Ctrl/Cmd+Enter passed to the editor;
  - TSV copy;
  - `onPaste` given the range;
  - the right-click menu, with `menuItems` for a page's own.

  It stays free of `src/sdk` and domain types (`frontend/CLAUDE.md`, Grids).
- **`frontend/src/features/components/grid/`:**
  - `editCells(cells)` replaces the one-field `editMany`, as one `updateDraft`;
  - a bulk planner that parses each cell, skips the ones that cannot take the value, and lists them;
  - Set selected cells, clear and paste on the component grid page.
- **`frontend/src/features/series/`:** `RangeDialog`'s typed range gives way to the selected range for Fill down and Set range, and Ctrl/Cmd+D fills down as the menu's Fill down does; paste fills the range; the page-local history moves to the shared undo.
- **A shared undo hook** for bulk edits, in `features/` beside the drafts, with its button in each grid's draft bar, and Ctrl/Cmd+Z in either grid while no cell is being edited; an editor keeps the key for its own text.
- **`frontend/CLAUDE.md`:** a row in Shared pieces for the range and bulk planner, and a Grids rule that a range is the wrapper's.
- **`docs/specs/2026-10-26-grid-cell-range-design.md`:** this design.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Shift+Arrow, Shift+click and Ctrl/Cmd+A select a rectangle in display order; Escape, sort and filter clear it | `data-grid.test.tsx` through the wrapper, using `gridTestId` clicks and keys |
| Drag selects a rectangle | Playwright, `e2e/component-draft.spec.ts` |
| Ctrl/Cmd+Enter in the editor sets every selected component cell; series cells, curves, deleted rows and refused values are skipped and listed | `component-type-grid-page.test.tsx` through `renderWithRouter` |
| Set selected cells… in the right-click menu does the same | the same file |
| Delete clears to the default, and skips and lists required fields | the same file |
| Paste anchors at the range's top-left and tiles a smaller block; overflow is counted in a toast | component and series grid page tests, with `userEvent.paste` |
| Ctrl/Cmd+C copies TSV without headers; Ctrl/Cmd+Shift+C and Copy with headers copy with headers | wrapper test, with `navigator.clipboard.writeText` stubbed |
| A right-click outside the range selects the cell; the menu's items act on the range; off the range's columns no menu opens | `data-grid-range.test.tsx` |
| Delete in the menu deletes the checked rows, else the range's rows | `component-type-grid-page.test.tsx` |
| A bulk edit is one draft change, and Undo, by its button or Ctrl/Cmd+Z, restores the draft as it was | both grid page tests |
| Fill down, from the menu or Ctrl/Cmd+D, and Set range in the series grid act on the selected range | `series-grid-page.test.tsx` |
