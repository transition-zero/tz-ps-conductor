# Components tab: browse and edit a network's components in a draft (frontend-next)

Epic: #2396. Its `## Decisions` section holds the settled decisions this design cites.

## Goal and scope

In `frontend-next/`, a network's **Components** tab (`/projects/$project/networks/$name/components[/$type]`) stops being a placeholder. A modeller browses every component type of a network in a grid, edits it into a draft, and saves the draft as a new version:

- a **type list** on the left, in sections (Nodes, Branches, Supply and demand, Storage, Network for PyPSA), each type with its count and its draft edits;
- a **grid** per type: columns from the field descriptions under their group bands, filter, sort, a column chooser, CSV export, output columns once there are results, and statistic columns;
- **editing** as `frontend/` does it: inline edit, revert, a cell range (copy, paste, clear, fill down, set cells, tick), Add, Duplicate, Edit, Delete with what refers to it, and Import CSV;
- the **draft**, ported from `frontend/`: edits collect in a draft held in the browser, shown in the header, saved with Save version or Save and solve, discarded, undone, and moved to the latest version when the network moved on;
- an **earlier version** read-only, and `?only=` from History read back.

What the grid does is `frontend/`'s. How it looks is the design's. The prototype's grid goes further than `frontend/` (group rows, formula bar, fill handle, saved views, the inspector…); that is a **later full-grid epic**. **Series** loading and editing is another later epic.

The design is the design prototype (tag `handover-2026-11-05`, settings `design-settings/latest.json`), its Components page (`/n/:network/components/:type`, `src/App.tsx:34-35`):

- `src/pages/net/ComponentsPage.tsx`: the page, the table card's toolbar (the type and its count, Filter rows, Columns, Export, the Add split button; Group and Full view are the full grid's), the list's hide button, the `?only=` chip (`:413-417`, `:1070-1077`) and the empty table;
- `src/pages/net/ComponentNav.tsx`: the type list, its search, sections (`:17-24`), counts and draft counts (`:61-63`), and the Advanced fields link (`:186-191`);
- `src/pages/net/GridTable.tsx`: the grid's look (`sb:table-look` = `grid`, `src/lib/style-lab.ts:537`), column-group bands (`:604`, `:615`), header tools on hover (`:637`), output columns (D1021);
- `src/pages/net/ExtraTable.tsx:31-35`: a type with no rows;
- `src/shell/DraftUi.tsx`: the draft in the header (`sb:draft-placement` = `header`, `style-lab.ts:1556`; `DraftHeaderControls`, `:486-506`), the Draft behind band (`:418-438`), the Save sheet as a summary modal (D473, `style-lab.ts:1400`), Discard and Move changes;
- `src/shell/VersionControl.tsx`: "v7 · Draft · 3 changes" in the version chip;
- `src/shell/NetworkLayout.tsx:431-481`: Save and solve in the Solve slot while a draft is open, with Save version and Save and solve in its menu;
- `src/pages/net/ImportWizard.tsx`, `ImportPreview.tsx`: the Import dialog.

**Not the design here** (prototype-only, for the full-grid epic): group rows with totals and the mix bar, folding and dragging column groups, column drag, the formula bar and quick ±10%, the fill handle, saved views and the Essentials / Advanced / All presets, filter chips and the histogram filter, the sticky inspector, creating a bus or carrier from a picker, the edited-only banner, attribute search in the type list, Full view, and the toolbar's squeeze levels. **Removed from the design:** JSON export and series sparklines.

Read it for behaviour; nothing is ported from it. `frontend/src/features/components/` is the reference implementation:

- `component-type-grid-page.tsx`, `components-layout.tsx`, `grid/` (columns, editors, chooser, bulk edit, set cells, output values, results switch, statistic columns): the grid;
- `draft/` (store, record, rebase, batch problems), `draft-bar.tsx`, `undo-history.tsx`, `save/`, `rebase/`, `discard-draft-dialog.tsx`: the draft;
- `add/`, `delete/`, `import/`, `results-banner.tsx`, `reference-command.tsx`, `bool-toggle.tsx`;
- `frontend/src/lib/data-grid/` (`use-cell-range.ts`, `clipboard.ts`, `paste.ts`, `editor.tsx`, `header.tsx`): the grid wrapper.

`frontend-next/` already has: placeholders at `routes/_shell/projects/$project/networks/$name/components/{index,$type}.tsx` and the `versions/$version/components/` pair; `componentTypeLink` and `readComponentTypeSearch` (`features/shell/tab-links.ts:57-82`), used by Overview, the constraints card and History's compare; `DataGrid` (`components/data-grid/`); `SelectionBar` (`components/selection-bar.tsx`); `use-read-only-version.ts`; and `RunControls` (`features/runs/run-controls.tsx`).

**Out of scope:**
- **Series:** loading, editing, the series sheet, Add series, the cost calculator (it reads series and weightings), and series rows in Move changes. A cell that holds a series reads "Series · N steps" and does nothing (decision 12).
- **The full grid:** everything listed above as prototype-only.
- **Review changes** (the draft against Current in History) and History's draft row: a follow-on (decision 8).
- **Paging** the component list.

## Renaming from the name cell

The owner put renaming from the name cell into #2400 part 3 ([#2396, comment](https://github.com/transition-zero/tz-ps-composer/issues/2396#issuecomment-7049175006)). Enter or a double-click on a name opens a text editor, and the new name is a drafted change to `name`:

- **A reference follows it.** A reference to the old name in another draft entry takes the new name, and a Revert of the name takes it back. The server rewrites saved components when the draft is saved.
- **The grid shows a saved reference under the new name** (the owner's decision, 23 Nov). Before the save, a saved component's reference to a component the draft renames shows the new name with the changed-cell mark, so the user sees what the rename reaches. It shows what the server's cascade (`list_referrers`) will write at the save: only a field the draft does not set, as a field of an update's patch is the draft's own value; only a field whose reference can name the renamed component's type; and a typed reference only where its saved row's type field names that type, as the cascade follows the saved row. A row the draft deletes stays as saved. It is display only: no draft entry holds it, the draft's count leaves it out, and the cell has no Revert of its own. A Revert or Undo of the rename puts the old name back.
- **A typed reference on a retyped row is held in the draft.** A typed reference is a field whose target type a sibling field holds, as a Shape's `idx` names a component of the type its `component` holds. The server's rename cascade follows one only where the saved row names the renamed component under its saved type (`list_referrers`), so on a row the draft gives another type the draft states the reference itself. The owner chose this rule over per-reference pins on 21 Nov:
  1. **Explicit carry.** While the row's type field differs from its saved value, compared as the backend matches types (case and surrounding spaces alone are no change), each typed reference the saved row sets is in the patch, even where its text is the saved text: on a retyped row the same text names another component. It is never a no-op there, and never left to the cascade.
  2. **Draft renames.** The draft's own rename rewrites a held typed reference only where it names the renamed component of the row's current type, as it rewrites any reference. A reference held after the rename names what its text says.
  3. **Type back to saved.** When the type field returns to its saved type, by Revert, Undo or an edit, a held typed reference equal to its saved text leaves the patch, and the cascade governs it again, unless the draft renames a component of that type to that text: the text then names that component, and the reference stays so that a Revert of the name takes it along. One that differs stays, as the user's value.
  4. **Edits and Revert** of a typed reference work as for any field, and rule 1 applies after, as it does after an edit or Revert of any other field of the row, its name included. A held reference at its saved text shows as changed but offers no Revert, which would only hold it again.

  #2401 must order the batch so that the cascade runs over the saved rows and the update's held value lands after it: name-only operations first, then every other patch under the new names (part 3's Needs decision 5). The cases, for saved Shapes S-line `{component: Line, idx: L1}` and S-bus `{component: Bus, idx: Z1}`:

  | Case | The draft | The saved batch ends with |
  | --- | --- | --- |
  | Retype S-line to Bus | S-line `{component: Bus, idx: L1}` | S-line on Bus L1 |
  | Then rename saved Line L1 to L7 | S-line unchanged: it names a Bus | the cascade moves S-line's saved row to L7, then the update sets Bus L1 |
  | Retype S-line to Bus with a created Bus L1, then rename the create to Z9, then to Z10 | `idx: Z9`, then `idx: Z10` | S-line on the created Bus Z10; the server never cascades a create |
  | Row 3's first rename, with a created Link Z9 too, then rename Link Z9 to Z5 | S-line unchanged: it names a Bus | S-line on Bus Z9 |
  | Row 3's first rename, with a created Link Z9 too, then retype S-line to Link | `{component: Link, idx: Z9}`: the held text stays | S-line on Link Z9 |
  | Revert of the type | `idx: L1` leaves with the type | S-line as saved |
  | Revert of the type, then rename Line L1 to L7 | nothing for S-line | the cascade moves S-line to L7, as the grid shows, marked |
  | Rename the created Bus L1 to Z9, then Revert of the type | `{idx: Z9}`, the user's value | S-line on Line Z9 |
  | A Shape saved on Bus Z9, which no saved bus holds, drafts `idx: Z3`, Bus Z3 is renamed to Z9, the Shape is retyped to Line, then Revert of the type | `{idx: Z9}`, which the rename put there | the Shape on the renamed Bus Z9; a Revert of the name gives it `idx: Z3` again |
  | Edit of the idx to L2, on the retyped row | `idx: L2` | S-line on Bus L2 |
  | Edit of the idx back to L1, on the retyped row | `idx: L1`, held | S-line on Bus L1 |
  | Edit of the idx on a row of its saved type, then back to L1 | `idx` leaves, as any field's saved value | S-line as saved |
  | Revert of the idx, on the retyped row | `idx: L1`, held | S-line on Bus L1 |
  | Rename saved Bus Z3 to Z9, then retype a Shape `{Line, Z3}` to Bus | `{component: Bus, idx: Z3}`: the earlier rename does not reach back | that Shape on Bus Z3, which the rename gave up, as the grid shows: its saved row names a Line, so the rename does not reach it |
  | Case-only change of S-bus's type, `Bus` to `bus` | `{component: bus}`, no idx: not a retype | the cascade governs S-bus's idx |
  | Then rename an unrelated Bus Z3 | the rename writes at once, reading no saved row | Z3 renamed; S-bus untouched |
  | Edits and Reverts while the framework's types are read | the carry needs no types, so it applies at once; a rename still waits for the types | as the rows above |
  | A draft whose base is older than the version shown | the held value and its `before` come from the saved row the grid shows, as every edit's `before` does; Move changes (#2402) checks a moved base | as the rows above |
  | A record `frontend/` wrote, retyped with no idx held | nothing to rewrite: the cascade governs it, and the next edit or Revert of the row, of its name too, holds it | the cascade's result, which the grid shows |

  The rename reads a referrer's saved row, at the draft's base version, only for a drafted update that holds a typed reference without its type field, as S-bus `{idx: Z3}` does: the saved row then gives the type.
- **A rename waits only on what the draft makes it need.** The page reads each referring type's description when it opens on the current version, never on an earlier one, which renames nothing. A rename waits on that read only where a draft entry holds the old name in that type's referring field, so a rename no entry refers to writes at once, even while the read is slow.
- **A rename that waits on that read applies only to the draft it began on:** the same base, not discarded or replaced since, in any tab, and the component still under the name its cell showed, so a waiting rename or name Revert never overwrites another tab's rename. An edit that empties the draft, an Undo among them, does not replace it in the tab that made it; a Discard, here or in another tab, or another tab's new draft does. One whose component already holds the name it aimed for, as another tab's same rename or Revert leaves it, settles quietly. Otherwise it is refused with its reason; when only the rows or descriptions it needs changed, it reads them again once, but not after an Undo has taken it out, nor once a panel's Apply has answered a write the browser refused: a later write that finds them changed refuses it, with its toast. Closing or reloading the page asks first while it waits; moving elsewhere in the app does not, and the rename goes on there, applying or refused as above. An emptied draft stays the same draft only in the tab that emptied it: the stored record keeps `frontend/`'s format (the epic's decision 5), where an empty draft is no record at all, so another tab reads it as discarded and refuses a rename waiting there, safely, with its toast.
  - **Its toast mentions saving** (the owner's decision, 23 Nov): "The draft was saved, discarded or replaced while the components that name it were read.", since a Save that clears the draft refuses a rename still waiting with it.
- **Renaming waits for the framework's types;** other edits and a field's Revert do not.
- **A row the draft creates carries an optional `id`** (the owner's decision, [#2396, comment](https://github.com/transition-zero/tz-ps-composer/issues/2396#issuecomment-7063792626)): a random UUID that `createEntry` gives it and every rename keeps. `frontend/` ignores the field, and a create it wrote has none.
  - **The draft store matches a create by its `id`** wherever both sides carry one, and otherwise by its name, as before. So a created component's series follow it through renames across writes and reloads, and a whole-draft write replayed over another tab's rename of the same create keeps one create, under this tab's name.
  - **A rename that waits on a read applies only to the create of that `id`.** Another tab's rename of it, even one that gives its old name to another create, refuses the rename with its toast, and one that takes the create away drops it quietly. A create with no `id` keeps the earlier rule: a count of this tab's own renames of the row, and the name the last one gave it, so a second rename to that name settles quietly.

**Design change** (the owner's decision, 21 Nov, [#2396, comment](https://github.com/transition-zero/tz-ps-composer/issues/2396#issuecomment-7063792626)): the design has no inline rename: double-clicking its name cell opens the inspector, which is the full-grid epic's. Renaming from the name cell is accepted, and a renamed name takes the changed-cell pattern.

**Decided** (the owner, 23 Nov, [#2426, Decisions, Part 3](https://github.com/transition-zero/tz-ps-conductor/pull/2426), items 2 and 3, raised in [#2429](https://github.com/transition-zero/tz-ps-conductor/pull/2429)):

1. The name rules are `frontend/`'s component rules: not empty, not `.` or `..`, and not a name in use, which includes a saved name another rename gave up, until the save.
2. A reference whose target types the framework does not list opens the text editor, as `frontend/` does.

**Move changes' rename choices** (the owner's decision, 23 Nov, [#2433, Needs decision, item 14](https://github.com/transition-zero/tz-ps-conductor/pull/2433)): when a drafted rename lands on a name the new version holds, Move changes offers three choices: Keep the old name, Use the next free name, and Drop. A created row whose name the new version holds is offered two: Use the next free name, and Drop (owner's decision, 23 Nov, [#2433, Needs decision, item 17](https://github.com/transition-zero/tz-ps-conductor/pull/2433)); the create is moved under the free name, and the draft's references to it follow. The free name is `frontend/`'s `nextFreeName`: the taken name with the next number after any that the new version or the draft uses, or another row's free name claims ("south 2" beside `south`). References follow the free name as they follow a rename. Keep the old name and Drop take them back to the old name only for a rename whose source the new version still holds, and Move changes applies all the choices together, so each such reference ends on the component it named at the draft's base, also where the renames chain (the draft renames B to C, then A to B). Dropping a create has no old name to restore, and dropping a rename whose source the new version removed cannot restore that source: a reference to the name then names the new version's component of that name, or nothing, and Move changes says which.

**Where an added row shows** (the owner's decision, 24 Nov, [#2441, Needs decision 1](https://github.com/transition-zero/tz-ps-conductor/pull/2441)): a component added in the draft shows at the foot of the Components grid, as the design draws it, after the saved rows and in the order added, and Add a row scrolls the grid to it and focuses its name. (The design's entry bar under the grid is #2475.)

## Deleting

Decision 16, as #2405 builds it:

- **What starts a delete.** The selection bar's Delete takes the ticked rows shown; the range menu's "Delete N <type>" takes the ticked rows shown, or else the rows the range covers; a row's ⋯ menu on its name cell takes that row. A row the draft already deletes is left out. Delete waits for the type list, which says what can refer to a component, and is off while a delete's reads are under way.
- **The cascade is the server's, over the draft.** Save sends every update and create before the deletes, and the server's cascade follows required references only (`list_dependents`). So the plan reads `components:referrers` for one saved row of each type it deletes, at the draft's base, then the rows of each type whose required reference can name a component it takes, with the draft's updates, renames and creates on them, and follows required references through those. A saved row the draft points at the target is taken; one it points elsewhere is not.
- **A referrer keeps its draft entry, which Save does not always send.** The draft keeps a saved referrer's update and a create a cascade takes alike, so a Restore brings either back as it was, a rename included. Save sends the saved referrer's update before the delete, and the server's cascade takes the row. A create a cascade takes is struck as a saved row is, but Save leaves it out of the batch, asks nothing of its fields and does not wait on its type, since the server's cascade would take it. A struck row shows the draft's values, its name among them, so a filter finds it. The exception is a saved row deleted as a root of its own because a cascade reaches it only through a create it strikes: its delete drops its draft entry, so Restore brings it back with its saved values, and Undo brings back the entry.
- **A component already deleted** is still among a new cascade's referrers, so a Restore of the other delete leaves it deleted; the dialog does not list it again.
- **Deleting a create.** It leaves the draft and draws no struck row; its series go with it. A delete that removes only creates, the chosen ones and those that require them, and leaves nothing naming nothing, asks nothing. A delete of creates alone reads no saved rows, since only the draft can name a create, unless the draft points a saved row at one or patches a typed reference, its value or its type field; it then reads them, and says so. A create that requires it leaves too; a saved row that requires it is deleted as a root of its own, unless another delete already takes that row without passing through a create this one removes: then only the row's end that names the create goes back to its saved value, so the batch deletes it once and a Restore finds it whole. Every cascade, new and held, is found over the rows as those reverts leave them: a delete the draft already holds takes a row whose end went back to its component, and only what the plan newly ties to it, never a row an earlier edit pointed back at it, unless the delete takes that row itself.
- **The batch never deletes a row the server's cascade removed earlier in it.** So a saved root that a held delete's cascade takes, once the root's own edits go, joins that delete, with the root's own cascade found under both its names; whether an earlier edit or this plan put it there. Nothing is removed at Save that the dialog did not list: a held delete that took nothing and now takes a row this plan ties to it turns its cascade on, so it then lists and holds every row naming its component, each with the component it refers to. Every saved root the plan takes loses its own edits, as the plan's cascades assumed: a chosen one, whether its own delete goes or a held delete or another chosen root's cascade takes it, and a row promoted to a delete of its own. A row only a cascade takes keeps its entry, as above. A delete drops the root's own edits, so a row the draft had moved off a deleted component is back on it at Save, and the server's cascade, run in the batch's order, would remove it before its own delete, which the server would then refuse. A held delete whose root an earlier delete of the batch now removes joins that delete. A row the dialog lists is held by every delete whose cascade could remove it once the others are restored, not only the one that removes it first, so a Restore of it takes each back and Save then leaves it. A saved row a cascade reaches only through a create it strikes, which the batch leaves out, is deleted as a root of its own, its own edits gone, so Save sends nothing that names the create. This holds even when another delete also takes the row, a held one its saved values tie it to among them, which it is then not folded into: its own delete is then sent before every other one, so no cascade removes the row first, and a Restore of that other delete leaves it deleted. That delete names the roots of the deletes that reached it, and a Restore takes it back once none of them is deleted, as Undo would.
- **A reference that does not require a deleted component,** in the saved rows or the draft, is listed as "will name nothing" and kept. A typed reference is read through the row's type as the draft leaves it.
- **A renamed root** is deleted under its saved name; the rename is taken back first, with its references, so a Restore finds them naming it. Its other edits go.
- **Each confirm plans again** over the draft as it then stands, so a row a draft change took away while the reads ran is left out. It first reads any type that plan reaches and the reads did not, and the rename scope of any root renamed since. A draft that moved to another version meanwhile, or rows shown that the network has moved past, as when an edit is off, takes no delete, with "The draft moved to another version while the delete was read. Delete again.", or "The network moved to another version while the delete was read. Delete again." when only the network moved. A dialog whose rows a draft change all took away closes. When the plan after those reads holds a row to remove or a field left naming nothing that the dialog did not list, as an edit made while the reads ran can add one, the dialog opens again listing it, and waits for another confirm. While the reads run, Delete is off and a toast says "Reading what refers to X…"; a read that leaving the page made stale opens none.
- **A live row whose required reference names a component the draft deletes,** as an edit, fill, paste or Revert can leave one after the delete, is marked on the cell ("X is deleted in your draft."), a port member such as a Link's `bus2` among them. Save lists each draft entry whose create or update writes such a reference, and waits; an update's typed reference is read through the saved row's type field when the patch leaves it out, and checked when the patch changes only that type field. Save reads the saved rows only of a type whose update writes a typed required reference or its type field, and waits, with Try again, while those cannot be read. It waits on the type list too while the draft deletes something and writes a type with a required reference, since the check finds each referenced type through it; one that cannot be read says "The components the draft changes could not be read.", with Try again. A reference that holds one only at its saved value, as a Revert leaves it, is not checked: Save lists an entry only for a reference its create or update writes, so a row whose other fields stay edited keeps its entry but not that reference. Only the grid marks it, and Save leaves it to the server.
- **Focus.** The dialog opens on Cancel. Once a confirmed delete is written, focus goes to the name of the first deleted row the grid still shows, else to the grid while it shows any row, else to Add; a confirm whose reads failed does the same. A cancel returns it to the control that started the delete while it is there and enabled, else as after a confirm.
- **A deleted row** stays at half opacity with its name struck through, and is neither counted, in the heading or the selection bar, nor exported. Its ⋯ menu holds Restore row, which takes back every delete that takes it. Shift+F10 or the menu key on a row's name cell opens that menu, and closing it from the keyboard hands focus back to the cell. A delete clears the ticks.
- One delete, or one Restore, is one draft change for Undo. A delete that empties the draft keeps its Undo step and the earlier ones, so a removed create comes back with its body and series; any other edit that empties the draft clears the history. A delete that a draft change left with nothing to remove writes nothing and adds no Undo step.
- The dialog says "Undo or Discard brings it back." (or "them") only when every row it lists is saved; when it lists a row the draft adds, which Discard would not bring back, it says "Undo brings it back."

**Needs decision** (taken by #2405, reversible):

1. The ⋯ button is out of the tab order: focus coming back to the name cell would otherwise land on it, and Enter open it in place of the name's editor. Shift+F10 or the menu key on the name cell opens it instead, so Restore is reachable from the keyboard. Not taken: a "Restore N <type>" item in the range menu.
2. A create is removed at once, with no struck row, as in `frontend/`.
3. Restore of a cascaded referrer takes back every delete that takes it, and so their roots and everything else they take.
4. A reference that does not require a deleted component is listed and kept.
5. Export selected skips deleted rows, and the selection bar does not count them.
6. Delete waits for the type list.
7. A saved row a Revert points back at a deleted component is marked in its grid but does not stop Save; the server's cascade takes it, or refuses the delete. Not taken: keeping the reverted field in the draft so Save lists it, which would make Revert leave a change behind.
8. A saved row a held delete would take first, once its own edits go, is folded into that delete: Restore of the row then takes back that delete too. Not taken: an explicit delete ordered before the held one, which a Restore of the row would leave pointing at the deleted component. The exception is a row deleted on its own because a cascade reached it only through a create it strikes: its delete is sent first, so a Restore of the held delete leaves it deleted.
9. Undesigned text: "Couldn't read what refers to X." (or "these components"), "Reading what refers to X…", "X is deleted in your draft.", "The draft moved to another version while the delete was read. Delete again." and its "The network moved…" form, "X Y's attr will name nothing.", "Undo brings it back." (or "them"), and "Added in your draft" in the dialog's list.

## Adding and editing in the panel

Add, Duplicate and Edit open the **shared component panel**, the one panel that the map's inspector also is (see `2026-11-23-shared-component-panel-design.md`). The panel has three modes:
- **view**: every field is read-only. The map's inspector uses it.
- **add**: a new component. Duplicate is add with the values filled in from a row.
- **edit**: a row's own values.

The panel's body is the same in every mode. In add and edit mode it has the same header, close button, fields and controls as in view mode, and Apply to draft or Add to draft as its button. The Components tab shows it as a card beside the grid.

**Grouping** is the same in every mode:
1. A **Required** section, with every required field.
2. The parameter groups, each with its usual fields.
3. A "Show all N fields" link, which shows every field.

A field is **usual** when it has a default rank, holds a value or a series, is a port member, or is a shown column of the grid.

**Controls:**
- A number or text field is an input with its unit. In add and edit mode its placeholder is the framework default.
- A true/false field is a switch. A field that is not required also has a "Reset to default (…)" link while it holds a value. A required field shows the default position with "Not set" until the user touches it.
- A series or curve is not edited in the panel. It shows as a note.

**Several names** (add mode only):
- The panel starts with one "Name" input, with the next free name filled in.
- "Add another name" puts a new name after the last one. Enter in a name input puts a new name after that one, and does not submit the form.
- The new name counts on from the name above, past names already in use: G1 gives G2, and G09 gives G10.
- The new name copies the separate values of the name above.
- With two or more names, the label reads "Names". Each name has an × button, "Remove name N".
- Removing down to one name returns the single form. That name keeps its values.
- Pasting text with newlines or tabs into a name input replaces it with one name per line. A comma never splits names.
- The limit is 100 names. Past it, a note asks the user to split the names into smaller lists.
- Each name is checked on its own. A name listed twice shows an error.
- Edit mode has one Name input.

**Separate values** (add mode, two or more names):
- Each field row has a "Separate values" link. It reads "Single value" while the field is separate.
- A field that the Duplicate source holds as a series has no link.
- Switching to separate copies the shared value to every name. Switching back takes the first name's value.
- A separate field shows one line per name: the name, then its input.
- Each cell is checked on its own, and an error shows on that cell.

**Submit:**
- The button reads "Add N {other} to draft", for example "Add 3 generators to draft".
- Above it, a line lists the names: "Adds G1, G2 and G3." With more than five names, it lists the first four and "N more".
- The panel sends one body per name in one add. The add is one write and one Undo step.
- An Apply that empties the draft keeps its Undo step and the earlier ones, so its Undo puts back what the draft held. Any other edit that empties the draft clears the history.

The panel has view, add and edit modes, with separate values for each name. The map's inspector is the same panel: view mode, and edit mode on the latest version (see `2026-11-23-shared-component-panel-design.md`).

## Screenshots

From the design prototype, 1440×900, settings applied (network `gb-zonal-2019`).

| Design | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/components-light.png?raw=true" alt="Design: Components, Generators, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/components-dark.png?raw=true" alt="Design: the same, dark" width="420"> |
| Generators: the type list in sections, the table card's toolbar (type, Filter rows, Group, Columns, Export, Full view, Add generator), group bands over attribute-name headers with units. Group and Full view are the full grid's. | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/components-draft.png?raw=true" alt="Design: a draft" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/save-dialog.png?raw=true" alt="Design: Save a new version" width="420"> |
| One edit: "V6 · Draft · 1 change" in the chip, Discard and Save and solve in the tab row, an amber 1 on Generators. | ⌘S: Save a new version: Title, the change count, + Add description, Keep editing, Save v7. Review changes is a follow-on (decision 8). |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/add-menu.png?raw=true" alt="Design: the Add menu" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/import.png?raw=true" alt="Design: Import generators" width="420"> |
| The Add split's menu: Add a row, Add in the inspector…, Import CSV… (decision 15 renames the second). | Import generators: the file, what it adds and changes, warnings, a preview, Import 2 generators. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/type-list-all.png?raw=true" alt="Design: all types" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/empty-type.png?raw=true" alt="Design: an empty type" width="420"> |
| Advanced fields: every type, standard-type tables under their parent. | Stores, empty: the header row and Add a row. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/design/earlier-version.png?raw=true" alt="Design: an earlier version" width="420"> | |
| V5 · Read-only, with Restore this version…. | |

Composer's mockups, with this epic's decisions drawn. They show what each state holds; where their look differs from the design (column labels, the toolbar, the dialogs' buttons), the design wins.

| Mockups | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/main.png?raw=true" alt="Mockup: a draft" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/results.png?raw=true" alt="Mockup: results" width="420"> |
| A draft of 3 changes; series cells read "Series · 24 steps". | Results on: outputs beside their inputs, the "Results are for v7" banner. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/older.png?raw=true" alt="Mockup: an earlier version" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/stale.png?raw=true" alt="Mockup: a draft behind the latest version" width="420"> |
| An earlier version: no writes; Export stays. | A draft behind the latest version: the band, and Move changes to v8 listing each change. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/add.png?raw=true" alt="Mockup: Add" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/range.png?raw=true" alt="Mockup: a cell range" width="420"> |
| Add in a panel: many names, required fields. | A cell range, its menu and the selection bar. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/delete.png?raw=true" alt="Mockup: Delete" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/only.png?raw=true" alt="Mockup: ?only= and an empty type" width="420"> |
| Delete a bus and the four components that refer to it. | `?only=` from History, and an empty type. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/states.png?raw=true" alt="Mockup: loading and failed" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/calliope.png?raw=true" alt="Mockup: Calliope" width="420"> |
| Loading, and a read that failed. | A Calliope network's sections. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-components-tab/mockups/stats.png?raw=true" alt="Mockup: statistics" width="420"> | |
| Statistic columns, picked in Columns. | |

## Why this is not trivial

- **`frontend-next/` has no drafts.** Its one write is a guarded `updateNetwork` with If-Match (`features/networks/use-guarded-edit.ts:16-30`). `frontend/`'s draft is about 2,000 lines: an IndexedDB store (`draft/store.ts:24`, database `conductor`), a record with a component part and a series part (`draft/record.ts`), rebase (`draft/rebase.ts`, `rebase/`), and refusal mapping (`draft/batch-problem.ts`). The series part must survive the port untouched, so the series epic adds screens, not a new record format. The one addition is that the stored axis fingerprint gains an optional `digest` of every label, which Move changes needs to check the axis when the base version is gone.
- **The draft is network-wide, not a Components feature.** Its controls sit in the header on every network tab (`DraftUi.tsx:486-506`), and Solve changes while a draft is open (`NetworkLayout.tsx:431`). `RunControls` (`run-controls.tsx:42-58`) and the version chip in `crumbs.tsx` both change.
- **The API has no section for a type.** `ComponentTypeDisplay` carries `glyph`, `rank` and `visibility` only (`backend/libs/tz_ps_models/src/tz_ps_models/component.py:966-971`); the prototype's sections are hard-coded for PyPSA (`ComponentNav.tsx:17-24`). Both frameworks' registries keep the display by hand (`tz_ps_pypsa/registry/type_display.py`, `tz_ps_calliope/registry/type_display.py`).
- **`?only=` is lost today.** `readComponentTypeSearch` keeps only a string (`tab-links.ts:78-82`), so a hand-typed `?only=1e3` or `?only=true`, which the router parses to a number or a boolean, is dropped. History's spec hands this to this epic (`docs/specs/2026-11-19-network-history-design.md`, Out of scope).
- **`DataGrid` is a thin port.** It lacks the quick filter, CSV export, editors, the cell API, paste and the cell range (`components/data-grid/edition.ts:23-46` against `frontend/src/lib/data-grid/edition.ts:37-53`; `frontend/src/lib/data-grid/data-grid.tsx` is 761 lines, `use-cell-range.ts` 503).
- **No shadcn sheet, checkbox, command or context menu** in `src/ui` yet; the first rung to need each adds it.

**Two tabs.** The desktop app has one window, so one tab edits a draft at a time. The store still keeps another tab's write in ordinary use: one tab writes, then another. Simultaneous conflicting edits in two tabs, such as two renames onto one name or a failed write in between, are handled only so far as each name holds one entry; anything further waits for the web build to need it.

## Changes by package

- `backend/libs/tz_ps_models`: `ComponentTypeDisplay.section` (a slug and its order) and `ComponentTypeDisplay.parent` (the `url_token` of the type it is listed under, or null), carried through `tz_ps_http` schemas; both registries fill them (decision 3), and carriers and global constraints become `always` (decision 4). A framework that gives no display, or no section, lists the type under section `other` at rank 0. PyPSA's SubNetwork has no type to list under Network: it has only output fields, and the model generator skips a type with no inputs, so decision 3's "sub-networks" is absent.
- `contracts/openapi`: the new field. `frontend-sdk`: regenerated.
- `frontend-next/src/routes/_shell/projects/$project/networks/$name/components/` and `versions/$version/components/`: the index redirect, the `$type` routes, loaders.
- `frontend-next/src/features/components/` (new): the page, type list, toolbar, columns, editors, results, statistics, add, delete, import, export.
- `frontend-next/src/features/drafts/` (new): the draft store, record, rebase, undo, the header controls, the Save, Discard and Move your changes dialogs, the Draft behind band.
  - **Renaming a network or project moves its draft** (the owner's decision, 23 Nov), as `frontend/`'s `moveDraft` does (`features/networks/move-drafts.ts`): the Overview rename, the networks menu's Rename… and a project rename, which moves the draft of each of its networks. A draft the new name already holds is kept, and the old name's then stays where it is; the old name's is deleted only as this tab read it, so another tab's later edit there stays too. A draft left under the old name, kept or one the browser will not move, is reported in a toast that names the old name: after a project rename, one for each such network. Unlike `frontend/`, the moved draft keeps its base version and is not moved onto the rename's version, so the rename, which writes a version, leaves it behind the latest version, as the epic's decision 10 says. Undo's history stays behind: its steps are edits of the old name's draft.
- `frontend-next/src/features/shell/`: the version chip's draft state (`crumbs.tsx`), `tab-links.ts` (`only` as a list, kept as typed).
- `frontend-next/src/features/runs/run-controls.tsx`: Save and solve while a draft is open.
- `frontend-next/src/components/data-grid/`: the props, modules and locale text the grid needs (quick filter, export, editors, cell API, paste, the cell range).
- `frontend-next/src/ui/`: shadcn `sheet`, `checkbox`, `context-menu`, `command` as each rung first needs them.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Each type declares a section and the list groups by it | backend: `GET /frameworks/{f}/component-types` returns `display.section` and `display.parent` (the `url_token` it is listed under, or null) for every type of both frameworks; a framework with no display gives section `other` at rank 0 |
| `/components` lands on the first type the network holds | `renderWithRouter` at `/components`, assert the URL and heading |
| Columns follow `default_rank`, the chooser adds and removes them | render the `$type` page with MSW field descriptions; toggle a column |
| `?only=a&only=b` filters to two rows; `?only=1e3` keeps `1e3` | render with those URLs; assert rows and the chip; ✕ clears the URL |
| A series cell reads "Series · N steps" and cannot be edited | render a row holding a series; double-click; no editor |
| An edit lands in the draft, survives a reload, and shows in the chip and the list | edit a cell, remount, assert the draft count and the cell mark |
| Save version sends one batch and clears the draft | MSW asserts the `components:batch` body; the chip returns to vN+1 |
| Solve with a draft opens Save and solve | click Solve with a draft; the dialog offers the solve options |
| A refused save lists the refusal with Go to cell | MSW returns a problem for one change; Go to cell focuses it |
| A draft falls behind when the network moves on; Move changes replays it | bump the network's version; the band shows; Move changes sends the rebased batch |
| Copy, paste, clear and fill down write the draft; Undo takes back a bulk edit | drive the range with the keyboard; assert the cells and one Undo |
| Add remembers the last way used | add by panel, remount, the main click opens the panel |
| Delete lists referrers and deletes them | MSW `components:referrers`; confirm; the draft holds every delete |
| Import plans adds, changes and refusals and skips series | upload a CSV; assert the Review step and the draft |
| An earlier version offers no write | render `versions/$version/components/$type`; no Add, no editor, Export works |
| Outputs and statistics show only with Results on | toggle Results; assert the columns |

## What this leaves to a later part

- **Save re-checks the saved rows against the deletes.** Its list of references to deleted components reads only the draft's entries. A saved row that a Revert points back at a deleted component holds no entry that writes the reference, so only its grid marks it, on its own type's page; the row may still hold an entry for its other edits. Save can read every saved row of a type, to find the saved type of a typed reference an update changes, but it checks only the references the draft's entries write. It leaves the other references to the server, which takes them in a cascading delete or refuses a delete that does not cascade.
- **"Show N changes" is not "Review changes".** In the design, "Show N changes" filters the grid to the rows the draft edits; "Review changes" opens the comparison of the draft against Current that this epic defers (decision 8). The part that draws "Show N changes" builds the filter on its own, without waiting for that comparison.
- **When `frontend-next/` gains series editing, it stores the axis fingerprint with its `digest`** (`axisFingerprint`). Without it, a Move changes whose base version is gone cannot check the axis and leaves every series edit out.
- **Any write that changes a row's type field passes through `holdTypedFields`,** as an edit and a Revert do: paste, fill, Set and import, in the rungs that add them. Otherwise a retyped row's typed reference is left to the cascade.
- **The row menu has no Revert row.** The design's ⋯ menu offers it on a drafted row (decision 2's Reset); #2405 builds the menu with Edit…, Duplicate…, Delete and Restore row only.
- **A required reference an update draws to a deleted create is not followed.** As in `frontend/`, the plan removes only creates that require a deleted component; a saved component the draft points at one is left for the save to refuse.
- **A statistic column reads every timestep to show one total (backend).** `GET /runs/{id}/derived-values` and `GET …/results/derived-values` answer each per-component value per timestep, with no totals-only option, so one ticked time-varying custom statistic on a large network pulls components × timesteps. An `over_time`-style flag, as `POST /runs/{id}/measures:query` has, would let the grid ask for totals alone.
- **A formula-only version saved before the measures backfill ends can keep blank custom statistics (backend, Git warehouse).** Saving a formula on a solved version writes a successor that carries a copy of the run's values as they stood, and the backfill does not reach that copy. The grid reads the version's custom statistics again once the run reports the backfill done, but that version answers the same blanks. The cells show "—", and nothing in the grid says the value is final.
- **Import's reference checks, template and window drop are part 2 of #2406.** Part 1 plans rows without checking what a reference names: a required reference naming no component, or a name padded with spaces such as ` Z1 `, is written and left for the save to refuse or warn about. Part 2 leaves such a row out, or warns, as `frontend/` does, and adds Download template, Update or Skip for existing rows, and a `.csv` dropped on the window. Part 1 already says which columns it ignores and why; neither `frontend/` nor the design maps an unmatched column by hand.
- **A series only the draft holds reads as no series.** The grid, the range writes and the import read the saved series index, so a cell whose series exists only in the draft's series part shows its scalar and takes a write. Series editing, a later epic, makes all three read the draft's series part too.
