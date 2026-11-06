# Columnar component input — design

Epic: [#1100](https://github.com/transition-zero/tz-ps-composer/issues/1100). Its sub-issues are #1110–#1113.

**Revised 2026-11-06 by @jdunkerley:** JSON import and export of components were removed, from the component import and from every data grid's Export menu, so both now take and write CSV only. A CSV cannot carry per-component series or curves, which the owner accepted, and an old JSON export no longer re-imports. The component import no longer reads a columnar object. `expandColumnar` was removed too; the Add component sheet builds each name's body directly.

## Goal and scope

Create or update several components of one type from one **columnar** description: `name` is a list, and every other attribute is either one value, applied to every name, or a list with one value per name. It reaches the user in two places:

1. **The component import (epic #1065):** a JSON file holding one such object, or several, beside today's array of objects and JSON lines.
   ```json
   {"name": ["G1","G2","G3"], "bus": "north", "carrier": ["gas","gas","coal"], "p_nom": [100,250,400], "marginal_cost": 35}
   ```
2. **The Add sheet:** it opens as today's single add, and "Add another name" turns it into a multi-add. Each field takes one value for all the names, unless its **"Separate values"** link button is used, when it takes one value per name; **"Single value"** returns it to one. The Add sheet covers **scalar fields only** (numbers, ints, bools, strings and references), because it sets no series or curves today. Series and curves stay with the import, and curve editing is #1101.

**Out of scope:**
- a columnar CSV, since a CSV is already rows;
- multi-add in Edit;
- (the columnar JSON export is in, as sub-issue 4: decision H).

Paths are under `frontend/src/features/components/` unless given in full. `IMP` is `import/` and `ADD` is `add/`.

## Why this is not trivial

- **Today's reader refuses the issue's own example.**
  - A file that does not open with `[` is read as JSON lines (`IMP/read-components.ts:71`, `:87-97`).
  - A pretty-printed `{…}` therefore fails with "Line 1 is not valid JSON." (`:95`).
- **A one-line columnar object becomes one wrong component.** `nameOf` turns a list name into text with `String(raw)` (`IMP/plan-import.ts:262-264`), so `{"name":["G1","G2"],…}` plans a single component named `G1,G2`. Nothing refuses it.
- **An array already means a series.** A JSON array on a field goes to `readSeriesArray` (`IMP/plan-import.ts:251-252`), with its length checked against the timesteps (`:159-178`). The same syntax cannot also mean "one value per name" without a rule to tell them apart.
- **Each review row has a single number,** and the review keys and shows rows by it (`IMP/read-components.ts:5-10`, `IMP/import-dialog.tsx:600-603`). An object that expands into many rows needs a label.
- **The import and the single add disagree on defaults.** The import planner drops a value equal to the default on a new component (`IMP/plan-import.ts:467-474`). The single add writes every parsed value (`ADD/add-component-sheet.tsx:258-263`). If the multi-add went through the planner, it would differ from the single add.
- **Commas are thousands separators in number fields.** `parseValue` reads `100,250,400` as 100250400 (`grid/values.ts:8-19`). Pasting several values must split on newlines or tabs, never commas.
- **The sheet holds one value per field.** It is narrow (`ADD/add-component-sheet.tsx:106`, `sm:max-w-md`), keeps one text per field (`:57`), checks a single name (`:189-190`), and raises one reference warning per field (`ADD/sheet-field.tsx:347-363`).
- **The sheet sets no series or curves,** checked on `main`:
  - A series-only field is never offered (`ADD/add-component-sheet.tsx:68-70`).
  - `parseValue` answers only a scalar (`grid/values.ts:31-73`).
  - `SheetField` renders a reference picker, a `BoolToggle` or a text input, and nothing else (`ADD/sheet-field.tsx:234-289`).

## Decisions

### A. In an import, how an array means "one value per name" rather than a series — **Decided**

**In every option, an object whose `name` is an array is columnar.** Any other object is a row, read as today.

- **A1: One level of list means one value per name.** A per-name series is a nested array (`[[…], […]]`), and a per-name curve list is `[{…}, …]`. Once that one level is removed, each name's cell is read by today's rules (`IMP/plan-import.ts:245-259`). The planner is unchanged. A series shared by every name has to be repeated, unless B2 is chosen.
- **A2: An explicit marker**, such as `{"per_component": […]}` or a `"shape": "columnar"` wrapper. It describes itself, but it is noisy to write by hand, and no other tool writes it.
- **A3: Columnar objects carry no series.** An inner array is refused. This loses one use: 50 solar plants with shared values and their own `p_max_pu` profiles.
- **A4: Tell them apart by length.** Ambiguous whenever the number of names equals the number of timesteps, and wrong without saying so.

**Recommendation:** A1.

**Decided:** A1, by @jdunkerley (2026-10-23). A columnar import does carry series, and a series is **always a nested array**: one inner array per name, each the length of the timesteps. A flat array is **always one value per name**, on any field: on a series-capable field each name gets the single value at its place, whatever the array's length. A series shared by every name is repeated for each name.

Revised by @jdunkerley (2026-10-23): this first refused a flat array only when its length equalled the timesteps, and otherwise gave each name a static value. It then refused a flat array on a series-capable field whatever its length.

Revised by @jdunkerley (2026-10-26): a flat array on a series-capable field is no longer refused; it gives each name its single value, as on a scalar field. The refusal made the columnar export split off every component whose value on a series-capable field (such as `marginal_cost`) differed, so the export was not one object.

### B. Length rules — **Decided**

- **B1:** every list's length must equal `name`'s, or the whole file is refused, naming the item and the key ("Item 2: p_nom lists 2 values for 3 names.").
- **B2:** as B1, but a list of one value applies to every name. That is handy for a shared series, but it makes a mistake easier to miss.
- **B3:** refuse only that object's rows, in the review.

**In every option:**
- an empty `name` list refuses the file;
- a name repeated within the list goes to the planner's existing duplicate rule.

**Recommendation:** B1, keeping B2 as a sub-choice in case shared series matter.


**Decided:** B1: every list's length must equal `name`'s, or the whole file is refused, naming the item and the key. Nothing is broadcast. An empty `name` list refuses the file, and a name repeated within the list goes to the planner's duplicate rule. by @jdunkerley (2026-10-23).
### C. Curves in an import — **Decided**

- **C1:** one curve object applies to every name; an array of curve objects gives one per name. `Array.isArray` tells them apart, as `readCell` already does.
- **C2:** per name only.

**Recommendation:** C1.


**Decided:** C1: one curve object applies to every name; an array of curve objects gives one per name. by @jdunkerley (2026-10-23).
### D. Several objects in one file — **Decided**

- **D1:** an array of columnar objects is allowed, and so is JSON lines of them. Columnar and row objects may also be mixed in one file.
- **D2:** as D1, but a file that mixes the two shapes is refused.
- **D3:** one top-level columnar object only.

**In every option:** text that opens with `{` is parsed whole first, then read as JSON lines if that fails.

**Recommendation:** D1.


**Decided:** D1: an array of columnar objects, JSON lines of them, and a mix with row objects are all allowed. A file that opens with `{` is parsed whole first, then read as JSON lines. by @jdunkerley (2026-10-23).
### E. Expanding into rows — **Decided**

- **E1:** expand in the reader, which gives one `FileRow` per name. Everything else then applies unchanged:
  - mapping, planning, the review, and Update / Skip / Rename;
  - references, including names the same file creates;
  - the 5,000 cap, which then counts components;
  - Undo.

  Each row gains a label: `"2.3"` means item 2, name 3. The review's Row column and the duplicate messages show the label.
- **E2:** expand in the planner. It needs more change, and the cap would count objects instead of components.

**Recommendation:** E1, with the `2.3` labels.


**Decided:** E1: expand in the reader, labelling each row `2.3` (item 2, name 3) in the review and its messages. by @jdunkerley (2026-10-23).
### F. The Add sheet's multi-add — **Decided**

**The flow and the scope (owner, 2026-10-23):**
- The sheet starts as today's single add, and "Add another name" turns it into a multi-add.
- Scalar fields only.

**F-c. Same value or one per name — Decided:** every field takes one value for all the names by default. A **"Separate values"** control on the field switches it to one value per name (a link button, per F-c-i). It shows only when there are two or more names. That leaves these sub-questions:
- **F-c-i, the layout once the box is ticked.**
  - (a) A list aligned with the names: one row per name, each the field's own control (the number input with its unit, `BoolToggle`, `ReferenceInput`). It grows down, so it fits the narrow sheet.
  - (b) A small name | value table inside the field.
  - **Recommendation:** (a).
  - **Decided:** mockup A, revised. The names stay in the input column: the Name row becomes a Names row, with each added name lined up under the first. Under each field's input, a right-aligned link button reads "Separate values", or "Single value" once the field is separate. It replaces the tick box beside the label. Mockups: https://claude.ai/artifact/5NLsFv8tPw6FEXJh3ykTx8. by @jdunkerley (2026-10-23).
- **F-c-ii, switching a field to separate values.**
  - (a) The shared value is copied into every row.
  - (b) The rows start empty.
  - **Recommendation:** (a).
  - **Decided:** (a), copy the shared value into every row. by @jdunkerley (2026-10-23).
- **F-c-iii, unticking when the rows differ.**
  - (a) Keep the first row's value without saying so.
  - (b) Ask first.
  - (c) Keep the first row's value and say so in the field's message, for example "Kept G1's value, 100." Ticking the box again restores the rows while the sheet is open.
  - **Recommendation:** (c), with no dialog.
  - **Decided:** "Single value" reverts the field to the first name's value, with no prompt. by @jdunkerley (2026-10-23).
- **F-c-iv, accessibility.**
  - The link is a button, named by its text and the field: "Separate values for P Nom", "Single value for P Nom".
  - Each row's input is named "`<field>` for `<name>`".
  - Focus stays on the button after a click.
- **F-c-v, checks per name.** A shared required field or reference is checked once. A separate one is checked on each row, and its error shows on that row. The sheet's errors are keyed by field and name, not by field alone.

**The other choices:**
- **F-a, the control for adding a name.**
  - (1) An "Add another name" text button under the name input.
  - (2) A `+` icon beside the name input.
  - (3) Pasting several lines into a name splits them into names, on newlines or tabs and never commas.
  - **Recommendation:** (1), with (3) as a shortcut.
  - **Decided:** (1), with (3) as a shortcut. by @jdunkerley (2026-10-23).
- **F-b, the names list.**
  - (1) One name input per name, each with a remove button. The new name is prefilled with the next free one. Enter in the last name adds another. Removing down to one returns to today's sheet, keeping each separate field's first value.
  - (2) A text area with one name per line.
  - **Recommendation:** (1).
  - **Decided:** (1). by @jdunkerley (2026-10-23).
- **F-d, the preview.**
  - (1) The button counts the components, "Add 3 generators to draft", with a line naming them.
  - (2) A collapsible preview table.
  - (3) No preview.
  - **Recommendation:** (1), since the rows for each name already show the values that vary.
  - **Decided:** (1), the count on the button ("Add 3 generators to draft") with a line naming them; no Review step. by @jdunkerley (2026-10-23).
- **F-e, a cap.**
  - (1) 100 names, with a hint pointing to Import for more.
  - (2) No cap.
  - **Recommendation:** (1).
  - **Decided:** (1). by @jdunkerley (2026-10-23).
- **F-f, Edit and Duplicate.**
  - **Edit:** no multi-add. Edit is about one row's identity.
  - **Duplicate:** multi-add allowed. It seeds the shared values from the source, and makes N copies.
  - **Decided:** as above. by @jdunkerley (2026-10-23).

### G. How the multi-add writes the draft — **Decided**

- **G1:** N creates in one `updateDraft`, then a toast, "Added 3 generators to your draft.", with Undo, guarded as the import's Undo is. Values are exactly as the sheet parsed them, as for a single add.
- **G2:** go through the import's planner and apply. This shares the checks, but drops values that equal the default, and Update / Skip / Rename means nothing in Add.
- **G3:** as G1, with one small expansion helper shared by the import's reader and the sheet. Both surfaces then mean the same thing by "one value or one per name".

**Recommendation:** G3.


**Decided:** G3: N creates in one `updateDraft`, with an "Added 3 generators to your draft." toast and Undo, guarded as the import's Undo is. Values are exactly as the sheet parsed them, and one expansion helper is shared with the import's reader. by @jdunkerley (2026-10-23).
### H. A columnar JSON export — **Decided**

- **H1:** a later issue.
- **H2:** a "JSON (columnar)" item in the Export menu, writing shared values once and a list where they differ. It reads back as all unchanged.
- **H3:** replace today's JSON export. This breaks the row format.

**Recommendation:** H1, with H2 as an optional last rung if wanted now.


**Decided:** H2, built now as the optional last rung (sub-issue 4): a "JSON (columnar)" Export item that writes shared values once and lists where they differ, and reads back as all unchanged. by @jdunkerley (2026-10-23).

Revised by @jdunkerley (2026-10-26): the export writes **one columnar object** for the rows shown, never an array of objects. A property with the same value on every component is written once, and any other property is a list, whatever the field. It was first built to write components that differed on a series-capable field as objects of their own, to avoid decision A's refusal; that refusal is gone.
### I. Smaller choices — **Decided**

**Decided:** all seven as recommended. by @jdunkerley (2026-10-23).

1. There is no way to leave one name's field unchanged in a per-name list, because `null` clears it. To do that, split the names into two objects.
2. The dialog's help text mentions the columnar format, with an example. There is no columnar JSON template.
3. The cap message says "components".
4. `component_type` may be shared or given per name.
5. A single add gets no new toast.
6. The 2026-10-22 import spec's decision A gets a "Revised" note.
7. A Shared pieces row in `frontend/CLAUDE.md` for the expansion helper.

## Changes by package

- **`import/` (frontend)**
  - `read-components.ts`: parse a `{` file as a whole, recognise and expand columnar objects, and check the lengths. It adds `FileRow.label` and exports the expansion helper.
  - `plan-import.ts`: messages use the labels.
  - `import-dialog.tsx`: the Row column shows the label. Help text, and "components" in the cap message.
- **`add/` (frontend)**
  - `add-component-sheet.tsx`: holds the names list, each field's mode, and texts and errors per name. It checks across names and writes N creates in one pass, with Undo.
  - `sheet-field.tsx`: "Add another name", the names list, the "Separate values" / "Single value" link button, inputs per name, and the paste spread.
- `draft/`: possibly a `createComponents` helper that writes in one pass.
- **Docs**
  - `docs/specs/2026-10-23-columnar-component-input-design.md` (new);
  - a "Revised" note in the 2026-10-22 import spec;
  - `frontend/CLAUDE.md`.
- **Backend and contract:** no change.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The issue's pretty-printed object reads as three rows. `bus` applies to all; `carrier` and `p_nom` are per name. | `readComponents` |
| A list whose length differs from `name`'s refuses the file, naming the item and the key. An empty `name` list is refused. | `readComponents` |
| A nested array per name becomes a series, a flat list per name becomes a value per name on any field, and one object becomes a curve for every name. | `readComponents` + `planImport` |
| The columnar export of Quickstart 2's four generators is one object, with lists for `name`, `bus`, `p_nom` and `marginal_cost`, and reads back as all unchanged. | `renderComponentGrid`, then `planImport` |
| An array of columnar objects reads, and so do JSON lines of them, and a mix with row objects. | `readComponents` |
| A columnar file imported on the type page adds three creates to the draft. Duplicate names are labelled `1.1 and 1.3`. | `renderComponentGrid`, then `storedDraft()` |
| The 5,000 cap counts expanded components, and Undo restores the draft. | the import dialog |
| The sheet with one name behaves exactly as today. | the existing `add-component.test.tsx` |
| "Add another name" adds a name prefilled with the next free one. Removing it returns to a single add. | `renderWithRouter` |
| Three names, with `p_nom` separate and `bus` shared, give three creates. | `storedDraft()` |
| A name already in use, or listed twice, is refused on that name's input. | the sheet's messages |
| A column pasted into the first separate input spreads down the names. `100,250,400` is never split on its commas. | `userEvent.paste` |
| Separate bool and reference fields use their own controls, named "`<field>` for `<name>`". | `getByRole` |
| "Single value" reverts the field to the first name's value, with no prompt. Undo of a multi-add restores the draft. | the sheet, then the toast |
| Edit has no "Add another name". Duplicate has it, with the source's values shared. | the sheet |

## Mockups

Interactive mockups of the Add sheet's multi-add: https://claude.ai/artifact/5NLsFv8tPw6FEXJh3ykTx8. Design A (revised) is the one decided; B and C are the alternatives not taken.
