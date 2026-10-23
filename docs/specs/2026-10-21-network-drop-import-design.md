# Network drop import — design

Epic: [#1019](https://github.com/transition-zero/tz-ps-composer/issues/1019).

## Goal and scope

A person can bring NetCDF files (`.nc` files) into the app without the file picker, and many at a time. Each `.nc` file becomes a new network. There are three ways:

- **A drop on the New network dialog.** On "Load a model", a drop zone replaces the plain file input. A drop of one file fills the "Model file" field, as "Choose file" does.
- **A drop of one file on the app window.** The app imports the file as a new network in the project that is open. No dialog opens.
- **A folder, dropped or chosen.** The app finds every `.nc` file in the folder and in its subfolders, at any depth. It shows the list, and the person selects the files to import. Each selected file becomes a new network.

A drop of several files is the same as a folder: the person sees the list first.

**Revised 2026-10-23 (#1096):** a drop imports into the open project or `<No Project>` from any page no longer holds. On a project page, a `.nc` drop imports into that project. Above a project (the Projects page, Frameworks, a run), the person chooses a project. On a network page and below, the drop is refused; merging a `.nc` into a network is #1097. The text below describes the first design.

**Out of scope:** adding a version to an existing network by a drop (decision A); a drop on a rail project row; `FileDropZone` on the three CSV inputs; a filter box above the review list; cards for running imports in the networks grid; cancelling an import the server has accepted; a Playwright journey that drops a folder. Sizes are under "Extra work" below.

## Why this is not trivial

- **Concurrent imports can crash the API process.** Imports run on the `tz-ps-import` queue with the same `worker_concurrency` as solves, default 4, in one process (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:37,121-123`, `config.py:34`). On #1000 today `test_two_concurrent_imports_collect_only_their_own_warnings` died with a native Bus error / segfault: one thread in xarray's `file_manager.py:278`, the other in `netCDF4_.py:615 get_attrs`, both under `tz_ps_reader_support/_opening.py:24` → `network.py:242` → `network_imports.py:106`. A folder import makes concurrent reads the normal case. (Whether netcdf4 1.7.5 causes it or only exposes it is unproven.)
- **#866, concurrent imports lose warnings.** `add_log_handler` removes its handler in place (`backend/src/tz_ps_composer/logging_config.py:184-198`), and each import nests two of them (`network_imports.py:105`, `network.py:240`), so another thread's `callHandlers` loop can skip its own handler.
- **The import toasts are tied to the dialog.** `landImport` (`frontend/src/features/networks/new-network-dialog.tsx:171-210`) toasts only after the dialog closes (`:147-153`), has no "Importing" toast and no in-place update, and a `network-exists` after a close gives a bare error. One shared set of toasts is new behaviour, not a move.
- **`preselectFramework` is private** to the dialog (`new-network-dialog.tsx:66-74`); the window drop needs it.
- **`fileProblem` checks only presence and size** (`frontend/src/features/networks/network-import.ts:19-26`). `accept=".nc"` filters only the picker; a drop goes round it.
- **The client's 1 GiB limit copies the server's default** (`network-import.ts:9-11`, `backend/libs/tz_ps_http/src/tz_ps_http/config.py:10,20`), which a server can configure.
- **No folder dialog can live in the dialog that opens it.** `NewNetworkDialog` is mounted per rail project row (`frontend/src/features/explorer/explorer.tsx:197-201`) and on the project page, so the folder import needs one host in `ShellLayout` and a module store, as the draft stores do (`frontend/src/features/components/draft/store.ts:11-16`, `features/series/series-draft-store.ts:14-16`).
- **The checkbox has no indeterminate state** (`frontend/src/ui/components/checkbox.tsx:15-20`); the folder rows' `[-]` needs a hand edit to that CLI file.
- **Browser APIs a builder will trip on:** `webkitdirectory` is not in `@types/react` 19.3 (set it through a ref); `readEntries` returns at most 100 entries a call (loop until empty); `DataTransfer.items` is empty after the `drop` event; `dragenter`/`dragleave` fire on every child (keep a depth count); a dropped folder also shows in `dataTransfer.files`, so decide folder-or-file by `webkitGetAsEntry()?.isDirectory`, not by `files.length`; no shared "a dialog is open" state exists, so the window target checks for an open `[role=dialog]`.
- **No drop handling exists today.** A grep for `onDrop`, `dragover`, `DataTransfer`, `webkitdirectory` and `webkitGetAsEntry` over `frontend/src` and `desktop/src` finds nothing. In the desktop app the `will-navigate` guard cancels a dropped file's navigation (`desktop/src/main.ts:428-434`), so a drop does nothing there; inferred, not tested.

**No route or contract changes.** A folder import is one `POST /projects/{project}/networks:import` per file (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2523-2552`).

## Design (screens and rules)

The screens use the app's own components and tokens on static data. Each image is 1440×860 and has a dark twin.

### 1. The drop zone in the New network dialog

The drop zone replaces the file input on "Load a model". A click on "Choose file" opens the file picker, so the keyboard path does not change. "Choose folder" opens the folder picker and starts a folder import (section 3).

![Idle: the drop zone with Choose file and Choose folder](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01-dialog-drop-zone.png?raw=true)
Idle. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01-dialog-drop-zone-dark.png?raw=true).

![A file is over the dialog: the zone says Drop to load it](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01b-dialog-file-over.png?raw=true)
A file is over the dialog. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01b-dialog-file-over-dark.png?raw=true).

![A file is loaded: its name and size, with Choose another](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01c-dialog-file-loaded.png?raw=true)
A file is loaded. The name is free over the project's networks, so `example_3` becomes `example_3 2`. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01c-dialog-file-loaded-dark.png?raw=true).

![A file is refused: notes.csv is not a .nc file](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01d-dialog-file-refused.png?raw=true)
A file is refused. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/01d-dialog-file-refused-dark.png?raw=true).

Rules:

- **A drop anywhere on the dialog goes to the drop zone.** The person does not have to aim at the zone.
- **A drop on "New empty model" changes the tab to "Load a model"** and fills the file. The name follows the file's stem, as it does today.
- **A drop of a folder, or of several files, closes this dialog and opens the folder import** (section 3) for the same project.
- **The dialog ignores a drop while it submits.** This obeys the form-dialog rule in `frontend/CLAUDE.md`.
- **`fileProblem` must check the file extension, the `.nc` on the end of the file name.** The `accept=".nc"` filter applies only to the file picker. A drop goes around it. The check ignores case, so `MODEL.NC` passes.

### 2. A drop on the window

When a drag that holds files enters the window, an overlay covers the window. The overlay names the project that the drop imports into.

![The window overlay on a project page names Sandbox](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02-window-overlay.png?raw=true)
On a project page, or a page inside a network of that project. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02-window-overlay-dark.png?raw=true).

![The window overlay on the Projects page names No Project](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02b-window-overlay-no-project.png?raw=true)
On a page with no open project (Projects, Frameworks, a run). [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02b-window-overlay-no-project-dark.png?raw=true).

A drop of one `.nc` file imports it at once. One toast shows the import. The toast changes in place from "Importing" to the result.

![The toasts of a single-file drop](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02c-window-toasts.png?raw=true)
Each state of the toast, shown together. A drop shows one toast, which changes in place. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/02c-window-toasts-dark.png?raw=true).

A drop of a folder, or of more than one file, opens the folder import (section 3). (See decision D.)

Rules:

- **The overlay shows only for a drag that holds files**, that is when `dataTransfer.types` includes `"Files"`. A drag of text or of a link does not show it. A folder also shows as `"Files"`.
- **The overlay cannot refuse a file before the drop.** During a drag, the browser does not give the file names, so the overlay cannot see `.csv`. The check is at the drop.
- **The window always cancels the browser's default for `dragover` and `drop`.** Thus a drop that misses every target never makes the browser open or download the file.
- **The overlay is off while a dialog or a sheet is open.** The New network dialog and the folder import take the drop through their own drop zones. Any other dialog ignores it.
- **A single file gets the name of its stem**, made free over the listed networks with `stemName`.
- **A single file gets the framework that the dialog preselects**, through `preselectFramework`: PyPSA if it is installed, else the only framework. If the dialog preselects none, the drop opens the New network dialog with the file loaded.
- **The app checks the file with `fileProblem` before it sends it.** A file that is not `.nc`, or is larger than 1 GiB, gets an error toast and no request.
- **"Choose framework" opens the New network dialog** with that file loaded, so the person can choose Calliope.
- **The person stays on the page after the import** (decision C), and the networks list refreshes.
- **A move to another page does not stop an import.** A reload loses the toast, as it does today for a dialog closed during an import.

### 3. A folder import

The folder import is one dialog, "Import networks". It has three steps in place: the read of the folder, the review list and the progress list.

These open it:

- "Choose folder" in the New network dialog's drop zone.
- "Import folder" in each project's "..." menu in the rail, below "New network".
- A drop of a folder or of several files on the window, or on the New network dialog.

![The project menu in the rail with Import folder](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03-project-menu.png?raw=true)
"Import folder" in the project menu. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03-project-menu-dark.png?raw=true).

#### 3.1 The read of the folder

![Import networks: the read of the folder](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03b-folder-reading.png?raw=true)
The read of the folder. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03b-folder-reading-dark.png?raw=true).

#### 3.2 The review list

The list shows each `.nc` file as a row, under its folders, in the order of the path. Each row has a check box, the file's path, the network name it gets, and its size.

![Import networks: the review list](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03c-folder-review.png?raw=true)
The review list. The list scrolls, so the `regions/` folder and the rows below it are out of view. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03c-folder-review-dark.png?raw=true).

![Import networks: a folder with no .nc files](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03d-folder-empty.png?raw=true)
A folder that holds no `.nc` file. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03d-folder-empty-dark.png?raw=true).

Rules:

- **Every `.nc` file is selected at first**, except a file that the app refuses. A refused file shows the reason, and its check box is off and disabled.
- **A folder's check box selects or clears every file below it.** It shows `[-]` when only some files below it are selected. "Select all" does the same for the whole list.
- **The name of each row is a text field, and the person can edit it.** The name checks are those of the New network dialog: `nameProblem`, then `nameInUse` over the networks listed in the project and over the other selected rows. A cleared row's name does not count.
- **A name that is in use gets the next free name**, with a warning on the row. The person can edit it.
- **"Import N networks" is disabled while a selected row has a name problem**, or while no row is selected. The button counts the selected rows.
- **The footer gives the count of files left out, by extension**, with "Show" to list them. A file is left out when its extension is not `.nc`, or when a part of its path starts with `.` (for example `.git/`, `.ipynb_checkpoints/` or `.DS_Store`).
- **A folder with no file to import shows an empty state:** "scenarios/ holds no .nc files." with the count of files left out. This includes a folder whose only `.nc` files are under a part of the path that starts with `.`: the count lists them as hidden.
- **A drop on the review list adds the files or folders it holds to the list.** A file that is already in the list, at the same path, is not added again.

#### 3.3 The progress list

"Import N networks" changes the list in place to show each import.

![Importing 11 networks: the progress list](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03e-folder-progress.png?raw=true)
The progress list. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03e-folder-progress-dark.png?raw=true).

![Imported 10 of 11 networks: failed rows first](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03f-folder-done.png?raw=true)
When every import ends. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03f-folder-done-dark.png?raw=true).

![The folder import toasts after Continue in background](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03g-folder-toasts.png?raw=true)
After "Continue in background", one toast follows the whole folder. Each state is shown here together. [Dark](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1019/03g-folder-toasts-dark.png?raw=true).

Rules:

- **The files upload one at a time, in the order of the list. The polls run together.** Two uploads of 1 GiB at the same time share the bandwidth, so the first network is ready later.
- **A row's status is one of "Waiting", "Uploading", "Importing", "Imported" or "Failed".** The app cannot show an upload percentage, because plain `fetch` gives no upload progress.
- **"Stop the rest" stops each upload that has not started.** Those rows show "Stopped". An import that the server accepted carries on, because the API has no route to cancel an import.
- **A failed row shows the reason from `importFailureWords`, and "Retry" sends the file again.** A `network-exists` failure offers "Retry as <next free name>".
- **The person can close the dialog, and the imports carry on.** One toast then follows the whole folder, and its "Show" action opens the dialog again on the progress list. The list lives in memory outside the dialog, so a move to another page keeps it. A reload loses it.
- **The networks list of the project refreshes after each import that succeeds**, so the networks show in the rail and in the grid while the rest still run.
- **The dialog sorts failed rows first when every import ends.**

## Designed for reuse

The next feature imports a set of components on a component type page, from JSON files (a single array or JSON lines) and CSV files ([owner's comment](https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326899879)). Those rows go into the network's draft, not through a server import, so it reuses this epic's file handling and review, not its upload and poll. Each piece below is built domain-free at that seam, and takes what is specific to networks as a parameter:

| Piece | Where | Generic by |
| --- | --- | --- |
| `FileDropZone` | `src/ui/components/file-drop-zone.tsx` | `accept` (a list of extensions), `multiple`, optional `onFolder`, its labels; refusal through a callback |
| `useFileDrop` | `src/ui/hooks/use-file-drop.ts` | a drag that holds files (`types` includes `"Files"`), the drag-depth count against flicker, `preventDefault`, and reading `DataTransfer.items` during the `drop` event; it hands back the files and entries |
| `collectFiles` | `src/lib/collect-files.ts` | walks dropped entries (`readEntries` until empty) or a chosen folder's `webkitRelativePath`, keeps the given extensions ignoring case, leaves out dot-paths, counts the rest by extension, and gives each file its path below the chosen root |
| The window drop target | `src/features/shell/window-drop.tsx` | decision L: pages register a handler (`useWindowDropHandler({ label, accept, onDrop })`); the most specific route's wins; network import registers as the default |
| `CheckTree` | `src/ui/components/check-tree.tsx` | a tree of rows with check boxes, a folder's box selecting or clearing its rows and showing `[-]` when some are selected, "Select all"; each row's content is the caller's |
| In-place toasts | `src/lib/progress-toast.ts` | one toast by id, moved through pending, success (with an action) and failure |

What stays in `features/networks`: the `.nc` checks (`fileProblem`), the network names (decisions E, G, H, J), the import calls and polls, the folder-imports store and the Import networks dialog.

## Decisions

### A. On a network page, what a drop makes — **Decided**

- **Option A1: a new network in that network's project.** The API has no other route: an import always makes a network (`routes.py:2523-2552`).
- **Option A2: a new version of the open network.** Needs a new backend route and job change, about 300 lines with tests.

**Recommendation:** A1. It needs no backend work, and the overlay's wording (decision I) says so.

**Decided:** A1, a new network in that network's project, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### B. A drop on a page with no open project — **Decided**

- **Option B1: import into `<No Project>`.** The overlay names it before the drop; the networks appear under `<No Project>` in the rail.
- **Option B2: refuse.** The overlay says "Open a project to import a network into it."; the drop does nothing.

**Recommendation:** B1 (the author's choice). The reserved project exists to hold a network with no project, and the overlay names the destination first.

**Decided:** B1, import into `<No Project>`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### C. After a single file imports, stay or open the network — **Decided**

- **Option C1: stay.** The toast "Imported example_3." has an "Open" action.
- **Option C2: open the network page,** as the New network dialog does.

**Recommendation:** C1 (the author's choice). A drop must not move the person off the page they work on.

**Decided:** C1, stay on the page, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### D. A drop of several files, without a folder — **Decided**

- **Option D1: open the review list,** as a folder does.
- **Option D2: import each file at once,** one toast each.

**Recommendation:** D1 (the author's choice). One rule covers both, and the person sees each name first.

**Decided:** D1, open the review list, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### E. The name of a file in a subfolder — **Decided**

- **Option E1: the folder path, then the stem, joined by " - ".** `2030/high_demand.nc` → `2030 - high_demand`. The path starts below the chosen folder.
- **Option E2: the stem, made free.** `high_demand`, `high_demand 2`; the folder is lost.

**Recommendation:** E1 (the author's choice). It keeps what tells two networks apart; each name can be edited before the import.

**Decided:** E1, "<folder path> - <stem>", by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### F. Which project gets the networks — **Decided**

- **Option F1: all into the one project the dialog names.** Subfolders affect only names.
- **Option F2: each top-level subfolder becomes a project,** made if missing. About 150 more lines plus tests.

**Recommendation:** F1 (the author's choice). A folder layout on disk is often a script's layout, not a grouping.

**Decided:** F1, all into the one project the dialog names, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### G. A character a network name cannot hold in a built name — **Decided**

`nameProblem` refuses `/ ? #`, control characters and `.`/`..` (`frontend/src/features/forms/names.ts:6-23`); the backend refuses the same (`backend/libs/tz_ps_models/src/tz_ps_models/types.py:18-57`). Folder names on macOS and Linux can hold `?` and `#`; Windows allows `#`.

- **Option G1: replace on read.** Each refused character becomes `_` (as the backend's slug does, `git_document_store/_paths.py:248-250`), with a warning on the row: "Replaced # with _". Every row stays importable; a typed name is still checked by `nameProblem`.
- **Option G2: show the row with a name problem.** The person fixes each row; Import stays disabled until they do. Tedious for 40 files under one `#` folder.

**Recommendation:** G1.

**Decided:** G1, replace on read with `_`, with a warning, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### H. A long built name — **Decided**

No maximum name length exists in the frontend, the API (`backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:111-116`) or PostgreSQL (`Text`); the git store caps the slug at 255 per path segment (`git_document_store/_paths.py:47-54`). Deep folders make long names, and on Windows without long paths a long slug under `projects/<slug>/networks/` may pass 260 characters (inferred, not tested).

- **Option H1: no cap.** The built name is used whole.
- **Option H2: cap the suggested name at about 100 characters.** Keep the stem whole and drop leading folder segments first, then cut the middle with "…"; warn on the row. A typed name is not capped.

**Recommendation:** H2, and a separate note against the git store to check Windows long paths.

**Decided:** H2, cap the suggested name at about 100 characters, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### I. The overlay's wording — **Decided**

- **Option I1: "Drop .nc files or a folder to import them into Sandbox"** (as mocked). On a network page it can read as "add to this network".
- **Option I2: "Drop .nc files or a folder to import them as new networks in Sandbox"** on every page, with `projectLabel` for `<No Project>`. One string, true everywhere.
- **Option I3: I2, plus "The open network does not change." on a network page only.** Clearest, one more route branch and test.

**Recommendation:** I2. The mockups 02 and 02b change to match.

**Decided:** I2, "…to import them as new networks in <project>" on every page, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### J. A drop of two folders at once — **Decided**

Decision E strips the chosen folder's own name, so `a/x.nc` and `b/x.nc` dropped together both become `x`.

- **Option J1: keep each top folder's name when the drop holds more than one item:** `a - x`, `b - x`.
- **Option J2: strip it anyway;** the name check then gives the second `x 2` with a warning.

**Recommendation:** J1. It keeps the rule that the name tells the files apart.

**Decided:** J1, keep each top folder's name when a drop holds more than one item, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### K. The concurrent-import bugs — **Decided**

Both are backend fixes in a layer this epic does not otherwise touch (root `CLAUDE.md`, "A fix for a layer the work does not reach").

- **Option K1: two issues outside the epic, each blocking sub-issue 4.** #866: copy-on-write handler lists in `add_log_handler` under one lock, with a deterministic test, size S. A new bug, "Concurrent network-file reads can crash the process": a process-wide lock around the read in `tz_ps_reader_support/_opening.py:14-24` (or `network.py:236-246`), size S. Sub-issues 1–3 do not wait: a single drop is no worse than today's dialog.
- **Option K2: fold both into this epic as sub-issue 0.** One stack, but a backend rung in a frontend epic.
- **Option K3: lower the import queue's concurrency to 1.** No code beyond config, but every import then waits for the one before, including imports of separate users.

**Recommendation:** K1.

**Decided:** K2, both fixes are this epic's first sub-issue, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326771912).

### L. How a drop on the window is routed — **Decided**

Network import is not the only drop the app will take: the next feature imports components on a component type page.

- **Option L1: pages register a handler.** One window drop target in the shell; a page registers its overlay label, accepted extensions and `onDrop`; the most specific route's handler wins, and network import is the default.
- **Option L2: the window always imports networks.** The component import takes drops only on its own drop zone, and a component file dropped elsewhere on that page is refused as not `.nc`.
- **Option L3: no window drop on some pages.** The window target is off on component type pages until a later ticket routes it.

**Recommendation:** L1. The overlay always names what the drop will do, and the next feature adds a handler, not a second drop target.

**Decided:** L1, pages register a handler, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1019#issuecomment-6326899879).

## Changes by package

- `frontend/src/ui/components/file-drop-zone.tsx` (new, hand-written): the four states of mockup 1; takes `accept`, `multiple`, `onFolder` and callbacks, no domain types.
- `frontend/src/ui/hooks/use-file-drop.ts` (new): the generic drag-and-drop handling.
- `frontend/src/ui/components/check-tree.tsx` (new, hand-written): the tree of check boxes.
- `frontend/src/lib/collect-files.ts` (new): the generic file collection from a drop or a chosen folder.
- `frontend/src/lib/progress-toast.ts` (new): a toast updated in place.
- `frontend/src/ui/components/checkbox.tsx`: the indeterminate state, with the hand-edit header.
- `frontend/src/features/networks/network-import.ts`: `fileProblem` checks the `.nc` extension, ignoring case; `preselectFramework` moves here.
- `frontend/src/features/networks/import-toasts.ts` (new): the network import's toasts, on `progress-toast`; used by the dialog's background import, the window drop and the folder import.
- `frontend/src/features/networks/new-network-dialog.tsx`: `FileDropZone`, a drop anywhere on the dialog, the tab change, the hand-off to the folder import.
- `frontend/src/features/shell/window-drop.tsx` (new): the window drop target and overlay, with `useWindowDropHandler`, mounted in `ShellLayout`.
- `frontend/src/features/networks/network-drop.tsx` (new): network import's default handler: one file imports at once, several open the folder import.
- `frontend/src/features/networks/folder-read.ts` (new): `.nc` files from `collectFiles`, and their names (E, G, H, J).
- `frontend/src/features/networks/import-networks-dialog.tsx` (new): read, review and progress.
- `frontend/src/features/networks/folder-imports.ts` (new): the module store of folder imports, with `useSyncExternalStore`.
- `frontend/src/features/shell/shell-layout.tsx`: mounts the window drop and the Import networks host.
- `frontend/src/features/explorer/explorer.tsx`: "Import folder" in the project menu.
- `frontend/src/test/drop.ts` (new): a fake `dataTransfer` with `files`, `types` and `items` whose entries read in batches of 100; `frontend/src/test/setup.ts` forgets folder imports after each test.
- `frontend/CLAUDE.md`: Shared-pieces rows, the Forms file-input bullet, the Testing drop helper.
- `docs/specs/2026-10-21-network-drop-import-design.md`: the spec, committed by sub-issue 1.
- `backend/src/tz_ps_composer/logging_config.py`: handler lists rebound under a lock, not mutated in place (#866).
- `backend/libs/tz_ps_reader_support/src/tz_ps_reader_support/_opening.py` (or `backend/src/tz_ps_composer/network.py`): one process-wide lock around a network file's read.
- `backend/tests/test_network_import_warnings.py`: the deterministic #866 test, and the concurrent test made safe.
- Desktop and contracts: no change; a manual check in the desktop app. No route changes.

## Test plan

Every test goes through `renderWithRouter({ initialLocation })` with MSW, the `arrangeImport` pattern of `new-network-import.test.tsx`, fake timers, and `fireEvent.drop(target, { dataTransfer })` with the fake from `test/drop.ts`. Each pinning test is shown to fail when its behaviour breaks.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| One import's warning survives another import's handler being removed during handling (#866) | `backend/tests/test_network_import_warnings.py`: deterministic, a handler removes its registration inside `emit` |
| Concurrent imports never read a network file concurrently | `backend/tests`: the lock is held around the read |
| A `.csv` file is refused: "notes.csv is not a .nc file.", ignoring case for `MODEL.NC` | `new-network-import.test.tsx`: upload with `applyAccept: false`, no POST |
| A drop on the dialog fills the file and the name | `new-network-drop.test.tsx`: drop on the dialog body at `/projects/Sandbox` |
| A drop on "New empty model" changes the tab | same |
| A drop while the dialog submits is ignored | same |
| A window drop of one `.nc` imports into the open project with one toast, Importing → Imported | `window-drop.test.tsx`: `dragEnter` and `drop` on `document.body`, one POST |
| A `.csv` or >1 GiB window drop sends no request | same |
| A drop while a dialog is open imports nothing | same |
| A drag of text shows no overlay | same |
| A drop with no open project imports into `<No Project>` | same: `/projects`, POST to `_unassigned` |
| `network-exists` offers "Import as <next free name>", which imports again | same |
| A folder with `.nc` files at three depths lists each under its folders, named per E | `import-networks-dialog.test.tsx` |
| A folder of more than 100 entries lists every `.nc` file | same: fake reader in batches of 100 |
| `.csv` files and dot-paths are left out and counted by extension | same |
| A refused character is replaced with a warning (G); a long name is shortened (H) | same |
| A cleared folder clears every file below it; the button count follows | same |
| Two selected rows with one name disable Import; a cleared row frees its name | same |
| A name in use gets the next free name and a warning | same |
| Files upload one at a time, in list order | same: the POST handler holds each request |
| "Stop the rest" sends no further upload | same |
| A failed row shows its reason; "Retry" sends the file again | same |
| A closed dialog gives one toast; "Show" reopens the progress list after a page change | same |
| A folder dropped on the dialog, or several files on the window, opens the folder import for the same project | `new-network-drop.test.tsx`, `window-drop.test.tsx` |
| Manual: the desktop app, Chrome, Firefox and Safari — one file, a folder with subfolders, "Choose folder"; a drop that misses every target leaves the app on screen | PR checklist with screenshots |

## Extra work this issue does not include, with sizes

- A drop on a project row in the rail imports into that project. About 40 lines in `frontend/src/features/explorer/explorer.tsx`, plus tests.
- `FileDropZone` on the three CSV file inputs (`time-axis-fields.tsx`, `upload-series-dialog.tsx`, `wide-upload-dialog.tsx`). About 20 lines in each file, plus tests.
- A filter box above the review list, with "Select shown". About 60 lines, plus tests.
- A card for each running import in the networks grid. One new module and a change to `networks-grid.tsx`, about 100 lines.
- A route to cancel an import that the server accepted, so that "Stop the rest" stops those too. One route, one job change and their tests, about 200 lines in the backend and 20 in the frontend.
- A Playwright journey that drops a folder with a `DataTransfer` built in the page. One spec file, about 80 lines.
