# Import several .nc files at once

frontend-next only. No contract change. Replaces decision 8 of
`2026-11-13-new-network-design.md` ("What Import accepts": one `.nc` file).

## Problem

Dropping five `.nc` files on the window, or choosing them in the Import tab, gives
"Drop one .nc file at a time." Each must be imported on its own, through the whole
dialog, five times.

The API needs no change. `POST /projects/{project}/networks:import` takes one file and
queues one import job; `frontend/` already imports a folder as one such POST per file,
one upload after another (`frontend/src/features/networks/folder-import.ts`). The import
tray already tracks each job on its own.

## Decisions

### Scope

1. **One POST per file, as `frontend/` does.** No batch endpoint.
2. This document replaces decision 8 of the New network design, and is committed with
   the code. One issue, one PR, not an epic.
3. **Several `.nc` files, not folders.** From a window drop, a drop on the dialog, or
   the Import tab's file picker (`multiple`). A dropped folder is still refused. Folders
   need the `webkitdirectory` picker, a `readEntries` walk and a review list, and are
   left for later.
4. **A drop holding any file that is not `.nc` is refused whole,** with a toast that
   counts the files and says only `.nc` files import. `WindowDrop` hands a drop of
   several files to the deepest handler without checking extensions
   (`features/shell/window-drop.tsx`), so `useNetworkFileDrop` checks. The toast reads
   "Couldn't import 6 files." and "summary.csv isn't a .nc file. Drop only .nc files.";
   a folder's reads "Couldn't import pypsa-eur-runs." and "Folders can't be imported.
   Open it and drop the .nc files inside."

### One file

5. **One file is unchanged:** today's form (name, title, description) and the dialog
   watching its import. The queue shows only at two or more files. Removing rows down to
   one goes back to the form, unless that row was refused or not sent (decision 19).

### The queue (two or more files)

6. **Each network is named after its file's stem,** through `freeName`, so a taken name
   gets a suffix. No rename field per row.
7. **Title and Description are hidden.** Each import takes the server defaults: the
   title names the file, the description is the file's.
8. **One row per file:** file name, size, the network name it gets, and a remove ✕.
   One project picker below; the button reads "Import N networks". A drop while the
   dialog is open adds its files to the list, as does **Add files** in the list's header,
   which opens the picker with `multiple`. Over the one-file form, a drop replaces its
   file as today; a drop of several makes them the list.
9. **A file over `MAX_IMPORT_BYTES`** is marked "Over 1 GiB" on its row, and Import is
   disabled until it is removed. A box under the fields says so: "Remove
   elec_s_1024_ec.nc to import the other 4 files."
10. **A file already in the list** (same name, size and last-modified time) is skipped
    without a message.

### Importing

11. **Uploads run one after another.** Each file can be up to 1 GiB and the server runs
    two imports at once (`import_concurrency`), so parallel uploads gain nothing.
12. **Each accepted upload goes to the tray** with `tray.track` and `rememberUpload`, as
    a single import does, so "Import as" works on it. Files join the tray one by one as
    each is accepted; each entry then reads queued, reading, saving and done, exactly as
    today. While the queue uploads, the tray's first row reads "Uploading 3 of 14" with
    the file uploading, "Keep this tab open until every file is uploaded." and a Stop,
    and its button counts the files not yet sent as running. The tray opens on it before
    any upload is accepted.
13. **Rows read waiting, uploading or sent.** No percentage: the SDK exposes no upload
    progress. The project picker and the rows are locked while the queue uploads.
14. **A 409 `network-exists` is retried once under the next free name,** without asking,
    as the names were chosen for the user.
15. **Any other refusal** (422, 503, a dropped connection) leaves that row in the list
    with its reason, and the queue carries on. Sent rows leave the list. When the queue
    ends with refused rows, the dialog stays open on them, and Import sends them again.
16. **While the queue uploads, the footer button reads Stop.** The file uploading
    finishes and goes to the tray; the files not yet sent stay in the list. An upload is
    never aborted halfway, and a 409 being retried when Stop comes is still retried. The
    primary button is disabled and reads "Sending 3 of 5", with a spinner. Once pressed,
    Stop is disabled and reads "Stopping after this file". The tray's Stop does the same.
16a. **Closing the dialog does not stop the queue** (Escape, the overlay or ✕, which
    shows while it sends). Escape or a stray click should not cost the files not yet
    sent. The send carries on and the tray shows it (decision 12). Reopening the Import
    tab shows the queue still sending, or what it left. A file refused while the dialog
    is closed is reported in a toast as well as kept in the list. While files wait to
    upload, leaving the page asks first, as a reload ends every upload not yet sent.
17. **When every file is accepted, the dialog closes and the tray opens.** No toast.

### The window overlay

18. The overlay reads "Drop to import networks", "Each file becomes a new network in
    [project]" and "PyPSA netCDF (.nc) files". Off a project page its second line reads
    "You choose the project next", and over the dialog "Files open in the Import file
    tab, keeping the project you chose". A drop of several files opens the Import tab
    with the route's project, as one file does.

### After a send

19. **A list that holds a refused or unsent row stays a list,** even with one row left,
    so its reason and the summary above it stay in view. The summary reads "Stopped. 3
    files are importing in the tray. The 2 below were not sent." after Stop, and "3 files
    are importing in the tray. The server did not take the 2 below. Import sends them
    again." after a refusal. A Stop that also left refused rows shows both boxes, the
    second without the tray sentence. An unsent row reads "Not sent"; a refused one, its
    reason. The list keeps the project it was sent to, and the names it sent count as
    taken, so a dialog reopened off a project page sends the rest to the same project.
    On a project page the page's project wins, so the picker and the overlay agree.
20. **A retry from the tray replaces the list** with the one-file form, since the form
    holds the file being retried. When the retry begins mid-send, each file that send
    refuses is reported in a toast, as the list it would have stayed in is gone. The
    files it lets go of without sending are named in one toast too.

## Tests

- `use-network-file-drop`: several `.nc` files reach the store; a mix with a non-`.nc`
  file and a folder are refused with the toast.
- `import-network-panel`: one file still shows the form. Two files show the queue,
  hide Title and Description, and name each row from its stem with a suffix when taken.
  An over-limit row disables Import. A duplicate is skipped. Removing to one shows the
  form.
- Importing: uploads go one at a time; each accepted one is tracked in the tray; a 409
  retries once under the next free name; a 503 leaves its row with the reason and the
  rest carry on; Stop sends no further file; all accepted closes the dialog and opens
  the tray. Closing the dialog mid-send lets the rest upload, with "Uploading 1 of 3"
  and a Stop in the tray; the tray's Stop sends no further file; a file refused while
  the dialog is closed is toasted.

## Left out

- Folders, dropped or chosen (decision 3).
- Tray entries before the server accepts an upload, so all files show at once. It needs
  an entry with no import id.
- Upload progress as a percentage.
- A rename, title or description per file.
