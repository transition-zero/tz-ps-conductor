# 0003 Cell editors and keys

Status: accepted, recorded 2026-11-24 from the code as built

The editors in `src/features/components/`, the inline editor in `src/ui/editable.tsx`
and the Save and Undo shortcuts in `src/features/drafts/`.

## An edit goes to the draft by key and field

Each write through `EditScope` (`use-edit-scope.ts`) names the row's key and the field.
It never sends the row body the grid shows, which holds outputs.

## An editor takes its keys in the capture phase

AG Grid ends an edit on Enter and moves to the next cell on Tab, and offers no way to
refuse. An editor therefore listens with `onKeyDownCapture`, ahead of the grid.

- `TextCellEditor` also captures presses and clicks on the window: the grid ends a
  popup edit on a press outside it, and text that does not check must keep the editor
  open.
- The grid never sees a key pressed inside a portal, so Escape there would close only
  the popup. The reference editor handles it.
- The grid closes its popup on an Escape that reaches the document, so an Escape that
  ends a composition is stopped.

## A composing key is `isComposing` or `keyCode` 229

Safari reports a composing IME's key by `keyCode` 229 alone. An Enter or Escape that
ends a composition is the IME's and commits or cancels nothing.

## The text editor reads its text as it unmounts

A click elsewhere unmounts the editor without a blur, so the pending text is read on
unmount.

## Delete and Backspace on a cell are always handled

Whenever the grid edits, the column's `onClear` handles the key. The grid's own clear
writes through no `field` and warns.

## The boolean editor

Each flip is an edit of its own, and Enter on the switch closes the editor rather than
flipping. It shows the draft's value, not the row's, which the grid hands over once.

## The reference editor works around three Base UI behaviours

- The search is controlled. Base UI rewrites an uncontrolled search to the pick, which
  resolves only once the names arrive.
- Base UI lists every name while the search matches the pick, so the pick is withheld
  once a character is typed over the cell. The list then filters.
- Base UI highlights a match only once the search changes, and queues no highlight for
  a search changed while it does not highlight. The editor tracks that case, and picks
  the first match on Enter itself.

## `Editable` tracks what the browser does not report

- Safari and Firefox on macOS give a pressed button no focus, so the editor's blur
  names no target. A pointer-down inside sets a flag that says the press stayed inside.
- A press on text takes focus to the body, and nothing would then save the open editor.
  When the press is released with focus on the body, the editor takes focus back.
- A synchronous throw from `onSubmit` batches the close with the reopen, so `editing`
  never changes and the effect that clears the flags never runs. They are reset by hand.

## Save and Undo shortcuts

- Cmd+S on a Mac and Ctrl+S elsewhere replace the browser's Save page. Cmd+Z and
  Ctrl+Z undo.
- A shortcut matches the letter the key types, so a layout that moves S or Z still
  matches. It matches the physical key only where the layout types no Latin letter.
- Save stands aside for a key another handler took, a key held down, and any open
  dialog or popover. A toast is a dialog that is not modal and does not count. Neither
  does a cell's editor, which the grid draws as a dialog.
- Undo stands aside in a text field, where the browser's own undo wins. It also stands
  aside inside a dialog other than a cell's editor, for Shift (redo, which drafts
  lack), and for a key another handler took.
