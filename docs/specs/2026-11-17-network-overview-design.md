# Network Overview: see a network's facts, constraints and history on its first tab

Epic: #2236. Its `## Decisions` section holds the settled decisions this design cites.

## Goal and scope

In `frontend-next/`, a network's **Overview** tab (`/projects/$project/networks/$name`, and `versions/$version` for an earlier version) stops being a "Coming soon" placeholder. A modeller who opens a network sees, on one page:

- its **name and description**, edited in place. The header has no actions: one ⋯ in the tab bar holds Rename…, Make a copy…, Move to project…, Export netCDF and Delete…; (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.)
- a **Network** card with a still preview of the network's map, the bus and branch counts, and Open map (epic #2489);
- its **constraints**, custom and global, read-only;
- its **version history**: the last 3 versions and a count, with Open history; on an earlier version, that version with up to two older and two newer around it;
- a **side panel** with:
  - the count of each component type, each a link, and Show all types;
  - the facts: project, copied from, version, the time axis with weightings, last solve and last updated;
  - the **installed capacity** by carrier;
- the **time axis and weightings**, edited from the side panel's Snapshots and Weightings links;
- an **Imported** tile after a `.nc` import.

The design is the design prototype (tag `handover-2026-11-05`, settings `design-settings/latest.json`), layout **"side"**:

- `src/pages/net/overview/SideOverview.tsx`: the page, the side panel and capacity;
- `src/pages/net/overview/ProposedOverview.tsx`: `OverviewHeader`, rename in place;
- `src/pages/net/OverviewPage.tsx`: the description, `ConstraintsCard`;
- `src/pages/net/overview/VersionGraph.tsx`: the history card;
- `src/pages/net/overview/MoreOverviews.tsx`: `MapHero`, of which this epic kept only the card frame; epic #2489 adds its map;
- `src/pages/home/AxisSentence.tsx`: `SetTimeAxisDialog`.

`style-lab.ts:1940` reads `sb:overview-layout-locked` and falls back to `side`, so `side` is what renders. The settings file's `sb:overview-layout: "timeline"` is a key no code reads (`latest.json:36`).

Read it for behaviour; nothing is ported from it. `frontend/src/features/networks/` is the reference implementation: `network-page.tsx`, `network-time-axis.tsx`, `edit-time-axis-dialog.tsx`, `time-axis-weightings.tsx`, `set-weightings-dialog.tsx`, `snapshot-weightings.ts`, `imported-summary.tsx`, `network-constraints.tsx` and `latest-run-card.tsx`.

**Out of scope:**
- **The map.** The Map tab's epic owns the dependency, the tile source and the coordinate question. Epic #2489 later put a preview of it on the Network card (Design change 1).
- **Editing constraints.** The constraint editor comes over later.
- **The results tile.**
- **Compare versions,** the per-row Changes button and the copies count.
- **Drafts:** no Draft badge, row or history row until drafts exist.
- **Move to project,** which waits for #1145.
- **Calliope capacity.** Mockup 9 draws ideas for it; none is decided. The component rows for any framework are decision 17's: one row per declared type.

## Screenshots

From the design prototype, 1440 wide, then Composer's mockups with this epic's decisions applied.

| Design, light | Design, dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/design/solved-light.png?raw=true" alt="Design: solved network, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/design/solved-dark.png?raw=true" alt="Design: solved network, dark" width="420"> |
| A solved network: map, constraints and version history on the left; results tile, components, facts and capacity on the right. | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/design/copy-running.png?raw=true" alt="Design: a copy with a solve running" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/design/blank.png?raw=true" alt="Design: blank network" width="420"> |
| A copy with a solve running: Copied from in the facts. | A blank network: "No buses on the map yet." |

| Composer mockup | |
| --- | --- |
| 1. A solved PyPSA network. The Network card shows the counts only, there is no results tile, and history shows the last 3 versions and a count (decisions 1, 2, 8). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/main.png?raw=true" alt="Mockup: solved network" width="420"> |
| 2. The same, dark. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/solved-dark.png?raw=true" alt="Mockup: solved network, dark" width="420"> |
| 3. A copy with a solve running. Copied from shows in the facts and on top of history. Weightings differ by kind, with a line for each. Last solve tracks the run pill (decisions 3, 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/running.png?raw=true" alt="Mockup: running copy" width="420"> |
| 4. A blank network: no axis ("Not set"), no constraints, capacity hidden. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/blank.png?raw=true" alt="Mockup: blank network" width="420"> |
| 5. An earlier version, read-only. The Overview header has no actions and no editing; the tab bar shows Restore this version and still offers Make a copy… (Design change 16). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/read-only.png?raw=true" alt="Mockup: read-only version" width="420"> |
| 6. Loading skeletons for each card, and a card whose read failed (decision 12). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/loading.png?raw=true" alt="Mockup: loading and error" width="420"> |
| 7. Just imported: the Imported tile with the values left out (decision 11). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/imported.png?raw=true" alt="Mockup: just imported" width="420"> |
| 8. Rename in place, and the ⋯ menu, dark (decisions 9, 10). The menu is the tab bar's ⋯, not the header's (Design change 10). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/menu-edit.png?raw=true" alt="Mockup: rename and menu" width="420"> |
| 9. A Calliope network: one component row per declared type (nodes, techs, tech nodes), as decision 17 settles; no global constraints. Its capacity limits are **ideas only**, not decided. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/calliope.png?raw=true" alt="Mockup: Calliope ideas" width="420"> |
| 10. The Snapshots link: Edit time axis, prefilled with the current axis (decision 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/edit-axis.png?raw=true" alt="Mockup: edit time axis" width="420"> |
| 11. The Snapshots link when series are held: why it cannot replace, the series in the way, and Slice to a range. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/axis-slice.png?raw=true" alt="Mockup: slice to a range" width="420"> |
| 12. The Weightings link: Edit snapshot weightings, with Weight by spacing. | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-network-overview/mockups/set-weightings.png?raw=true" alt="Mockup: set weightings" width="420"> |

## Design changes

1. **No map.** *Superseded by epic #2489:* the Network card previews the map, as the design draws it (`MoreOverviews.tsx:161-193`).
   - **The preview is the Map tab's first frame.** The card mounts `MapCanvas` (`frontend-next/src/features/map/map-canvas.tsx`) with `useMapDrawing` given no selection, fade or table tab: the same layers, the same fit to bounds (`FIT_MAX_ZOOM`) and the same clustering, at any bus count. Nothing of `MapView` comes along: no URL selection, inspector, context menu or controls.
   - **It is 380px tall, cannot be panned or zoomed, and is one link.** `MapCanvas` takes `interactive={false}`, and one full-size link, "Open the map", lies over it: focusable, opened with Enter, with a focus ring. It opens the Map tab through `tabLinks(...).map`, so on `versions/$version` it opens that version's Map tab. The header's "Open map →" stays.
   - **The attribution sits bottom-right, above the link,** so its links stay clickable; `MapCanvas` takes the attribution's position. The "{n} buses · {m} branches" chip sits bottom-left, where branches are lines + links + transformers.
   - **It draws the route's version, saved.** It reads `networkMapQueryOptions` for the version shown, the Map tab's query key, so the click lands on a cached response. Draft edits are not drawn, as on the Map tab. A new current version keeps the last map drawn until its own arrives.
   - **The card fetches; the canvas is lazy.** The Overview's loader does not prefetch the columns read, and `MapCanvas` comes in through `React.lazy`, so the Overview's route chunk holds no MapLibre code. A 380px skeleton, "Loading the map", holds the space until both are ready.
   - **When there is no map, text replaces it:**
     - no buses: "No buses yet." and "Add one in Components.", not a link, and no `/map` request;
     - buses but none with plausible coordinates and no bus has x or y set, or only (0, 0): "This network's buses have no coordinates" and the counts line;
     - some bus has x or y set but none can be placed as longitude and latitude: "This network's coordinates are not longitude and latitude" and the counts line;
     - a framework that declares no buses, a failed columns read, a map chunk that fails to load, or no WebGL: the counts line alone, with no error.
   - **A basemap that fails before the map loads leaves blank ground** (`BASEMAP_FALLBACK`), and the network is still drawn (owner, #2489).
   - **A compact network can open as one bubble.** The fit stops at `FIT_MAX_ZOOM` (8) and bubbles form up to `CLUSTER_MAX_ZOOM` (9), so buses a few km apart gather rather than pile up (owner, #2489).
   - A framework that declares no `buses`, such as Calliope, has no Network card (decision 17).
   - There is no bus cap: a large network clusters as the Map tab does. Quick look on Home keeps its counts and "Open map", with no preview.
   - Pictures 1 and 4 predate the preview.
2. **No results tile** (Objective · Solve time). This follows D617's own comments (`SideOverview.tsx:300,360`) over its `SHOW_RESULT_TILE = true` flag, and matches #1684's Design change 1. Picture 1.
3. **Facts wording follows #1684:**
   - "N snapshots" as a count alone (the design reads "24 hourly");
   - "Last updated" for the design's "Last edited";
   - dates in simplified ISO, as #1585 decided (`2019-01-01 00:00`).
   Picture 1.
4. **Last solve is the latest run,** "{state} on v{n}", so it agrees with the tab bar's run pill. It links to **Solve**; the design links a success to Results, which waits for Visualisation. This differs from #1684's Design change 9 (`Network.status`), because on the Overview the two sit side by side. A description, axis or weightings edit leaves Last solve alone: it still names the run and its version ("Succeeded on v6" beside "Version v8"). On an earlier version, decision 16 applies. Picture 3.
5. **A Weightings row,** which the design does not have, sits under Last snapshot whenever the network has a time axis.
   - It uses `frontend/`'s `describeWeighting` wording: "3 at every snapshot", or "1 to 168, 4 values".
   - When PyPSA's three weightings differ, it reads "Differ by kind" with a line for each.
   - It links to Edit snapshot weightings.
   - Pictures 1, 3, 12.
6. **The Snapshots count links to Edit time axis.**
   - The design opens "Set time axis" on its default sentence from all three snapshot rows (`AxisSentence.tsx:359-389`). Composer makes only the count a link.
   - The dialog uses #1945's time-axis form, **prefilled with the current axis.**
   - When input series are held, the API refuses a new axis (`409 timesteps-have-series`). The dialog then says why, lists the series in the way and offers **Slice to a range**, as `frontend/` does (`edit-time-axis-dialog.tsx:272-503`).
   - Pictures 10, 11.
7. **Constraints shows custom constraints, then global ones, read-only.**
   - The design lists only PyPSA GlobalConstraint components (`OverviewPage.tsx:274-322`).
   - Composer's custom constraints (`Network.constraints`) are shown first, each as its name and expression.
   - An empty section says so in one line. With neither kind there is one line, "No constraints."
   - "Open table →" goes to the global constraints table.
   - Pictures 1, 3, 4.
8. **Version history shows the last 3 versions and a count** ("4 more · 7 versions"); Open history holds the rest. The design shows 8 in a scrolling list (`VersionGraph.tsx:189`).
   - Every version is a row, including a version a solve wrote. The design hangs runs on the version they ran on, but Composer writes a version per solve (`NetworkVersion.authoring_run_id`).
   - The copies count and popover are dropped, because no endpoint lists a network's copies.
   - The hover Changes button and the header's Compare versions are dropped until there is a compare page.
   - On an earlier version the card shows the viewed version with up to two older and two newer around it (decision 14, revised 18 Nov 2026).
   - The ring and "version shown" mark the version being displayed: on an earlier version, that version's row, not the current one (owner, 18 Nov 2026).
   - The card is hidden on a server without history, as #1571's Design change 4.
   - Pictures 1, 3.
9. **No Draft badge, Draft row or draft history row** until drafts exist, as #1571's Design change 6 and #1684's Design change 3.
10. **One ⋯, in the tab bar, holds the network's actions; the Overview header has none** (decision 9, revised by the owner on 18 Nov 2026). On the current version it holds Rename…, Make a copy…, Move to project…, Export netCDF and Delete…; on an earlier version, Make a copy… and Export netCDF. Rename… on another tab opens the Overview with its title open for editing. **Move to project… is disabled, with "Coming soon",** until #1145. Picture 8. (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.)
11. **Loading and error states,** which the design does not draw:
   - what the route already loaded (name, description, counts, time axis) draws at once;
   - each card with its own read draws a skeleton of its own shape;
   - a failed read shows the problem's `detail` and Try again inside that card only.
   Picture 6.
12. **Installed capacity is PyPSA only.** For other frameworks it is hidden, as it is at a total of 0. Picture 9 holds the Calliope ideas, not decided.
13. **Framework gating** for the parts that are not decision 17's:
   - the Global section and its read appear only when the framework declares `global_constraints`;
   - the Weightings row appears only when the framework declares a weighting;
   - the design does not draw any other framework.
14. **On an earlier version every link keeps its `version_id`**: component rows, Open map, Open table and Visualisation go to that version's tab, as `tabLinks` builds them (`frontend-next/src/features/shell/tab-links.ts:15`). Open history goes to History.
15. **Constraints beyond five:**
   - custom constraints show the first 5, then "N more" as plain text, since there is no custom constraints page until the editor lands;
   - global constraints show the first 5, then "All N →" to the table.
16. **The tab bar's Make a copy… on an earlier version copies that version** (`copy_network` takes `version_id`, `core-api.yaml:4861`). The read-only Overview's header still has no actions.
17. **Show all types** expands the side panel's component rows. Collapsed, the rows are unchanged; expanded, the design's rows come first, then every other type the framework declares, in its order (owner, 18 Nov 2026).
18. **On an earlier version the tab bar's version switcher shows the version's title** in place of Read-only. The lock stays, a long title truncates and reads in full in the trigger's title, and the switcher's name still says read-only (owner, 18 Nov 2026).

## Behaviour `frontend/` has

`frontend/`'s network page does more than the design draws. Each item is kept, dropped or deferred here; decision 18 approved the list.

| `frontend/` behaviour | Where | Here |
| --- | --- | --- |
| Input series count beside the axis | `network-time-axis.tsx:47` | **Drop** from the panel. The Slice dialog lists the series in the way. |
| No-axis explanation | `network-time-axis.tsx:47` | **Keep** as Snapshots "Not set", which links to Edit time axis. |
| "Weightings differ from the spacing" | `time-axis-weightings.tsx:172` | **Keep**, in the weightings dialog (picture 12), not on the panel. |
| Edit time axis's "Now N steps · first to last" line | `edit-time-axis-dialog.tsx:107` | **Drop.** The design's Edit time axis dialog does not draw it. |
| Edit time axis's "No input series use the axis" line | `edit-time-axis-dialog.tsx:417` | **Drop.** The design's Edit time axis dialog does not draw it. |
| "The network has changed since this run" | `latest-run-card.tsx:44` | **Drop.** Last solve's "on v6" beside Version "v8" says it. |
| Constraint checks (errors and warnings per constraint) | `network-constraints.tsx:123` | **Defer** to the constraint editor epic. |
| Constraint result figures and binding cells | `constraint-results.tsx:62` | **Defer** to Visualisation. |
| Open statistics | `network-page.tsx:210` | **Defer** to Visualisation. Capacity links there. |
| Objective and run facts card | `latest-run-card.tsx` | **Drop** (decision 2). |
| Save as new network… | `network-actions.tsx:35-49` | **Replaced** by Make a copy. |
| Add component menu and per-type series counts | `network-components.tsx:60-153` | **Drop.** They live in the Components tab. |
| Rename by dialog | `network-actions.tsx` | **Replaced** by rename in place (decision 10). |

## Refresh after a write

Each write invalidates what it changed where it lands, with the SDK's `get…QueryKey` (`frontend-next/CLAUDE.md`). A write that saves a version changes the network's `version_id`, so:

| Write | Refreshes |
| --- | --- |
| Description | the network; its versions; Home's networks and the project's networks (`updated_at`) |
| Rename | Seeds the new name's network key from the response, navigates with `replace`, then removes the old name's keys. Refreshes Home's and the project's network lists and the network's runs under the new name. |
| Time axis or Slice | the network; its versions; its weightings; its series index and component reads (a slice cuts series); the lists |
| Weightings | the network; its versions; its weightings; the lists |
| Delete | Navigates Home first, then removes the network's keys and refreshes Home's and the project's lists, on success or failure |

A write whose values match what the network holds saves nothing (`core-api.yaml:4599-4610`). The dialogs keep Save disabled until something changes.

## Refusals and failures

- **Rename** sends `If-Match` with the version from when editing started, as the description does (`frontend/src/features/networks/network-page.tsx:99`). Each refusal keeps the draft open:
  - `409 network-exists`: "A network named {name} already exists in this project.", on a line under the title;
  - `409 version-conflict` or `412`: "{name} changed since you opened it." with Reload;
  - `422`: the problem's `detail` under the title. Names are checked as they are typed with `nameRefusal` (`frontend-next/src/features/forms/names.ts`);
  - `501 network-rename-not-supported`: the problem's `detail` under the title;
  - any other error: the problem's `detail` under the title.
  (`core-api.yaml:4597-4672`)
- **Description:** the same, without `network-exists`.
- **The network is gone:** a 404 `network-not-found` on any read throws `notFound()` through `isApiNotFound` and draws the shell's Not found. It is never a card error.
- **Delete** navigates Home before it deletes.
  - A 404 counts as deleted.
  - A 503 or any other error toasts "Could not delete {name}" with the problem's `detail`, and the lists are refreshed so the network shows again.
  - There is no success toast until the 204.
- **A card's own read fails** (anything but 404): that card shows the problem's `detail` and Try again (Design change 11).

## Why this is not trivial

- **A rename moves the page.** Once a rename lands, the old name answers 404 (`contracts/openapi/core-api.yaml:4599-4610`), and the network route's `beforeLoad` re-reads it (`frontend-next/src/routes/_shell/projects/$project/networks/$name.tsx:9-20`). The update has to seed the new key and navigate first, as #1741 specifies for projects. One warehouse answers 501 `network-rename-not-supported` (`core-api.yaml:4667`).
- **A description, axis or weightings edit writes a version,** unless the values are unchanged (`core-api.yaml:4599-4610`). The write sets the network's outcome to `not_run` and moves the version badge, the Version row and history. The latest run, and so Last solve, does not change.
- **Every read must follow the version.**
  - The read-only Overview reads `get_network?version` (`core-api.yaml:4565`) and `list_components?version`. The version layout already redirects the current version id to the plain URL (`versions/$version.tsx:34-42`).
  - Two reads cannot follow it. `get_network_snapshot_weightings` takes no `version` (`core-api.yaml:5002-5008`, SDK `frontend-sdk/src/generated/networks/networks.ts:1173`), so this needs decision 15. `list_runs` filters by network but not by version (`frontend-sdk/src/generated/model/listRunsParams.ts:58`), so this needs decision 16.
- **The time axis cannot always be replaced.** `write_network_timesteps` refuses while input series are held (`409 timesteps-have-series`, `core-api.yaml:4965`). Slice is a separate endpoint, `slice_network_timesteps` (`core-api.yaml:5414`).
- **Weightings are a separate read.** `get_network_snapshot_weightings` returns every weighting the framework declares, one value per snapshot, and 1 where none is held. A framework that declares none answers none (`core-api.yaml:5008-5012`, `NetworkSnapshotWeightings` at `core-api.yaml:1664-1677`).
- **Copied from sits only on a copy's first version** (`NetworkVersion.copied_from`, `core-api.yaml:522-530`), and is null on a file-backed warehouse. It needs `list_network_versions`.
- **Absent means 0, or not declared.** `component_counts` leaves out a type the network holds none of, and a type its framework does not declare (`core-api.yaml:444-450`). Reading an undeclared type answers 404. `timesteps` carries every label.
- **Capacity has no server statistic.** It needs whole-type reads of `generators`, `storage_units` and `carriers` (`list_components` with no `limit`, `core-api.yaml:7002`). Run measures read outputs and need a run.
- **Two sources for Last solve.** The tab bar's `RunControls` reads the latest run (`frontend-next/src/features/runs/run-controls.tsx:21-41`, `utils.ts:42`). #1684 chose `Network.status`, and this epic chooses the latest run (Design change 4).
- **Missing primitives.**
  - `frontend-next/src/ui/` has no badge, card or editable.
  - #1741 specifies `Editable` (its sub-issue 2) and `EditableTextarea` (its sub-issue 4) on Base UI. Neither is on `main`; whichever epic reaches each first adds it, per `frontend-next/CLAUDE.md`.
  - `formatObjective` is not ported.
- **The shell's ⋯ menu is all disabled.** Make a copy…, Move to project… and Export netCDF are disabled (`frontend-next/src/features/shell/network-menu.tsx:28-42`). Make a copy already works from Home (`use-make-copy.ts`, mounted in `_shell.tsx`), and the menu also shows on earlier versions (`network-tabs.tsx:54`). (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.)

## Changes by package

- `frontend-next/src/routes/_shell/projects/$project/networks/$name/index.tsx` and `versions/$version/index.tsx`: render the Overview in place of the placeholder.
- `frontend-next/src/features/networks/`:
  - `network-overview.tsx` and its cards: header, network card, constraints, version history, side panel, capacity, imported tile;
  - a shared facts component;
  - the edit time axis and set weightings dialogs.
- `frontend-next/src/features/shell/network-menu.tsx`: turn on Make a copy…, copying the version being viewed.
- `frontend-next/src/features/networks/import-network-dialog.tsx`: pass `imported` router state when it, or its toast, opens the network.
- `frontend-next/src/ui/`, restyled to the tokens:
  - `card.tsx` (sub-issue 1) and `badge.tsx` (sub-issue 5, its first consumer), each through `pnpm dlx shadcn@latest add`;
  - `editable.tsx` with `EditableTextarea`, unless #1741 has added them first (sub-issue 1): Dice UI's Editable rewritten on Base UI, as #1741 specifies.
- `frontend-next/src/locales/`: new messages.
- `docs/specs/2026-11-17-network-overview-design.md`: the spec, with sub-issue 1.
- **Contract, backend and SDK (decision 15):** `contracts/openapi/core-api.yaml`, the backend's weightings read, and the SDK gain a `version` query parameter on `get_network_snapshot_weightings` (sub-issue 2).

## Test plan

Every test renders through the Overview route with the SDK's MSW handlers. Every PR that changes the look carries light and dark 1440×900 pictures beside the mockups, as `frontend-next/CLAUDE.md` requires; the tests do not replace them.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The Overview shows name, description, counts and facts for the current version | route test on `/projects/$p/networks/$n` |
| An earlier version's Overview reads that version, offers no edits, and its links keep `version_id` | route test on `versions/$v` |
| Rename in place moves to the new URL | Overview test: edit the title, assert the location |
| Rename refusals: `network-exists` under the title; `version-conflict` or 412 with Reload; 501 and other errors as `detail`; the draft stays open | one Overview test per refusal |
| A description edit with a stale ETag shows "changed since you opened it" | Overview test with a 412 handler |
| Delete confirms and lands on Home; a 404 counts as deleted; a 503 toasts and the network is back in Home's list | Overview tests |
| A 404 on any read draws the shell's Not found | route test |
| The tab bar's Make a copy… opens Make a copy, for the version being viewed | shell test on both routes |
| History shows the last 3 versions and the right count, and is hidden without history | card test |
| Constraints shows custom then global, each with its empty line; a failed global read leaves custom showing; the Global section is absent when the framework does not declare it | card tests |
| Capacity sums finite `p_nom` by carrier, folds after the top 5, is hidden at 0 and for other frameworks, and shows an error, not a partial total, when one read fails | card tests, one with more than 200 generators |
| Snapshots opens Edit time axis prefilled, and saves a new axis | dialog test through the Overview |
| With series held, the dialog lists them and slices to a range | dialog test |
| Weightings reads as `describeWeighting` does; the dialog sets each field | dialog test |
| Weight by spacing: the last snapshot repeats the interval before it; non-date, single-snapshot and non-increasing axes are refused with their messages | dialog tests |
| A 412 in either dialog shows Reload | dialog tests |
| A Weightings write refreshes the row and the Version row | dialog test with the caches populated |
| An import opens the network with the Imported tile, from the dialog and from the background toast's Open; the tile shows every warning and the dropped-warnings notice; × dismisses it and a reload does not bring it back; a tile for another network is ignored | import dialog tests through to the Overview |
| A card whose read fails shows the problem's detail and Try again, and the rest still renders | Overview test with one failing handler |
| Decisions 13–17 | a test for each answer |
| The Network card previews the map with the counts chip; it is one link to the version's Map tab; no buses, no coordinates, a failed or 422 columns read and no WebGL each draw their text; a skeleton holds the space (Design change 1, epic #2489) | `network-facts.test.tsx` on the MapLibre double |
| Clicking the preview opens the Map tab in a real browser | `e2e/network-tabs.spec.ts` |
