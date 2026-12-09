# Field descriptions in the Add sheet and the component grid

## Why

The framework-pages epic removed every place a component field's description was shown
(`2026-11-02-remove-framework-pages-design.md`, decision 6), and made descriptions opt-in
on the framework reads with `?descriptions=true` (decision 8). The solve options kept
theirs. A field such as `p_nom` ("Ignored if `p_nom_extendable=True`") or `efficiency`
("required for global constraints on primary energy") now has no explanation anywhere in
the app. This brings them back in `frontend/`, in the pattern the run dialog already uses.

## The pattern to match: the run dialog's help

The run dialog showed a solve option's description behind a `?` button directly after
its label, a ghost `icon-xs` button with `QuestionIcon` named "About <label>", which
toggled a note under the control (`useHelp`, then in `runs/solve-options-fields.tsx`). A
field with no description had no button.

Help is on demand (click, not hover), stays open while the user reads, and is reachable
by keyboard. The design keeps those three properties everywhere it shows help; section 1
says why it is now a popover rather than a note.

## What the descriptions look like

PyPSA's `Generator` has 61 fields; descriptions run to a median of 76 characters and a
maximum of 286. They carry two kinds of markup: backticks around attribute names
(`` `p_nom` ``) and tildes for subscripts (`MWh~elec~`). Shown raw, both read as noise.

## The design

### 1. One help popover, in `features/forms`

**Revised (2026-11-19):** the sheet and the run dialog first kept the run dialog's
toggled note, with a popover only in the grid's headers. On seeing them side by side
the owner chose the popover everywhere, so one field's help looks the same in all three
places. `useHelp` and its note go.

`HelpPopover` in `features/forms/help.tsx`, beside `field-message`, is the `?` button
(ghost, `icon-xs`, `QuestionIcon`, "About <label>") and the popover it opens: the label
as its title, the attribute or option name in mono beside it where there is one, and the
description through `DescriptionText`, which turns `` `x` `` into `<code>` and `~x~`
into `<sub>`. It renders nothing for a missing or empty description. The run dialog's
solve options, its Method select, the Add sheet and the grid's headers all use it.

### 2. The Add sheet

`SheetRow` (`add/sheet-field.tsx`) takes `help` again, the field's `HelpPopover`:

```
 Nominal power *  (?)  p_nom · MW
 ┌──────────────────────────────┐   ┌─────────────────────────────────┐
 │ 100                        MW│   │ Nominal power            p_nom  │
 └──────────────────────────────┘   │ Nominal power for limits on p   │
                                    │ in optimization. Ignored if     │
                                    │ p_nom_extendable=True.          │
                                    └─────────────────────────────────┘
```

- The button sits between the label (and its `*`) and the muted `attribute · hint` text,
  as it sits after the label in the run dialog. It keeps the sheet's rows as tight as
  before.
- With separate values there is one button for the field, not one per name.
- A field held as a series, and a series-only field, keep the button.
- Error and warning stay in `FieldControl` and the accessible description as now.

### 3. The grid's column headers

The same `HelpPopover`, in the column's header.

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
  `field.description`, can take the same `HelpPopover` beside its title. Not in this change
  unless asked.
