# Field descriptions in the Add sheet and the component grid

## Why

The framework-pages epic removed every place a component field's description was shown
(`2026-11-02-remove-framework-pages-design.md`, decision 6), and made descriptions opt-in
on the framework reads with `?descriptions=true` (decision 8). The solve options kept
theirs. A field such as `p_nom` ("Ignored if `p_nom_extendable=True`") or `efficiency`
("required for global constraints on primary energy") now has no explanation anywhere in
the app. This brings them back in `frontend/`, in the pattern the run dialog already uses.

## The pattern to match: the run dialog's help

`frontend/src/features/runs/solve-options-fields.tsx:145-176`, `useHelp(label, description)`:

- a ghost `icon-xs` button with `QuestionIcon` directly after the field's label, named
  "About <label>", with `aria-expanded` and `aria-controls`;
- clicking it toggles a note, `role="note"`, `rounded-md border bg-muted/50 px-2.5 py-2
  text-muted-foreground text-sm`, below the control;
- a field with no description gets neither.

Help is on demand (click, not hover), stays open while the user reads and types, and is
reachable by keyboard. The design keeps those three properties on both new surfaces.

## What the descriptions look like

PyPSA's `Generator` has 61 fields; descriptions run to a median of 76 characters and a
maximum of 286. They carry two kinds of markup: backticks around attribute names
(`` `p_nom` ``) and tildes for subscripts (`MWh~elec~`). Shown raw, both read as noise.

## The design

### 1. One help hook, moved to `features/forms`

`useHelp` moves from `features/runs` to `features/forms/help.tsx` beside `field-message`,
unchanged in behaviour except that an empty description counts as none, and renders its text through a small `DescriptionText` that turns
`` `x` `` into `<code>` and `~x~` into `<sub>`. The run dialog keeps its look; its
descriptions gain the formatting where they use either mark.

### 2. The Add sheet

`SheetRow` (`add/sheet-field.tsx`) takes `help: { button, note }` again:

```
 Nominal power *  (?)  p_nom · MW
 ┌──────────────────────────────┐
 │ 100                        MW│
 └──────────────────────────────┘
 ┌──────────────────────────────────────────────┐
 │ Nominal power for limits on p in optimization.│   ← note, only while open
 │ Ignored if p_nom_extendable=True.             │
 └──────────────────────────────────────────────┘
                              Separate values →
```

- The button sits between the label (and its `*`) and the muted `attribute · hint` text,
  as it sits between label and control in the run dialog.
- The note goes under the control and above `after` (the "Separate values" link), as in
  the run dialog, where it is the first part of `message`. With separate values, there is
  one note for the field, under the list of names, not one per name.
- A field held as a series, and a series-only field, keep the button; the note sits under
  the held series or the Add series menu.
- Error and warning stay in `FieldControl` and the accessible description as now.

### 3. The grid's column headers

A header cannot hold an inline note, so the nearest equivalent of the run dialog's
toggle is a popover opened by the same button.

```
 ┌────────────────────────┬──────────────────────┐
 │ Nominal power      (?) │ Marginal cost    (?) │   ← (?) in headerEnd
 │ MW                     │ currency/MWh         │
 ├────────────────────────┴──────────────────────┤
          ┌───────────────────────────────────┐
          │ Nominal power          p_nom      │
          │ Nominal power for limits on p in  │
          │ optimization. Ignored if          │
          │ p_nom_extendable=True.            │
          └───────────────────────────────────┘
```

- The button goes in the column's `headerEnd`, which already keeps a click from sorting
  and lets Tab and Enter reach the control (`lib/data-grid/columns.ts:162-183`). The same
  `QuestionIcon`, ghost, `icon-xs`, "About <display name>".
- It opens a `Popover` (`align="start"`, about `w-72`) with the display name as its title,
  the attribute name in mono beside it, and the description in `DescriptionText`. Escape
  and an outside click close it, and focus returns to the button.
- A header can now hold two controls, the help button and the series count. Its
  keyboard handling (`suppressHeaderKeyboardEvent`) let Tab reach only the first, then
  left the header; Tab and Shift+Tab now move between the controls in a header, and
  Shift+Tab from the first returns to the header cell.
- `columnWidth` (`grid/columns.tsx:592`) adds 24px for the button when the field has a
  description, so the title does not truncate sooner.
- `headerHint` keeps the zero-cost note as the title's native tooltip. The two do not
  merge: one is a fact about this network's data, the other about the field.
- Both grids that use `componentColumns` get it: the editable grid and an earlier
  version's read-only grid.

### 4. Loading the descriptions

The sheet and the grid read the type through `getGetFrameworkComponentTypeQueryOptions`.
`descriptions=true` is a query parameter, so it is part of the query key: a reader that
passes it and one that does not hold two cache entries and make two requests.

## Decisions for the owner

### D1. Where the grid shows a description

- **A: a `(?)` button in each header opening a popover** (above). Click and keyboard,
  matching the run dialog. Costs 24px per column and an icon in every header.
- **B: the same button, shown only while the header is hovered or holds focus.** Less
  clutter; harder to discover, and touch has no hover.
- **C: the header's native `title` tooltip.** About 5 lines; hover only, not keyboard
  reachable, and it collides with the zero-cost `headerHint`.
- **D: none in the headers; show descriptions in the column chooser instead,** under each
  field's name. Puts them where the user decides what to show, not where they edit.

**Recommendation:** A. D is a cheap addition to A later.

**Decided:** A. By @jdunkerley (in a Claude Code session, 2026-11-19).

### D2. How readers ask for descriptions

- **A: every reader in `components/` passes `descriptions=true`,** through one
  `componentTypeQueryOptions(framework, type)` wrapper in `features/components`, so the
  grid, the sheet, `incoming.ts` and `delete/plan.ts` share one cache entry. Readers
  elsewhere (series, compare, expressions, constraints) stay as they are.
- **B: only the grid page and the sheet pass it.** Two entries for the same type while
  the grid page is open.
- **C: every reader passes it, app-wide.** One entry everywhere; the opt-in stops
  meaning much.

**Recommendation:** A.

**Decided:** A. By @jdunkerley (in a Claude Code session, 2026-11-19).

### D3. The markup in descriptions

- **A: format it in the frontend** (`code` and `sub`, as in section 1).
- **B: strip it in the backend** before it leaves the API, so every client gets plain text.
- **C: show it raw.**

**Recommendation:** A. The marks carry meaning (`p_nom` is an attribute the user can find
in the grid), and the API keeps the framework's text as received.

**Decided:** A. By @jdunkerley (in a Claude Code session, 2026-11-19).

## Left to later

- `frontend-next/` shows solve-option help as a hover `HelpTooltip`
  (`frontend-next/src/features/runs/help-tooltip.tsx`), not a toggled note, and its
  components page is still a placeholder. When that page is built, its field help follows
  the redesign's pattern and reuses `HelpTooltip`, not this design.
- The series sheet's description line (`series/series-sheet.tsx`), which also lost
  `field.description`, can take the same `useHelp` beside its title. Not in this change
  unless asked.
