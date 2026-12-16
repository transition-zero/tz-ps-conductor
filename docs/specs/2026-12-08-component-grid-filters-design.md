# Component grid filters

The decisions this design cites by number are in epic #3304.

## Goal and scope

On the Components tab grid, a person filters a column from its header and sees what the column holds. A text or reference column shows a checklist of its values with counts. A number column shows a histogram with a range, plus quick chips for Zero, Not zero and Empty. A column that can hold a series filters on Series, Set or Default. Each active filter shows as a chip in the toolbar beside **Changed** and **Only N**. The filters live in the URL. When no row matches, the grid says which filters cause it and offers to clear them.

Out of scope:
- a toolbar panel of rules;
- a menu for each column (sort, hide, group);
- "or" between filters;
- filters in saved column views;
- the Statistics, Visualisation and series grids, which keep their current filters.

## Why this is not trivial

- **Today's filters cannot tell the cell kinds apart.** The grid sets `filter: isNumeric(field) ? "number" : "text"` (`frontend/src/features/components/component-grid.tsx:1156`; name at `:1253`). `valueGetter` returns null for none, series and missing cells (`component-grid.tsx:1009-1021`), while `shownOf` knows `series | value | default | none` (`:501-531`). A Series / Set / Default filter therefore needs its own predicate over the shown cell, not the grid's value.
- **The grid's filter model is shared.** `DataGridColumnFilter` is AG Grid's condition shape (`frontend/src/components/data-grid/data-grid.tsx:306-317`). The Visualisation table cards turn it into a `row_filter` (`features/visualisation/cards.ts:530-600`), so its shape must not change under them. Statistics keeps its own model, `StatisticsFilters`, a map of string arrays (`features/statistics/utils.ts:185`), bound to the `FilterBarValues` checklist (`statistics-tab.tsx:600`). Its grid still uses the built-in text and number filters (`statistics/built-in-table.tsx:183-221`).
- **Revealing a row clears the filters without saying so.** `focusOn` calls `api.setFilterModel(null)` when the target row is filtered out (`data-grid.tsx:287-302`). A filter the page owns would not be cleared, and focus would then wait forever (`tryFocus`, `:594-608`). The page's `unhide()` clears only the quick filter and `only` (`features/components/components-page.tsx:869-877`).
- **The URL has two precedents that disagree.** `changed` is read raw from the location (`features/components/use-changed-only.ts:4-10`). `only` is parsed by hand, because under a base path the router rewrites its raw tokens (`features/components/utils.ts:712-733`). The router itself parses search values as JSON (`router.tsx:10-16`). The route validator keeps only `only` and `add` (`features/shell/tab-links.ts:187-201`). Statistics, in contrast, keeps a validated JSON `filter` object of the *ticked* values (`features/statistics/utils.ts:248-275`, bound at `statistics-tab.tsx:600`). The quick search is not in the URL; it is page state (`components-page.tsx:329`).
- **The counts and Export follow the grid's filter state.** `onShownChange(count, api.isAnyFilterPresent())` (`data-grid.tsx:980`) drives `narrowed` and the Export menu's "Filtered" wording (`components-page.tsx:1580`, `:1718`). The external `rowFilter` reports `present: () => true` (`data-grid.tsx:617-636`).
- **An edit can filter its own row out,** and a test pins what happens next (`data-grid.test.tsx:1375`).
- **The empty state is AG Grid's text.** The wrapper customises only the `noRows` overlay (`data-grid.tsx:1012-1018`). "No matching rows" is a locale string (`components/data-grid/locale-text.ts:11`).
- **Pieces exist to build on.** `components/filter-bar.tsx` has `FilterBarChip` and a searchable checklist, `FilterBarValues` (`:146-196`, `:198-297`). `CustomFilterModule` exists in the AG Grid we pin (36.3.0) but is not registered (`components/data-grid/modules.ts`).
- **An e2e test drives today's number filter** through `.ag-filter` (`frontend/e2e/components-grid.spec.ts:190`) and will be rewritten.

## Changes by package

- `frontend/src/components/`:
  - the checklist popover, extending `FilterBarValues` with counts and Empty / Series entries;
  - the histogram range with quick chips;
  - the header filter icon;
  - chip folding into "+N" on a narrow toolbar.
- `frontend/src/components/data-grid/`:
  - `focusOn` asks the owner to clear its filters, instead of clearing them itself;
  - the cell being edited keeps its row until the editor closes;
  - a `noMatchingRows` overlay the caller can set.
- `frontend/src/features/components/`:
  - the filter model and its URL codec, with cell-kind predicates over `shown()`;
  - column filters wired into `rowFilter` and `filterEnd`;
  - AG Grid's column filter turned off on this grid;
  - the empty state and the notice that filters were cleared.
- `frontend/src/features/shell/tab-links.ts`: `readComponentTypeSearch` keeps and validates `filter`.
- `frontend/e2e/components-grid.spec.ts`: the number-filter journey rewritten for the new popover.
- `docs/specs/2026-12-08-component-grid-filters-design.md`: the spec.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Unticking a value hides its rows; a value an edit adds later shows while the URL lists what is hidden, and is hidden while it lists what is kept, whichever list is shorter | `column-filters.test.tsx`, "the checklist" and "the rows": render the page, tick and untick in the header popover, assert the rows |
| The filter lives in the URL and survives a reload, under a base path too, keeping the other parameters; a switch of type drops it; an unknown column is dropped once its data has loaded; a hidden or output column's filter survives a reload | `column-filters.test.tsx`, "the URL", through `renderWithRouter` with a `filter` search |
| The counts are faceted and leave out struck rows | `column-filters.test.tsx`, "the counts"; `number-filters.test.tsx`, "the counts" |
| The number range, Zero, Not zero, Empty (and Unbounded, by decision 13) select the right rows | `number-filters.test.tsx` |
| Series / Set / Default selects by cell kind | `number-filters.test.tsx`, "a column that can hold a series"; `column-filters.test.tsx`, "the rows" |
| A chip shows each filter in the toolbar; ✕ removes it; it folds into "+N" when narrow | `column-filters.test.tsx`, "the header icon and the chips", plus a narrow-viewport e2e |
| Revealing a filtered-out row clears the filters and says so | `column-filters.test.tsx`, "a reveal"; the `data-grid.test.tsx` focus tests updated |
| An edit does not drop its own row until the editor closes | `data-grid.test.tsx` (replacing the behaviour pinned at `:1375`); `column-filters.test.tsx`, "once Tab has left a row the filter drops" |
| No match shows "No <noun> match these filters" and Clear filters | `column-filters.test.tsx`, "when no row matches" |
| While any filter hides rows (column filters, the row filter, the search, Changed or Only), the title reads "14 of 48", the rows shown then the type's total, and says so to a screen reader; with none hidden it shows the total alone | `column-filters.test.tsx`, "the title count" |
| With no solve, a filter on a custom constraint's result column keeps its chip and hides no rows, as it does while the results load or when they cannot be read | `constraint-results.test.tsx`, "with no solve the binding column is still drawn, and a filter on it keeps its chip but hides nothing" |
| Export says "Filtered" when a column filter is on | `column-filters.test.tsx` via the Export menu |
| The end-to-end journey: filter a number column, then a text column, reload | `frontend/e2e/components-grid.spec.ts` |
