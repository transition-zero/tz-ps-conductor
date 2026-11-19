# Project page

## Goal and scope

In `frontend-next`, opening a project shows a placeholder that reads "Coming soon" (`frontend-next/src/routes/_shell/projects/$project/index.tsx:4-11`). This epic replaces it with the design's project page (`/p/<project>`).

A project's page lists its networks, the one updated last first, with their buses, lines, generators, snapshots, last solve and when each was updated. A search box narrows the list by name, and any column sorts by clicking its header; the address holds both. The project's name is the page title: hover it to see a pencil, click it to type a new name in place, and nothing on the page moves while you do. Tick networks to delete several at once from a bar at the bottom of the page. The ⓘ in the header opens Project details: how many networks, when the project was created and last updated, the last solve, and a description you can edit in place. The ⋯ menu renames or deletes the project. New network makes a network in this project.

**Left out:** Move to project… (#1680, waits on the server); the row ⓘ and Quick look (#1684); Queued and Running in Last solve (#1741's Decision 1); `SelectionBar` on other pages (each adopts it when built); a server search on `list_networks` (a project's networks come in one response); the design's Last solve filter (switched off in the design); other frameworks than PyPSA.

### Screenshots

From the design, 1440×900 captured at 1280×800 unless cropped. The design has not changed since these were taken.

| Light | Dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/page-light.png?raw=true" alt="Project page with eight networks, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/page-dark.png?raw=true" alt="The same, dark" width="420"> |
| A project with eight networks, newest updated first. Composer's Last solve has no Queued or Running (Design change 6), and has no row ⓘ (Design change 5). | The same, dark. |

| State | |
| --- | --- |
| A. Hovering the title: a tint and a pencil | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/title-hover.png?raw=true" alt="Project title with hover tint and pencil" width="420"> |
| B. Editing the title. The design's input is bolder and clips the name; Composer's keeps the title's type and grows to fit (Design change 2). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/title-edit.png?raw=true" alt="Project title as an input, bolder and clipped" width="420"> |
| C. The project ⋯ menu | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/project-menu.png?raw=true" alt="Project menu with Rename and Delete project" width="420"> |
| D. Search with no match. Composer reads "Try a different name." (Design change 3). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/search-empty.png?raw=true" alt="No networks found after searching offshore" width="420"> |
| E. Two networks ticked and the selection bar. Composer's bar has Delete… only (Design change 1). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/selection-bar.png?raw=true" alt="Two rows ticked, selection bar with Move to project and Delete" width="420"> |
| F. Delete 2 networks | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/bulk-delete.png?raw=true" alt="Delete 2 networks dialog listing both" width="420"> |
| G. Project details | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/details.png?raw=true" alt="Project details drawer with description and four facts" width="420"> |
| H. Editing the description. The design uses a one-line input that scrolls; Composer's wraps and grows (Design change 4). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/details-description-edit.png?raw=true" alt="Description as a one-line input in the drawer" width="420"> |
| I. A project with no networks: the header keeps the title, ⓘ, ⋯ and New network, and drops Search networks; under it, Home's two start cards (Import a network, Blank network) without Home's "Build your first network" heading (Design change 10). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-project-page/empty.png?raw=true" alt="Empty project Test: title, info, menu and New network, then Import a network and Blank network cards" width="420"> |
| J. Loading, a failed read, an unknown project, and a refused delete: not drawn (Design changes 7, 8). Sub-issues 1 and 3 show them. | |

### Design changes

1. **The selection bar has Delete… only.** Move to project… waits for #1680, which waits on the server (`NetworkUpdate` takes only `name` and `description`). Picture: E.
2. **The title is #2205's `PageHeaderTitle`, and its input matches it.** One page header across Home, Projects and this page (#1741's Decision 4). The design's input renders bolder and clips the name; Composer's `Editable` keeps the title's type, so starting an edit moves nothing. Picture: B.
3. **"Try a different name."** The design's empty search says "or last solve", for a solve filter it has switched off. Picture: D.
4. **The description edits in a textarea that wraps and grows,** with Shift+Enter for a new line (#2248's `EditableTextarea`). The design's one-line input scrolls the text out of sight. Picture: H.
5. **No row ⓘ.** The design's Quick look button in the Name cell comes with #1684. Picture: the light page.
6. **Last solve is the current version's outcome:** Succeeded, Failed, Infeasible, Invalid or Not run, from the network's own `status`. The design also shows Queued and Running; `list_networks` carries no `unfinished_run_status` (#1741's Decision 1). A solve in progress shows in the shell's run pill once the network is open. Picture: the light page.
7. **Loading, error and unknown project.** Placeholder rows while loading, as Home's (`frontend-next/src/features/home/recent-networks.tsx:35-44`); a failed read shows the problem's `detail` in place of the table; an unknown project shows the shell's Not found. Picture: row J.
8. **Ticks clear whenever the rows change** (a search, a sort, a delete), and a delete is optimistic: the networks leave the table at once, and any the server refuses come back with a toast of its `detail`. This is #2205's Projects overview (its Design change 7). The design keeps a tick hidden by a search. #1741's Decision 2. Picture: row J.
9. **Delete project… goes to `/projects`,** the overview it was listed on (#1741's Decision 6). The design does not say.
10. **An empty project shows the start cards bare,** as the owner drew it (picture: I): the header without Search networks, then `StartCards` (`frontend-next/src/features/home/start-cards.tsx:40-67`) without its "Build your first network" heading, left-aligned under the title. Import and Blank open with this project chosen.

## Why this is not trivial

1. **A rename moves the page.** The old name answers 404 as soon as the rename is written (`contracts/openapi/core-api.yaml:4224-4227`, `update_project`). A page that refetches under the old name before it navigates shows Not found. Today's project rename on Home neither navigates nor invalidates `get_project` (`frontend-next/src/features/projects/project-card.tsx:58-69`, `use-refresh-lists.ts:7-16`).
2. **The page's rows are not Home's rows.** `list_networks` returns full `Network` rows (`core-api.yaml:1846-1852`), with `timesteps` and no `snapshot_count` or `unfinished_run_status`; Home's `NetworksTable`, `LastSolve` and `NetworkMenu` take `NetworkSummary` (`networks-table.tsx:75`, `last-solve.tsx:18`, `network-menu.tsx:24`; `core-api.yaml:1855-1880`). `list_all_networks`, which returns `NetworkSummary`, has no project filter (`core-api.yaml:4155-4170`).
3. **There is no bulk delete.** `delete_network` removes one network a call (`core-api.yaml:4678-4700`), so deleting five is five requests that can each fail.
4. **Three pieces this page needs are in open PRs:** `PageHeader`, `SelectionBar`, `ProjectMenu`, and grid sorting and selection in #2205; `Editable` in #2248; the rename-then-follow pattern (`followRename`, `removePath`) in #2249. `frontend-next/CLAUDE.md` ("UI") says a later epic waits for or merges in the first epic's primitive, never adds its own copy.
5. **#2205's `DataGrid` sorts on the server** (`comparator: () => 0`) and replaces the whole grid with `empty` when there are no rows (`data-grid.tsx:140-141` on #2205's branch). This page sorts on the client, and its no-match message sits inside the table under its header.
6. **No drawer exists in `frontend-next`** (`src/ui/`), and #1684, which also needs one, is still open.

## Changes by package

All in `frontend-next`; no backend or contract change.

- `src/routes/_shell/projects/$project/index.tsx`: `beforeLoad` awaits `getGetProjectQueryOptions(project)` (`isApiNotFound` → `notFound()`, as `networks/$name.tsx:9-20`); `loader` prefetches `getListNetworksQueryOptions(project)` with a `pendingComponent`; `validateSearch` for `search` and `sort`.
- `src/features/projects/project-page.tsx`: `PageHeader` with the title, ⓘ, `ProjectMenu`, Search networks, `NewNetworkButton`; the table; the selection bar.
- `src/features/projects/use-rename-project.ts`: #1741's Decision 5, the one rename path for the menu's dialog, the title and the drawer.
- `src/features/projects/project-menu.tsx` (#2205): `onRename` and `onDeleted` props, so this page's Rename… opens the title's inline editor and a delete goes to `/projects`; Home's cards keep today's Rename dialog.
- `src/features/networks/networks-table.tsx`: hide the Project column, sortable columns sorted on the client, and pass-through for selection.
- `src/features/networks/utils.ts`: `networkRow(network: Network): NetworkSummary`.
- `src/components/data-grid/`: client sort (AG Grid's own comparators when the caller sorts nothing on the server) and a no-rows overlay that keeps the header.
- `src/features/home/start-cards.tsx`: the heading made optional, so the project page renders the cards alone.
- `src/features/networks/delete-networks-dialog.tsx`: as #2205's `DeleteProjectsDialog`.
- `src/ui/drawer.tsx`: shadcn's Base UI Drawer (`pnpm dlx shadcn@latest add drawer`), restyled to the tokens.
- `src/features/projects/project-details.tsx`: the drawer's body.
- `src/components/search-box.tsx`: the Projects page's debounced search box, moved out so both pages share it.
- `src/features/projects/empty-state.tsx`: the Projects page's empty state, moved out so both pages share it.
- `src/lib/follow-rename.ts`: moves the page to a renamed resource's address when the person is on it, keeping any child path, search and hash.
- `src/features/networks/use-last-solve-words.ts`: the Last solve words, shared by the cell and the sort.
- `docs/specs/2026-11-18-project-page-design.md`: this design.

## Test plan

Tests go through what the user sees (`renderWithRouter`, MSW with the SDK's handlers). PR screenshots, light and dark at 1440×900, beside the design stand in for visual baselines (`frontend-next/CLAUDE.md`, "Pull requests").

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Networks list newest updated first; a header click sorts, a second reverses, a third restores; the address holds the sort | route test |
| "WIND" matches "High wind 2030", not "Cheap solar"; "offshore" shows "No networks found" / "Try a different name." under the header; a reload keeps `?search=` | route test |
| A network whose current version a solve wrote as infeasible reads "Infeasible"; one saved since reads "Not run"; no `list_runs` request | route test |
| An empty project shows Import a network and Blank network with no heading and no search; `/projects/nope` shows Not found; a failed read shows the problem's `detail` | route test |
| New network's Blank and Import open with this project chosen | route test |
| Rename… in the ⋯ opens the title's inline editor; saving lands on `/projects/<new>` with the new title, and no request goes to the old name after the rename answers; a 409 keeps the editor open with its `detail` | route test |
| Renaming from the title: Enter saves and follows; Escape restores and sends nothing; a 409 leaves the editor open with the draft | route test |
| Delete project… goes to `/projects` and toasts | route test |
| Ticking two shows "2 selected"; × clears; a search clears ticks | route test |
| Deleting 5 where 2 answer 500 removes all 5 at once, then restores the 2 with a toast | route test |
| The ⓘ opens Project details with Networks, Last updated, Created, Last solve; the description saves two lines; Escape returns focus to the ⓘ | route test, axe |
| The title does not move between preview and editing | PR screenshots (jsdom cannot measure) |
