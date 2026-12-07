# Series page controls

The controls above the series page's chart read as a mess: every filter is always on screen
with its own label and an "Any" dropdown, Clear filters shows with nothing to clear, the
actions on the right fade into the grey page, Download is a menu of one item, and a
component with no series takes a click on Add series before its column can be typed into.

Mockups: option B on the design canvas `https://claude.ai/artifact/TvnXjge91B48fKdRzUvoDz`
(boards B, Building a filter, Typing makes a series).

## Layout (option B)

1. **Title row.** The breadcrumb (Components / Generators /) runs into the attribute picker,
   a button showing only the attribute's name. Its list shows names only, with no counts.
   At the right: the count of the attribute's series (`1,944 series`), then **Import a
   sheet** (primary, filled) and **Download CSV** (primary, outlined).
2. **Filter row.** One white bar that grows to fill the row: a chip per filter set,
   **Add filter**, and **Clear** at the bar's right end, shown only once a filter is set.
   There is no always-shown name box. To the bar's right: the pager, `1–8 of 1,210` with
   its previous and next buttons, without the type's noun. The pager reserves the width of
   its widest label, so the bar does not resize while paging.
3. **Chart card header.** The attribute name and the date range, unchanged.

## Building a filter

- With nothing set the bar holds only Add filter.
- Add filter opens a menu that lists **Name contains** (the `name` param, a substring) and
  **Name is** (the `component` param, an exact name) first, then **Series** (on input
  attributes) and each filterable field. Both name filters may be set at once. A filter
  already used leaves the menu.
- Picking a field adds its chip and opens its values at once: a checklist of the field's
  keys (the labels the current filters use: Not set, Yes, No), or for Series the choice of
  with or without a series.
- A chip reads `<field> is <values>`, `Name contains <text>` or `Name is <text>` (`Series`
  reads `with a series` / `without a series`). Clicking it reopens its values; its ×
  removes the filter. A chip whose values are all cleared is removed when its picker
  closes, and its picker stays open until then even when the field no longer offers a
  filter.
- Clear removes every filter, the name filters included.
- The URL search keeps its current shape (`name`, `component`, `filter`, `series`), so links still open.

## Actions

- **Download CSV** is one button with the action the menu's one item had. When the draft is
  unsaved it is disabled and says why on hover: "Save the draft before downloading."
- Both buttons keep their current conditions for showing and being enabled.

## Typing gives a component a series

- A column whose component holds no series loses its header **Add series** button. Its cells
  stay faded, showing the static value, and are editable where Add series was enabled.
- The first committed edit or paste into such a column does what Add series did (a series
  of the static value over every timestep) and applies the edit on top, as one change with
  one Undo.
- Hovering a faded editable cell says: "Type or paste to give <name> a series."
- A write is refused, and nothing is written, when the static value it would start from was
  cleared since the editor or Set opened.
- A column whose series the draft removed shows blank cells until a first write starts its
  replacement.
- A component with no static value keeps a read-only column, as Add series is disabled for
  it today (the builder's call, recorded here: the owner left this open).

## Approaches considered

- **A**, a title row with the attribute as a heading and a separate filter row with the
  pager: rejected for B, which keeps the filters in one bar.
- **C**, everything in one row with filters folded behind a Filters count: hides what is
  filtered.
- **B**, chosen by the owner, with the count beside the buttons and the pager beside the
  filter bar.

## Left to the builder

- Reuse the Visualisation tab's Add filter pieces where they fit; this page filters on keys,
  not conditions, so its picker may be its own.
- Keyboard and focus: Add filter's menu, a chip's picker and Clear follow the app's existing
  popover and menu behaviour; focus returns to the chip or Add filter on close. Escape from
  Add filter's menu returns to Add filter. After Clear or a chip's ×, focus goes to Add
  filter once it shows again.
