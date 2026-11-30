# Export a network to a file from the new frontend

The design of epic #2717. Its decisions are recorded on the epic. Paths are on `main` unless marked **[tag]**, which means `v0.0.1-nightly.20261126`, the last nightly with the old frontend. The screens are attached to epic #2717.

## Goal and scope

A user can write a network to a file the framework reads (PyPSA NetCDF, Calliope NetCDF) from the new frontend, follow the export, cancel it, and get the file. The old frontend did this from its network menus (`frontend/src/features/networks/network-export.ts` **[tag]**, `network-actions.tsx:80-94` **[tag]**). #2684 removed the old frontend. The new one has only a disabled placeholder.

The backend is done: the job, cancel, the file route and the failure reasons all shipped with #1659 (spec `docs/specs/2026-11-11-network-file-export-design.md`, which scoped its UI to "the old frontend only", `:30`). **This epic is frontend-only.** It changes no endpoint and no contract.

- **In:**
  - the export items in the network page's ⋯ menu, in place of the placeholder;
  - exporting the version on screen at `/versions/$version`;
  - the export's progress, Cancel, failure, "Export again" and download, in the Activity tray;
  - the export item in the networks table's row menu (Decision 1);
  - component tests, and one e2e journey that downloads a file.
- **Out:**
  - **any backend or contract change**;
  - **a format picker dialog**: no framework has more than one exportable format today (Decision 4);
  - **exporting a draft's unsaved changes**: drafts live only in the browser (`features/drafts/store.ts:38`), so the server cannot write them;
  - **a desktop save-location handler**, unless Decision 7 says otherwise.

## Why this is not trivial

- **The placeholder is pinned by two tests.** `features/shell/network-menu.tsx:199-202` draws a disabled "Export netCDF". `features/networks/network-overview.test.tsx:1493` and `features/runs/run-controls.test.tsx:487` assert it, and the app-shell spec records it as disabled for want of an endpoint (`docs/specs/2026-11-09-frontend-next-app-shell-design.md:45`).
- **None of the old helpers came across.**
  - `progress-toast`, `settle-job` and sonner are gone. The new app uses the Base UI toast manager (`ui/toast.tsx`).
  - The new `lib/save-file.ts:1-11` saves a `Blob`, which holds the whole file in memory. The old `downloadFile` **[tag]** `lib/save-file.ts:7-14` was a plain link, so the browser streamed the file to disk. The export spec rejected the `Blob` route for large results (`2026-11-11-network-file-export-design.md:119`).
- **Long jobs now live in the Activity tray, not in toasts.**
  - Imports and solves show there (`features/shell/activity-tray.tsx:33`), with rows drawn by `components/tray-row.tsx`.
  - The import rows come from a store that keeps them in localStorage (`features/networks/use-import-tray.ts:56-95`), so they outlive a reload.
  - The old export lived in one toast and was lost on navigation (`network-export.ts:30-53` **[tag]**).
- **The file can be read only once.** The server deletes it after a full download and at start-up. `has_file` says whether it is still there, and a missing file answers 410 `export-file-gone` (`contracts/openapi/core-api.yaml:3949-3955,5622-5626`). A row restored after a reload must therefore check `has_file` before it offers the file.
- **Which version is exported needs care.**
  - The request pins a version when it is submitted (`core-api.yaml:3933-3938`). With none, the server uses the current one.
  - At `/versions/$version` the menu already passes the viewed version to Make a copy… (`features/shell/network-menu.tsx:179-188`).
  - A draft is invisible to the server, so with a draft open the file holds the last saved version (`features/shell/network-menu.tsx:103` computes `drafted`).
- **What the file holds differs by framework.** A solved PyPSA version's file carries its results (`p_nom_opt`, `p`) and the objective. A Calliope file holds inputs and constraints only (export spec decisions 9 and 10).
- **The formats come from capabilities.** `network_files.formats` lists every installed format with `can_export` and its framework (`backend/src/tz_ps_conductor/capabilities.py:101-118`, `core-api.yaml:805-843`). The old filter was `exportableFormatsQueryOptions` (`features/capabilities/capabilities.ts:55-66` **[tag]**). The new app already reads the capabilities query in the same menu (`features/shell/network-menu.tsx:91`).

## Changes by package

- `frontend/src/features/networks/`:
  - `use-export-network.ts`: submits an export through the SDK's `exports` hook and lists it in the tray; a refused start toasts the server's detail;
  - `export-trackers.tsx`: `ExportTrackers`, mounted once in `routes/_shell.tsx`, polls each listed export with `refetchInterval`, as the import panel polls (`import-network-panel.tsx:94`). It saves the file in the tab that started it. After `CANT_CHECK_AFTER` failed polls it polls at `LOST_POLL_MS`, shared with the import panel, and every answered poll resets the count. A 404 `export-not-found` ends the row as failed;
  - `export-tray-row.tsx`: the rows of screen 4, and Cancel. The states are running, can't check (Stop following), failed (including the 404 row, "The export is no longer on the server."), cancelled, Exported, Ready for a row restored after a reload, and "no longer on the server" for a file gone. Export again sits on the Exported, failed and file-gone rows;
  - `use-export-tray.ts`: the store (Decision 8);
  - `export-menu-items.tsx`: the menu items, one per exportable format, or Unavailable or loading;
  - `use-exportable-formats.ts`: the formats of a framework from the capabilities;
  - the failure words and `exportableFormats` in `utils.ts`;
  - `network-menu.tsx`: the networks table's row menu takes the items (Decision 1);
  - `constants.ts`: `EXPORT_POLL_MS` and `LOST_POLL_MS`.
- `frontend/src/features/shell/network-menu.tsx`: the placeholder becomes the export items (screens 1–3, 6).
- `frontend/src/features/shell/activity-tray.tsx`: lists export rows.
- `frontend/src/routes/_shell.tsx`: mounts `ExportTrackers`.
- `frontend/src/ui/dropdown-menu.tsx`: a `tone` prop on `DropdownMenuShortcut`, for the warning-coloured "Saved version" note.
- `frontend/src/lib/save-file.ts`: a `downloadFile(url, name)` link helper beside `saveFile`.
- `frontend/src/locales/`: the new messages.
- `frontend/e2e/`: one export journey (Decision 10).
- `docs/specs/2026-11-28-network-export-in-frontend-design.md`: this design.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The ⋯ menu shows `Export as {title}` for each exportable format of the network's framework, and none when there is none | `network-overview.test.tsx`, rendered route, capabilities from MSW |
| On `/versions/$version` the export sends that `version` | `network-overview.test.tsx`, asserting the request MSW receives |
| With draft changes, the item says "Saved version" and exports the saved version | `network-overview.test.tsx` with a seeded draft |
| A started export shows a tray row with Cancel; Cancel ends it as Cancelled; a 409 `export-finished` reads the export again | `export-tray-row.test.tsx` through `ActivityTray` |
| A succeeded export in the starting tab saves the file and toasts "Exported {file}" | `export-tray-row.test.tsx`, spying on the link click |
| A restored succeeded row offers Download while `has_file`, and "no longer on the server" with Export again when not | `export-tray-row.test.tsx` with stored rows |
| Each `failure_reason` shows its words; a refused start toasts the problem's `detail` | `export-tray-row.test.tsx`, `network-overview.test.tsx` |
| The row menu on the networks table exports the current version | `network-menu.test.tsx` |
| A real PyPSA export downloads `{network}.nc` | Playwright journey against the real backend |
| The desktop app saves the file through its Save dialog | Manual check on the dmg, recorded in the PR |
