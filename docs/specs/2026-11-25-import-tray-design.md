# Import tray: see network imports that run in the background

frontend-next only. No contract change.

## Problem

The Import dialog offers **Continue in background**. Once chosen, nothing on screen
shows the import until the "Imported X" toast arrives. A failed or cancelled import
shows nothing at all, there is no way to cancel, and a second import has nowhere to be
seen. A reload loses even the success toast.

The API has `GET /imports/{id}` and `POST /imports/{id}:cancel`, but no endpoint that
lists imports, and a `NetworkImport` does not record who submitted it. The tray
therefore lists **the imports this browser started**: their ids are kept in the browser
and each is polled. An import started in another browser, on another device or by
another person never appears.

## Decisions

### Scope

1. frontend-next only. `frontend/` keeps its toasts.
2. One issue, not an epic. This document is committed with the code. The issue embeds
   mockup PNGs.

### The store

3. **The list lives in localStorage under one key** (`conductor.imports`). Each entry
   holds the import id and a copy of what the tray draws: name, project, file name,
   `submitted_at`, and the last status and phase seen, so a reload draws the tray before
   the first poll returns. Tabs stay in step through the `storage` event. Every read
   and write is wrapped in try/catch. Where storage is unavailable or throws (private
   modes, blocked site data), the list is kept in memory, which behaves like today: no
   recovery after a reload.
   - A failed write keeps later changes in memory until a write succeeds again.
   - Not sessionStorage: it does not survive closing the tab and is not shared between
     tabs.
   - Not IndexedDB: drafts use it for size. A handful of ~300-byte records does not
     need that, and it would add an async open and a BroadcastChannel.
4. **One module owns the list**, `features/networks/use-import-tray.ts`. Every
   import goes through it: the Import dialog, from every place that opens it, and the
   window `.nc` drop (#2538).
5. **An entry joins the list when the server accepts the import** (`202`), whether or
   not the dialog is still open. The dialog and the tray read the same entry.
   **Continue in background** only closes the dialog.
6. **How long entries stay.** Unfinished entries stay until they finish. Finished
   entries stay until dismissed or cleared. On load, any finished entry older than 7
   days is dropped.

### Polling

7. **A component with no UI, mounted in `routes/_shell.tsx`, polls each unfinished
   entry** with `getGetImportQueryOptions` every `RUN_POLL_MS` (5 s). It generalises
   the dialog's old background watcher, and lives beside the dialog that starts every import. The
   dialog keeps its 1 s interval on the same query key. Each observer keeps its own
   timer, so an import refreshes at least every 1 s while its dialog is open and every
   5 s otherwise. Every open tab
   polls its own copy. Twice the GETs for two tabs is accepted rather than electing one
   tab. The count of failed polls in a row is stored with the entry, so it is shared
   too: every tab's failures add to it, and any tab's answered poll resets it.
8. **When checking fails.**
   - After 3 failed polls in a row, the entry reads "Can't check on this import. Trying
     again." with "Last seen \<step\>, \<time\> ago" and a **Stop following** action.
     Retries back off to 30 s.
   - A `404 import-not-found` drops the entry silently.
   - The open dialog warns that it cannot check on the same count, so one failed poll
     shows nothing in either.

### The top-bar button

9. **Placement.** In `features/shell/top-bar.tsx`, between `ThemeToggle` and
   `SearchPill`. It is shown only while the list has entries.
10. **What it shows.**
    - While anything is queued or running: "Importing N" with a spinner.
    - When nothing is running but entries remain: an icon-only button, with a red dot
      if any entry failed and plain otherwise.
    - Its accessible name sums up the list, e.g. "Imports: 2 running, 1 failed".
11. **The popover's open state lives in a Zustand store in the feature** and is mounted
    once in the shell, because it opens from more than one place (the button and the
    toast's **Show**).

### Toasts

12. **When the dialog closes on a running import:** "Importing \<name\>" with **Show**,
    which opens the popover.
13. **When an import succeeds:** today's "Imported \<name\>" toast with **Open** still
    fires.
14. **When an import fails:** a failure toast fires (today there is none), carrying the
    entry's failure action (decision 17).

### The popover

15. **Each running entry shows its step and elapsed time.**
    - Steps: "Waiting" (queued), "Reading the file" and "Saving components", matching
      the dialog's labels.
    - The design draws the step as words beside a spinner, with no step bar and no
      percentage (D424).
    - Elapsed time counts from `started_at`, or from `submitted_at` while queued. It
      ticks every second and stops when the popover is closed. It reuses the runs
      `Elapsed` formatter, moved to `components/elapsed.tsx` so both can import it.
16. **Order.** Running first, then waiting, failed and finished, newest first within
    each group. The header reads "Imports · 2 running · 1 failed" with
    **Clear finished**, which removes succeeded and cancelled entries but keeps failed
    ones.
17. **A failed entry offers the action `frontend/`'s `import-toasts.ts` gives for its
    failure:**
    - `network-exists`: **Import as \<free name\>**.
    - Unreadable file: **Choose format**.
    - Anything else: **Try another file**, which reopens the Import dialog with the same
      name and project.
    - **Import as** and **Choose format** reuse the file, which is kept in this tab's
      memory only. After a reload they keep their label and reopen the Import dialog
      with the name (the free name, for Import as) and project, and the drop zone asks
      for the file again: "Drop \<file name\> here again, or browse".
    - **Import as** stays disabled while it uploads the file again.

    Every failed entry also has **Dismiss**.
18. **What finishing does to an entry.**
    - Succeeded: it stays as "Imported…" until opened, dismissed or cleared. **Open** in
      the entry or in the success toast goes to the network's Overview, as the dialog
      does today, and removes the entry.
    - Failed: it stays until dismissed, or until an import that replaces it from its
      action is accepted.
    - Cancelled from this tray: it disappears at once.
    - Cancelled elsewhere, e.g. in another tab: it shows "Cancelled" until dismissed.
    - A failure the open dialog shows stays in the tray and toasts its action too,
      except a taken name, which the dialog takes back to the form to rename. A success
      or cancel it shows gets no toast and removes the entry.
19. **Cancel acts immediately, with no confirmation.** A `409 import-finished` means the
    import already ended, so the entry updates to its final state.
20. **The footer reads:** "Imports started in this browser. They carry on if you close
    the tab and show again when you come back."

## Tests

- **Store, unit tests:** add, update and forget an entry; the 7-day sweep; the
  `storage` event between tabs; the in-memory fallback when storage throws.
- **Tray, component tests:** with `renderWithRouter` and the SDK's MSW handlers for
  `/imports/{id}`, cover each button and entry state, Cancel's `409`, "Can't check"
  after 3 failed polls, and a `404` dropping the entry.
- No new end-to-end test.

## Mockups

| Frame | State |
|---|---|
| B1 | Running, with "Importing 2" in the top bar and the "Importing \<name\>" toast with Show |
| B2 | Popover open: running, waiting, failed and finished entries |
| B3 | After a reload: the tray restored from the browser, with one entry that can't be checked |
| B4 | Nothing running and one failed: icon-only button with a red dot, and a failure toast with its action |
| B5 | Dialog still open: the import already counted in the top bar |

## Left out

- **Imports from another browser, device or person.** This needs a list endpoint and a
  submitter on `NetworkImport`, which is a contract change.
- **Dismissing on the server.** Dismiss and Clear finished only forget an entry in this
  browser.
- **Electing one tab to poll for the others.**
- **A cross-tab lock.** Each change starts from the stored list, so a tab rarely writes
  back a stale one, but two writes in the same instant can still lose one.
- **Telling other tabs which import the dialog shows.** Another open tab treats it as a
  background import and may toast its ending too.
