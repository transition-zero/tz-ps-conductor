# New network

## Goal and scope

In `frontend-next/`, the New network split button and the first-visit start cards that #1672 (Home: see your latest projects, networks and runs at a glance) draws disabled with "Coming soon" start working. A modeller can:

- **make a blank network:** name, description, project, framework when there is a choice, and a time axis (none, defined by start, length and step, or labels read from a CSV);
- **import a network from one `.nc` file,** watching it go through Waiting, Reading the file, Saving components and Done, and cancel it;
- **copy a network** by picking it from a list, which leads into #1672's Make a copy dialog.

The design is the design prototype (tag `handover-2026-11-05`, settings `design-settings/latest.json`, which picks time-axis variant G). Its files are:

- `src/pages/home/NewNetworkDialogs.tsx`: the start cards, Blank, Import, the Copy picker and Make a copy;
- `src/pages/home/AxisSentence.tsx`: the time axis in variant G;
- `src/pages/home/TimeAxisFields.tsx`: Upload CSV;
- `src/lib/timesteps.ts`;
- `src/pages/home/HomePage.tsx`: the split button.

Read it for behaviour; nothing is ported from it. `frontend/src/features/networks/` is the reference implementation for the rules: `timesteps.ts`, `time-axis-fields.tsx`, `new-network-dialog.tsx`, `network-import.ts`, `destination-project.tsx`, and `frontend/src/features/forms/names.ts`.

## Screenshots

From the design prototype, 1440×900, then Composer's mockups of each state with this epic's decisions applied.

| Design, light | Design, dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/menu-light.png?raw=true" alt="New network menu, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/menu-dark.png?raw=true" alt="New network menu, dark" width="420"> |
| The split button's menu: Import a network…, Blank network, Copy a network…. | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-light.png?raw=true" alt="New blank network, no time axis" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-dark.png?raw=true" alt="New blank network, dark" width="420"> |
| New blank network with no time axis. Composer fills in the name and the project (Design changes 1 and 2). | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-define-light.png?raw=true" alt="Blank network, Define" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-define-dark.png?raw=true" alt="Blank network, Define, dark" width="420"> |
| Define: Starts, for N unit, Step, and the summary. Composer writes dates in simplified ISO (Design change 5). | The same, dark. |

| Design state | |
| --- | --- |
| Until a date: Starts and Until on their own rows, with "Use a length". | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-until.png?raw=true" alt="Until a date" width="420"> |
| Over the limit: the summary line turns red and Create is disabled. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-over-limit.png?raw=true" alt="Over the 100,000 limit" width="420"> |
| Upload CSV: the file card, Column, the count line and an 8-row preview. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-csv.png?raw=true" alt="Timestep labels from a CSV" width="420"> |
| New project chosen in the Project list, with its Project name. Composer has no "No project" and no "Optional" (Design change 1). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/blank-new-project.png?raw=true" alt="New project in the Project field" width="420"> |
| Import, empty: drop one `.nc` file or choose it. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/import-empty.png?raw=true" alt="Import, empty" width="420"> |
| Import, file chosen: the file card, Name from the file, Project. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/import-file.png?raw=true" alt="Import, file chosen" width="420"> |
| Import in progress: four steps, Cancel import, Continue in background. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/import-progress.png?raw=true" alt="Import in progress" width="420"> |
| Copy a network: search, then a list of networks with their projects. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/copy-picker.png?raw=true" alt="Copy a network picker" width="420"> |
| Next opens Make a copy, built by #1679 (Rename, copy and delete networks and projects from Home). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/make-a-copy.png?raw=true" alt="Make a copy" width="420"> |
| First visit: the start cards. Composer drops the Demo card and keeps the split button, as #1672 decided. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/design/first-visit.png?raw=true" alt="First visit start cards" width="420"> |

| Composer mockup | |
| --- | --- |
| Blank as it opens: a generated name, selected; the project updated last; no framework field with one installed; time axis on None (Design changes 1–4). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/main.png?raw=true" alt="Mockup: Blank as it opens" width="420"> |
| Define, in simplified ISO (Design change 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/blank-define.png?raw=true" alt="Mockup: Define" width="420"> |
| Until a date, with a custom 30-minute step. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/blank-until.png?raw=true" alt="Mockup: until a date" width="420"> |
| Timestep labels from a CSV. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/blank-csv.png?raw=true" alt="Mockup: CSV labels" width="420"> |
| No project yet, and two frameworks installed: Project 1 and Network 1 filled in, Framework shown (Design changes 1–3). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/blank-first.png?raw=true" alt="Mockup: first network" width="420"> |
| Name taken, on a line under the field; the time axis over the limit (Design change 6). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/blank-errors.png?raw=true" alt="Mockup: errors" width="420"> |
| The split button with "Coming soon" gone. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/menu.png?raw=true" alt="Mockup: menu" width="420"> |
| Import, file chosen. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/import-file.png?raw=true" alt="Mockup: import file chosen" width="420"> |
| Import in progress, driven by the import's phase (decision 7). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/import-progress.png?raw=true" alt="Mockup: import in progress" width="420"> |
| Import failed (Design change 7). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/import-failed.png?raw=true" alt="Mockup: import failed" width="420"> |
| Copy a network, a row chosen. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-new-network/mockups/copy.png?raw=true" alt="Mockup: copy picker" width="420"> |
| Loading, a failed read and a pending submit: not drawn (Design change 8); sub-issues 3, 5 and 6's PRs show them. | |

## Design changes

1. **No "No project", and the Project field is not "Optional".** Every network belongs to a project, as #1672 decided (its Design change 6). *Superseded by #2150:* the list offers every project, `_unassigned` included under its own name.
   - From Home, Project defaults to the project with the latest `last_updated_at`.
   - When there is none, it defaults to New project, with Project name filled in as "Project N". N counts up past existing "Project N" names, using `nextNewName` (`frontend/src/features/forms/names.ts:36`).
   - The New project row creates the project on submit, before the network. If the network then fails, the project is kept for a retry, as `frontend/src/features/networks/destination-project.tsx:42-63` does.
   - Pictures: Blank as it opens; No project yet.
2. **The name is filled in,** as "Network N", unique within the chosen project. It changes when the project changes, until the user edits it. It is selected, so typing replaces it. It is checked as it is typed against the project's names, ignoring case, and against the API's rules (`nameRefusal`, `names.ts`). The prototype shows an empty field with the placeholder "Name your network". Import names the network from the file, as drawn. Picture: Blank as it opens.
3. **A Framework select shows when `list_frameworks` answers more than one framework,** preselecting `pypsa`. The prototype hides it (D234), but the API requires a framework and Calliope is registered. With one framework, it is sent without a field. The same applies to Import. Picture: No project yet.
4. **The time axis starts on None.** The prototype starts on Define, hourly for next year, which gives 8,760 steps. Picture: Blank as it opens.
5. **Dates and labels are simplified ISO (`2027-01-01 00:00`), as #1585 decided.** The prototype's layout (variant G) is kept, but its rules are `frontend/src/features/networks/timesteps.ts`, ported as-is. The summary reads "8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00", where the prototype reads "1 Jan 2027 00:00", and labels never hold the prototype's `T`. Picture: Define.
6. **Field errors show on a line under the field,** in the prototype's `Field` pattern (`src/kit/primitives.tsx:713`) and as #1678 (Create a project from Home, PR #1941) does. The prototype draws no name error. A 409 from the API lands on the same line. Any other refusal shows the problem's `detail` above the footer, as #1941 does. The time axis keeps the prototype's red summary line. Picture: name taken.
7. **Import failure and cancel states, in the prototype's step-list pattern:**
   - **Failed:** the title becomes "Could not import {name}". The failed step is marked, the problem's `detail` is shown as received, and the footer reads Close and Choose another file.
   - **Cancelled:** the title reads "Import cancelled", with the same footer.
   - **Name taken while waiting:** a `network-exists` failure returns the dialog to the file-chosen state, with the message under Name.

   Picture: import failed.
8. **Loading and pending,** which the prototype does not draw:
   - The Project and Framework fields are disabled while their lists load.
   - The Copy picker shows placeholder rows while loading, and the problem's `detail` if the read fails.
   - Create network and Import network are disabled while their request is in flight.

## Why this is not trivial

- **The import has no phases and no cancel.**
  - `ImportStatus` is `queued`, `running`, `succeeded` or `failed` (`contracts/openapi/core-api.yaml:3085-3087`, `backend/libs/tz_ps_models/src/tz_ps_models/network_import.py:14`).
  - Reading the file and saving the network are one durable step, `_import_staged_file` (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:494-508`), so the server cannot tell Reading the file from Saving components today.
  - `ImportExecutor` has only `submit_import` (`backend/libs/tz_ps_ports/src/tz_ps_ports/executor.py:39-46`); a solve has `cancel_solve` (`executor.py:28`).
- **The copy picker has no server search.** `list_all_networks` takes only `limit`, `offset` and `sort` (`core-api.yaml:3959`). A name query comes with #1766 (Networks: browse, search and sort every network across projects).
- **frontend-next has none of the form parts.** `src/ui` has no input, label, textarea, select or segmented control (`frontend-next/src/ui/`). Input, label and textarea arrive with #1941, and select and the overlay store pattern (Zustand, mounted in `_shell.tsx`) with #1943. All of these are in #1672's open stack.
- **The split button and start cards are already built, and disabled.** `NewNetworkButton` takes `onBlank`, `onImport` and `onCopy` and is disabled without them (`frontend-next/src/features/home/new-network-button.tsx:13-23`). The start cards take `onImport` and `onBlank` (#1939).

## Decisions

### 1. One combined dialog, or the prototype's three — **Decided, then reopened**

- **Option A: three dialogs,** as the prototype draws: Blank, Import and the Copy picker, each 520px, each opened from its own menu item.
- **Option B: one dialog with tabs,** as `frontend/src/features/networks/new-network-dialog.tsx:748-770` does. This would be a Design change.

**Decided:** A, by @jdunkerley (13 Nov 2026, in design review).

**Reopened and decided:** B, by @Adam-Mould (25 Nov 2026), because users found the split awkward and asked for the legacy app's single dialog (#2513). The updated design is the screenshots in #2513: a segmented row of Blank, Import file and Copy existing under the title "New network"; Name, Description and Project shared across the tabs; the time axis on Blank only; Copy picking its source in its tab, with no second step; and no Framework field while PyPSA is the only framework. The split button stays: its main click opens the tab used last, and each menu item opens its tab.

### 2. The time-axis form — **Decided**

- **Option A:** the prototype's variant G exactly, including its `1 Jan 2027` summary and labels with a `T`.
- **Option B:** `frontend/`'s form (`time-axis-fields.tsx`), restyled.
- **Option C:** variant G's layout with `frontend/`'s `timesteps.ts` rules and simplified-ISO dates (Design change 5).

**Decided:** C, by @jdunkerley (13 Nov 2026).

### 3. Timestep labels from a CSV ("Upload CSV") — **Decided**

- **Option A:** in, as its own rung.
- **Option B:** out, hiding the option.

This is the time axis's label upload, not a CSV network import, which stays out.

**Decided:** A, by @jdunkerley (13 Nov 2026).

### 4. Framework — **Decided**

- **Option A:** hidden, always `pypsa` (the prototype's D234).
- **Option B:** shown when more than one framework is installed.
- **Option C:** always shown, as `frontend/` does.

**Decided:** B, by @jdunkerley (13 Nov 2026) (Design change 3).

### 5. Project default — **Decided**

- **Option A:** the prototype's "No project" default.
- **Option B:** no "No project". Default to the project updated last, server-side (`list_projects?sort=-last_updated_at`); otherwise New project with "Project N".
- **Option C:** as B, but "last used" is remembered per browser.

**Decided:** B, by @jdunkerley (13 Nov 2026) (Design change 1).

### 6. Names and the time axis default — **Decided**

- **Option A:** an empty name with a placeholder, as the prototype has.
- **Option B:** generated names, "Network N" and "Project N", checked as typed.

The time axis defaults to None rather than Define. There is no toast after create, as the prototype has it.

**Decided:** B and None, by @jdunkerley (13 Nov 2026) (Design changes 2 and 4).

### 7. Import progress and Cancel import — **Decided**

- **Option A:** drop "Saving components" and "Cancel import", which the API cannot do today.
- **Option B:** change the API so the prototype is drawn exactly. The import reports a phase, and a cancel stops it, removes anything it wrote and frees the name.
- **Option C:** allow cancel only while the import is queued.

**Decided:** B, by @jdunkerley (13 Nov 2026).

### 8. What Import accepts — **Decided**

- **Option A:** one `.nc` file, as the prototype draws. Several files give "Drop one file at a time."
- **Option B:** also a folder or several files, as `frontend/` does.

**Decided:** A, by @jdunkerley (13 Nov 2026). Replaced by
`2026-11-27-multi-file-import-design.md`, which allows several `.nc` files.

### 9. Entry points — **Decided**

- **Option A:** Home's split button and the first-visit start cards, plus an exported opener for the project page (#1741) and the Networks page (#1766).
- **Option B:** as A, plus dropping a file anywhere in the window to import.
- **Option C:** as A, plus a create row in the network switcher.

**Decided:** A, by @jdunkerley (13 Nov 2026). Window-wide drop stays out, matching #1672's Out of Scope.

### 10. Field validation messages — **Decided**

- **Option A:** a line under the field, the prototype's `Field` pattern and #1941's precedent.
- **Option B:** `frontend/`'s on-control border with an icon and tooltip (`frontend/src/features/forms/field-message.tsx`).
- **Option C:** the message in the top-right notch of the field's border.

**Decided:** A, by @jdunkerley (13 Nov 2026) (Design change 6).

### 11. How the API reports an import's phase and takes a cancel — **Decided**

- **Option A: a `phase` field.** `NetworkImport.phase` is `reading`, `saving` or null, set only while `status` is `running`. `ImportStatus` gains `cancelled`. `POST /imports/{import_id}:cancel` (`cancel_import`) answers the `NetworkImport`, 404 for an unknown id, and 409 `import-finished` once it has settled, or once the network it saved holds a version another write added. `status` keeps its outcome meaning, so a client that matches on it today is untouched; the cost is a second field to read.
- **Option B: more statuses.** `ImportStatus` becomes `queued`, `reading`, `saving`, `succeeded`, `failed` or `cancelled`. One field to read, but every client that tests for `running` (`frontend/src/features/networks/network-import.ts`, the SDK's poll) changes, and `running` leaves the contract.
- **Option C: `DELETE /imports/{import_id}` cancels,** with either A or B for the phase. This is REST's usual verb, but a delete that keeps the record (`get_import` still answers `cancelled`) reads oddly. Option A's custom method matches the `:import` and `:copy` verbs the contract already uses (`core-api.yaml:4206`).

Under any option, the durable workflow splits `_import_staged_file` into a read step and a save step (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:494-508`), and a cancel follows `cancel_solve`'s order (`backend/libs/tz_ps_ports/src/tz_ps_ports/executor.py:28-34`): record the outcome, then tell the executor. A running import stops at its next step boundary, and anything it wrote is deleted. A cancel is refused with 409 `import-finished`, and changes nothing, when the network the import saved holds a version another write added; that network is never deleted (owner, 14 Nov 2026). The cancel's delete is conditional: it names the version its check read as the network's current version, and the warehouse refuses it with `VersionConflictError` under the delete's own lock or transaction, so a version written between the check and the delete keeps the network and the import stays cancelled (owner, 14 Nov 2026). The delete also names the import as the current version's `authoring_import_id`, because PostgreSQL numbers a network's versions from 1 again when the network is deleted and added again under its name, so the version id alone would let the delete remove that replacement. The delete runs in the workflow's outcome step, which DBOS retries on a raise (four attempts, 1, 2 and 4 seconds apart), so a short storage failure there still frees the name. An outcome step that fails every attempt ends the workflow in error and leaves the network; the start-up sweep then reads each cancelled import not yet marked cleaned up (`ImportStore.list_cancelled_to_clean_up`) whose workflow cannot run again, and makes the same guarded delete (`ImportSteps.discard_cancelled_network`), so a cancel leaves nothing behind once storage recovers and the server restarts. The outcome step and the sweep each mark the import cleaned up (`ImportStore.mark_cleaned_up`) once the network is deleted, kept for another write's version, or was never saved, so a later start-up does not read that import again (owner, 15 Nov 2026). A refused delete that names the import says the network was replaced by another import, rather than quoting two version ids that can be equal (owner, 15 Nov 2026).

**Recommendation:** A. `status` keeps meaning the outcome, as `Network.status` does, and the custom method matches the contract's other verbs.

**Decided:** A, by @jdunkerley (13 Nov 2026).

### 12. How frontend-next reads a CSV of timestep labels — **Decided**

Raised by sub-issue 4 (#1949) while building. `frontend/`'s reader (`frontend/src/features/series/csv.ts`) is built on `papaparse` 5.7.0 (with `@types/papaparse` 5.5.2) for delimiter guessing (`,` `;` tab `|`), a decimal-comma heuristic, quoted cells and row-numbered parse errors. `frontend-next/` has no CSV reader and neither package. The label rules on top (`readLabels`, header detection, "Row N repeats x from row M.", `unguardFormula` from `frontend/src/lib/formula-guard.ts`) are plain TypeScript and port as they are.

- **Option A: add `papaparse` and `@types/papaparse` to `frontend-next/`,** pinned as `frontend/` pins them, and port `csv.ts` as it is. The reading rules stay identical to `frontend/`'s (Decision 2 and 3's intent). Costs one runtime dependency; `frontend-next/CLAUDE.md` asks the PR to say why the platform falls short.
- **Option B: a small reader in `frontend-next/` with no dependency,** covering quotes, BOM, CRLF and a delimiter guess. No new package, but it will not match `frontend/`'s rules exactly, and each difference becomes a Design change.

**Recommendation:** A. Decision 3 asks for `frontend/`'s reading rules, and the series editor will need the same reader when it comes to frontend-next.

**Decided:** A, by @jdunkerley (13 Nov 2026).

### 13. What the build of #2513 settled — **Decided**

Raised in review of #2520: discrepancies the updated design does not draw, or behaviour that `frontend/` or the issue had otherwise.

- **Where a copy goes:** into the shared Project field, which defaults to the entry point's project or the project updated last, as `frontend/`'s copy mode does (`frontend/src/features/networks/new-network-dialog.tsx:473`). The old Make a copy defaulted to the source's project.
- **Copy with nothing to copy:** the list reads "No networks to copy yet.", in the list's own empty-state pattern.
- **Version to copy:** lists the real versions (`v2 · Current · title`), with the chosen source's name and project beside it, where the design shows a placeholder "Latest".
- **Title and footer:** the house `DialogTitle` and `DialogFooter`, not the design's 18px title and tinted footer.
- **A name refused with a 409 stays refused across a tab switch** while the name and project are unchanged, since it stays true. This departs from #2513, which clears every refusal on a switch; other refusals are still cleared.
- **Description on Import and Copy** sets the network's own description as well as its first version's, as Blank does. Blank leaves the version's to the request note.
- **Framework on Copy** never shows, since a copy keeps the source's framework.

**Decided:** as above, by @Adam-Mould (25 Nov 2026).

## Changes by package

### Backend: the import (contract `contracts/openapi/core-api.yaml`, `tz_ps_models`, `tz_ps_datawarehouse`, `tz_ps_durable_runner`, `tz_ps_http`)

- Per decision 11 (A): `NetworkImport.phase`, `ImportStatus.cancelled`, `cancel_import`, and `ImportExecutor.cancel_import(import_id)`.
- The durable workflow splits the read and the save into two steps, recording the phase before each. A replay re-reads the staged file, as it does today. A step that raises after the import is marked running settles it with an `unknown` failure, rather than leaving it to the start-up sweep.
- `NetworkWarehouse.delete` takes `expected_version_id`, as `rename` does, and `expected_import_id`, on every backend (JSON, git and PostgreSQL) and through both wrappers: a delete whose network is no longer at that version, or whose current version that import did not write, raises `VersionConflictError` and deletes nothing. `Project.delete_network` passes both through. The `DELETE` route takes no `If-Match` yet.
- A cancel records the outcome, then tells the executor. A queued import never starts. A running import stops at its next step boundary, and anything it wrote is deleted, freeing the name, unless the network it saved holds a version another write added: then the cancel is refused with 409 `import-finished`, and a cancel that came first keeps the network, through the warehouse's conditional delete. The staged file is deleted.
- The Gherkin features run on every warehouse.

### Frontend (`frontend-next/`)

- **Overlays:** `src/features/networks/use-new-network.ts` (a Zustand store, per #1672's overlay rule, named `use-*.ts` as lint requires of a hook) holds `{isOpen, tab: "blank" | "import" | "copy", project?, open(tab?, project?), setTab(tab), close()}`; `tab` outlives a close, so `open()` with no tab reopens the one used last. One `NewNetworkDialog` (`new-network-dialog.tsx`, decision 1 reopened) is mounted once in `src/routes/_shell.tsx`. Its tabs are `src/ui/tabs.tsx` (shadcn, Base UI). Each tab is a panel (`blank-network-panel.tsx`, `import-network-panel.tsx`, `copy-network-panel.tsx`) mounted on its first visit and kept, so its file, source or time axis survives a switch; Name, Description and Project come from one `useNewNetworkFields` the panels share. The project page and the Networks page call `open` with their project when those epics build them.
- **Time axis:** `src/features/networks/time-axis/`, holding `timesteps.ts` ported from `frontend/` as-is with its tests, `TimeAxisFields` in variant G's layout, and a segmented control added to `src/ui` (`toggle-group` from shadcn, restyled).
- **Blank:** `blank-network-panel.tsx`, holding Name, "+ Add description", Framework when needed, Project and Project name, and the time axis. It uses TanStack Form, calls `create_project` when New project is chosen, then `create_network`, then goes to the network's Overview. On success it invalidates `list_all_networks`, `list_projects` and the project's networks.
- **Import:** `import-network-panel.tsx` uploads with `import_network`, polls `get_import` every 1,000 ms until the import settles, and calls `cancel_import`.
  - Continue in background closes the dialog and keeps polling. When the import ends it toasts "Imported {name}", described as "N buses · N lines · N snapshots", with an Open action, as drawn.
  - In the dialog, success opens the network.
  - The file is checked on the client: `.nc` only, at most 1 GiB (`frontend/src/features/networks/network-import.ts:25-34`).
- **Copy:** `copy-network-panel.tsx` reads `list_all_networks?sort=-updated_at` page by page and filters by name on the client until #1766's name query lands. A chosen row shows "Version to copy", names the copy "Copy of {source}", and Copy network calls `copy_network` with the shared fields. `make-copy-dialog.tsx` stays for a network's own Make a copy (#1943).
- **Home:** wires `NewNetworkButton` and `StartCards`, and removes "Coming soon". Copy a network… shows only when `list_all_networks` reports `total > 0`.
- **Words** come from the prototype and go through Lingui.

## Test plan

A good test drives the public seam and asserts what a user or an API client sees.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A running import reports `reading` then `saving`, then `succeeded` with a null phase | Gherkin, `backend/tests/features/`, every warehouse |
| Cancelling a queued or running import leaves no network and frees the name; cancelling a finished one is 409 `import-finished` | Gherkin. Hardest case: a cancel that lands during `saving` leaves no network |
| Hourly for 2027 gives labels `2027-01-01 00:00` … `2027-12-31 23:00`, and the over-limit line blocks Create | `timesteps.ts` tests ported from `frontend/`; a component test of `TimeAxisFields` |
| Blank opens with "Network N", the project updated last, and None; it creates and lands on Overview | Route test with MSW (the SDK's handlers) |
| With no projects, Create makes "Project 1", then the network in it | Route test. Hardest case: `create_network` fails after `create_project`; a retry reuses the project |
| A taken name shows on the line under Name as it is typed and after a 409, keeping what was typed | Component test |
| Framework shows only when `list_frameworks` answers two | Component test |
| Import walks Waiting → Reading the file → Saving components → Done from `get_import`, and Cancel import calls `cancel_import` | Component test with fake timers |
| Copy filters by name, and Next opens Make a copy with the chosen source | Component test |
| Each journey against a real backend, light and dark at 1440×900 | Playwright on frontend-next's E2E set-up |

## Out of Scope

- **Importing a network from CSV:** a later epic.
- **Window-wide drop to import:** left out, as #1672 decided.
- **Folder and bulk import:** decision 8.
- **The Demo network card:** #675 (Ship curated sample networks to open, copy and solve).
- **New network on the project page and the Networks page:** #1741 (Project page) and #1766 (Networks), which call this epic's opener.
- **A create row in the network switcher:** not filed.
- **Server-side search in the Copy picker:** #1766.
- **Snapshot weightings on a new network:** #1526 (Keep snapshot weightings, show them and solve with them).
