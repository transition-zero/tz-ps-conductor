# Home: see your latest projects, networks and runs at a glance

The design of epic #1672. Owner: @Adam-Mould

This document holds the design, and epic #1672 records every decision.

## Problem Statement

In the redesigned app, the Home page is a placeholder that reads "Composer". Someone opening Composer has no way to see what they worked on last, which solves are still running, or where their projects are. The current app sends them straight to the projects list, sorted by name, so the network they edited a minute ago can be anywhere. A first-time user sees an empty list with no clue what to do next.

## Solution

Home shows three things, newest first: the four latest runs and how each went; up to six projects, the one touched last first; and the six networks updated last, across every project, with their buses, lines, generators, snapshots and last solve. From a row you can open, rename, copy or delete a network; from a card, open, rename or delete a project; and New project creates one. A first-time user sees "Build your first network" with the ways to start, and keeps the New network and New project buttons. Making a network (New network and its menu: Import a network…, Blank network, Copy a network…) is drawn but switched off with "Coming soon" until its own epic lands. Moving a network to another project follows this epic, as #1680, once the server can move one. Not on Home: Quick look, a "View all" for networks, and a Demo network.

## Screenshots

From the design prototype (`src/pages/home/`), 1440×900.

| Light | Dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/home-light.png?raw=true" alt="Home, filled, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/home-dark.png?raw=true" alt="Home, filled, dark" width="420"> |
| Home with runs, projects and networks. Composer drops the Networks "View all" (Design change 1). | The same, dark. |

| State | |
| --- | --- |
| Scrolled: the header sticks and shrinks above the Networks table. Composer has no eye button on the row (Design change 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/home-scrolled.png?raw=true" alt="Home scrolled to the Networks table" width="420"> |
| First visit, as the prototype draws it. Composer keeps the New network split button beside New project and drops the Demo network card (Design changes 2 and 3). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/first-visit-light.png?raw=true" alt="First visit, light" width="420"> |
| The New network menu. Composer disables the whole split button with "Coming soon", so the menu does not open (Design change 4). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/new-network-menu.png?raw=true" alt="New network split button menu open" width="420"> |
| A network row's ⋯ menu. Composer drops Quick look, and adds Move to project… only once the server can move a network (Design change 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/network-row-menu.png?raw=true" alt="Network row actions menu" width="420"> |
| A project card's ⋯ menu | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/project-card-menu.png?raw=true" alt="Project card actions menu" width="420"> |
| New project | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/new-project.png?raw=true" alt="New project dialog" width="420"> |
| Rename network | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/rename-network.png?raw=true" alt="Rename network dialog" width="420"> |
| Make a copy. Composer's project list has no "No project" (Design change 6). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/make-a-copy.png?raw=true" alt="Make a copy dialog" width="420"> |
| Delete a project that holds networks: type its name | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-home/delete-project.png?raw=true" alt="Delete project dialog with typed confirmation" width="420"> |
| Delete a network: as Delete a project above, without the typed name, reading "This cannot be undone. The network and all its versions are removed." | |
| Loading and a failed read: not drawn. Each section shows placeholder cards or rows, then the server's `detail` in that section alone (Design change 7); sub-issue 3's PR shows it. | |
| The Unassigned project: a project card reading "Unassigned" with no ⋯, and its networks' Project cell reading "Unassigned" (Design change 8); sub-issues 3 and 4 show it. | |

## Design changes

Logged in the team's "Composer Design Drift" page for the designer's review, except 6.

1. **Networks has no "View all".** The prototype links to `/networks`, a page Composer has not built; it comes with the Networks overview epic. Projects keeps its "View all" to `/projects`. Picture: Home, filled.
2. **First visit keeps the New network split button.** The prototype hides it when there is nothing yet; the owner and the designer agreed to keep it, so the page does not change shape once there is work. Picture: First visit.
3. **No Demo network card.** Composer has no API to create its sample network; curated samples are #675 (Ship curated sample networks to open, copy and solve). Picture: First visit.
4. **New network (both halves of the split button) and the first-visit start cards are disabled, with a "Coming soon" tooltip,** until the New network epic wires them; a button that does nothing would read as broken. Picture: New network menu.
5. **No Quick look:** no eye button on a row and no Quick look in its ⋯ menu; Quick look is its own epic. Pictures: Scrolled; row menu.
6. **Make a copy offers no "No project".** Every network belongs to a project (owner's decision). The project defaults to the source's; the list omits the Unassigned project; a source in it defaults to the project, other than Unassigned, with the latest `last_updated_at`, or to a new "New Project 1" (the number counting up past existing "New Project N" names) when there is none. Not logged as drift, by the owner's call. Picture: Make a copy.
7. **Loading and error states,** which the prototype does not draw: placeholder cards or rows per section, and a failed read shows the problem's `detail` inside that section only, so one failed read does not blank the page. Picture: the Loading row.
8. **A network in the Unassigned project reads "Unassigned"** in the Project column, the glossary's word, not the prototype's "No project". The Unassigned project gets a card reading "Unassigned", so its networks can be reached, shown only while it holds networks and with no ⋯ menu (the API refuses to rename or delete it). Picture: the Unassigned row.
9. **Last solve is Queued or Running while the network's latest run is unfinished, and otherwise the current version's outcome:** Succeeded, Failed, Infeasible, Invalid or Not run. Queued and Running come from `NetworkSummary.unfinished_run_status`, the outcome from `NetworkSummary.status`. The prototype reads each network's latest run, so it also shows Cancelled, and keeps Succeeded after an edit. Picture: Home, filled.

## What makes it hard

- **No network says when it last changed.** `Network` carries only `created_at`, "when the network's first version was recorded" (`contracts/openapi/core-api.yaml`), and `NetworkRecord.created_at` "never moves" (`backend/libs/tz_ps_models/src/tz_ps_models/network.py`). The current version's own `created_at` is on `NetworkRecord.version` (`VersionInfo`, `backend/libs/tz_ps_models/src/tz_ps_models/version.py`).
- **A project's `updated_at` does not move when a network in it is saved.** It moves only on a description change or a rename (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/postgresql/project_warehouse.py`), and `list_projects` sorts by name (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py`). Ordering projects by last updated has to read their networks.
- **No API lists networks across projects,** and a project's list returns full bodies, each with its whole time axis (`timesteps`, 8,760 labels for an hourly year). The warehouse can already list every project's records in one pass (`list_records(project=None)`, `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py`).
- **Deleting a network keeps its runs.** `delete_network` says "Runs that solved it are kept" (`contracts/openapi/core-api.yaml`), and a run's `network` holds only `{project, name, version_id}`, so Recent runs cannot tell a deleted network from a live one without a read per card.
- **`frontend-next/` has no grid and no SDK on `main` yet.** `frontend/` wraps AG Grid 36 in `frontend/src/lib/data-grid/`, which is never imported across (`frontend-next/CLAUDE.md`). The SDK arrives with #1561 (frontend-next: SDK and the test chassis), as the shared package of #1667 (Share the frontend SDK as a frontend-sdk package).

## User Stories

1. As a modeller, I want Home to list the networks I updated most recently, across every project, so that I can return to my work in one click.
2. As a modeller, I want a network I just solved to count as updated, so that its new results are at the top.
3. As a modeller, I want each network row to show its project, its buses, lines and generators, its number of snapshots, its last solve and when it was updated, so that I can tell similar networks apart.
4. As a modeller, I want the last solve to read Queued or Running while the network is solving, and otherwise how the solve of its current version went, Succeeded, Failed, Infeasible, Invalid or Not run, so that I know which networks are solving and which have results.
5. As a modeller, I want to click a network row to open the network, so that I can carry on editing it.
6. As a modeller, I want to click a row's bus, line or generator count to open that component type's table, so that I land where I want to edit.
7. As a modeller, I want up to six projects on Home, the one with the latest change first, each showing how many networks it holds and when it was updated, so that I can see where activity is.
8. As a modeller, I want a project I just edited a network in to come first, even if the project itself was not changed, so that the order matches my work.
9. As a modeller, I want "View all" beside Projects to take me to every project, so that Home stays short.
10. As a modeller, I want to click a project card to open the project, so that I can see its networks.
11. As a modeller, I want the four latest runs on Home, each with its network, its state and how long ago it started, so that I see what finished and what is still going.
12. As a modeller, I want a running or queued run's card to change to its result without reloading, so that I can watch it from Home.
13. As a modeller, I want to click a run's card to open its network, so that I can look at what it did.
14. As a modeller, I want a run whose network was deleted to still show, and opening it to say the network is not found, so that the list is honest.
15. As a modeller, I want to create a project from Home with a name and a description, and land on it, so that I can organise new work.
16. As a modeller, I want a project name that is taken to be refused on the name field when I submit, so that I can fix it without losing what I typed.
17. As a modeller, I want to rename a network or a project from its ⋯ menu, so that I can fix a name without opening it.
18. As a modeller, I want to make a copy of a network from its row, choosing the project, the name and the version to copy, so that I can try a variant.
19. As a modeller, I want Make a copy to propose the source's project, so that a variant lands beside its original.
20. As a modeller, I want to delete a network from its row after one confirmation, so that I can clear out old work.
21. As a modeller, I want deleting a project that holds networks to ask me to type its name, and to say how many networks go with it, so that I cannot delete work by accident.
22. As a modeller, I want a network row's menu to offer Move to project once Composer can move networks, so that I can file it elsewhere and keep its history.
23. As a first-time user, I want Home to say "Build your first network" and show the ways to start, so that I know what to do.
24. As a first-time user, I want New network and New project at the top, as they are once I have work, so that the page does not change shape later.
25. As a user, I want New network and the start cards to say "Coming soon" while they cannot be used, so that I am not left clicking a button that does nothing.
26. As a user, I want Home's heading and buttons to stay at the top as I scroll, so that New network and New project are always in reach.
27. As a user, I want each section to show placeholders while it loads, and its own error if it fails, so that one failed read does not blank the page.
28. As a user, I want Home to match the redesign in light and dark, so that it looks like the rest of the app.
29. As an API client, I want to list the most recently updated networks across every project in one request, with light summaries, so that I do not fetch each project's full networks.
30. As an API client, I want each network to say when it was last updated, so that I can order and show networks by it.
31. As an API client, I want to list projects ordered by when they were last updated, with each one's network count, so that I can show a project overview in one request.

## Implementation Decisions

### Backend (`tz_ps_http`, contract `contracts/openapi/core-api.yaml`)

- **`Network.updated_at`** (contract change): required, `date-time`, the `created_at` of the version the body reports (`record.version.created_at`). A version a solve wrote counts, as a saved one does. On every route that answers a `Network`. No warehouse change: `VersionInfo` already carries it. An unversioned warehouse keeps one version, dated when the network was created, so there `updated_at` never moves. Why, over each client reading the versions list: one field beats one request per network.
- **`GET /networks`, operation `list_all_networks`** (contract change): tag `networks`; answers `NetworkSummaryPage` `{items, total, limit, offset}`, ties by project then name. Parameters `PageLimit` (`limit`, default 50), `PageOffset` (`offset`, default 0) and `sort`, `name` (default, by project then name) or `-updated_at` (newest first), as `list_projects` takes it. A `NetworkSummary` is `{project, name, framework, created_at, updated_at, version_id, status, unfinished_run_status, component_counts, snapshot_count}`, with no `timesteps`, `metadata` or `constraints`. Read through `list_records(project=None)` in one pass and sorted in the route, as `list_networks` does. Search is left to the Networks overview epic, which adds a query parameter to this operation. Why, over fanning out `list_networks` per project: one request, and no time axis per network.
- **`list_projects` ordered by last updated** (contract change): `Project` gains `network_count` (integer) and `last_updated_at` (`date-time`, the later of the project's `updated_at` and its networks' `updated_at`). `list_projects` takes `sort`, `name` (default, today's order) or `-last_updated_at`; it already takes `limit` and `offset`. Computed in the route from one `list_records(project=None)` pass grouped by project. `get_project` reports both fields too. Why, over making a network save move the project's `updated_at`: `updated_at` keeps its meaning ("when the project was last written").
- **`NetworkSummary.status`** (contract change, #1748): required, the `status` of the version the summary reports, as `Network.status`. This is the network's last solve: the outcome of its current version, not its latest run, so a network saved after a solve reads `not_run`. Why, over `list_runs?project=&network=&limit=1` per row: last solve is the state of the current version, and one field beats a request per network.
- **`NetworkSummary.unfinished_run_status`** (contract change, #1748): required, `queued`, `running` or null. The status of the network's latest run while it is unfinished, the run `list_runs?project=&network=&limit=1` answers, and null once it ends or when there is none, so a client opts in to polling only the networks where it is not null. `Runner.read_unfinished_run_statuses` finds the unfinished runs in one query (`RunFilter.is_in_flight`, a run whose latest job has not ended), places each under its network's current name, and reads the latest run, through the same name spans `list_runs` uses, only for the networks on the page; it loads the rename aliases once per listing. A latest run submitted before the network was created belongs to a deleted network of the same name, whose run a delete does not cancel, so it is left out; `list_runs` still lists it. Why a field of its own, over widening `status` with `queued` and `running`: `status` keeps meaning what `Network.status` means, and a row can show Running and its last outcome together.
- `list_runs` already takes `limit` with no `project`, newest first: no change.
- Both `frontend/` and `frontend-next/` regenerate the SDK: `make -C frontend-sdk api` once #1667 lands, otherwise each tree's `make api`.

### Frontend (`frontend-next/`)

- **Data grid, `src/components/data-grid/`:** the foundation of `frontend/src/lib/data-grid/`, ported under its own names, so the rest of that wrapper (cell ranges, copy and paste, editors, CSV export, selection, the quick filter) drops into the same files when the components grid and the series tables need it. It brings the edition seam (`edition.ts`: Community modules now, the one file a licensed build replaces), one global registration of AG Grid's modules from `main.tsx` and `src/test/setup.ts`, the edition-neutral `DataGridColumn` (an allow-list of `ColDef` keys, plus `filter`, `groupBy`, `numeric` and `cellClass`), the theme from `src/styles.css` tokens (light and dark, in the prototype's panel look), `configureGridForTests`, and `DataGrid` with `aria-label`, `columns`, `rows`, `rowId`, `empty`, `fitRows`, `rowClasses` and `onRowOpen`. It also names the grid, opens a row or follows a cell's link on Enter, and puts AG Grid's own text through Lingui. It is the one directory under `src/components`, and `frontend-next/CLAUDE.md` records it under Grids. `ag-grid-community` and `ag-grid-react` `^36`, as in `frontend/`. Lands alone as its own PR (#1722). Why port rather than a thin `ColDef` table: the design's components and series grids need ranges, copy and paste, grouping and editors, which `frontend/` already builds on Community; keeping its API lets them come over as they are. Why AG Grid over TanStack Table: component editing needs it anyway, and one engine keeps one look and one keyboard model.
- **Sorting is off on Home's table,** as the prototype draws it: sorting six rows would read as sorting every network. The table supports it for the Networks overview page.
- **Route:** Home stays at `src/routes/_shell/index.tsx` (today's placeholder), wiring only; its loader prefetches through features. Adds a stub leaf `src/routes/_shell/projects/$project.tsx` that shows the project's name and "Coming soon". #1571's route skeleton owns the layouts and the network routes (`/projects/$project/networks/$name`, `.../components/$type`, and their Not found); this epic adds leaves only.
- **Features:** `src/features/home/` (the page, Recent runs, the start cards), `src/features/projects/` (project cards, New project dialog, project ⋯ menu, Rename and Delete dialogs), `src/features/networks/` (the Networks table's columns and cells, the network ⋯ menu, Rename, Make a copy and Delete dialogs). The dialogs live in features so the Networks and project pages reuse them.
- **Overlays (convention):** an overlay opened from more than one place is mounted once in `src/routes/_shell.tsx` and opened through a Zustand store in its feature; one opened from one place keeps local state. The store holds which overlay is open and with what; server data stays in TanStack Query. Make a copy is the first: the network ⋯ menu opens it here, and Quick look's footer opens it in #1684 (Quick look: see a network's facts without opening it). Rename and the Deletes stay local to their ⋯ menus, which every table reuses. `zustand` `^5` arrives with #1679 (Rename, copy and delete networks and projects from Home), whose PR says why the platform falls short, and the rule goes into `frontend-next/CLAUDE.md` there. Why, over local state per page: the prototype opens about eight overlays from many places, mounting Make a copy alone in seven files. Why, over a hand-rolled `useSyncExternalStore` store: Zustand holds callbacks and several fields (a delete's after-success step, Save's options), and it is the team's pattern in tz-frontend2.
- **Counts:** 4 runs (`list_runs?limit=4`), 6 projects (`list_projects?sort=-last_updated_at&limit=7`, dropping `_unassigned` only when its `network_count` is 0, keeping 6), 6 networks (`list_all_networks?sort=-updated_at&limit=6`). Runs lay out four to a row, projects three.
- **Run words,** on Recent runs: Composer's (`frontend/src/features/runs/run-status.tsx`): Queued, Running, Succeeded, Failed, Cancelled, with a status dot. No objective.
- **Last solve:** Queued or Running, with the dots of `frontend/src/features/runs/run-status.tsx`, while the row's `unfinished_run_status` is not null; otherwise the row's `status`, the outcome of the network's current version, Succeeded, Failed, Infeasible or Invalid with a status dot (success, danger, warning, danger, as `frontend/src/features/networks/network-status.tsx`), or Not run in faint text with no dot, as the prototype draws it. A row whose `unfinished_run_status` is not null takes its run's status from its own `list_runs?project=&network=&limit=1` from then on, the query #1571's run pills make, until that run ends. #1741 and #1588 read the same fields.
- **Polling:** a runs query refetches every 5,000 ms (`RUN_POLL_MS` in `frontend/`) only while a run it holds is Queued or Running, through one `refetchInterval` function that answers `false` otherwise. Recent runs' `list_runs?limit=4` and the `list_runs?project=&network=&limit=1` of each row whose `unfinished_run_status` is not null use it, so only the networks with an unfinished run are polled, never the network list. When a row's run ends, the network list is refetched once for its outcome and `updated_at`. Nothing settled is polled.
- **Links:** a network row and a run card open `/projects/$project/networks/$name` (Overview); a count opens `.../components/$type`; a project card opens `/projects/$project`. A run card always links: a deleted network lands on #1571's Not found. A run with `network: null` (one that read a handover, not a stored network) shows "Workflow run" and does not link.
- **Columns:** Name, Project, Buses, Lines, Generators (each from `component_counts`, 0 when absent), Snapshots (`snapshot_count`), Last solve, Updated (relative, through `i18n.date()`), and ⋯. The Project column shows "Unassigned" for `_unassigned`.
- **Project cards:** name, then "N networks · Updated …" from `network_count` and `last_updated_at`. A card's ⋯ appears on hover or focus. `_unassigned` reads "Unassigned", shows only while it holds networks, links to `/projects/_unassigned`, and has no ⋯.
- **Header:** "Home" with the New network split button and New project at the end. Sticky to the top of the scroll area; once stuck it shrinks the title from 30 to 22 px and gains a bottom hairline, through an `IntersectionObserver` on a zero-height sentinel.
- **New network stub:** both halves of the split button are disabled with a "Coming soon" tooltip and the menu does not open; the button and each menu item (Import a network…, Blank network, Copy a network…) take an `onSelect` prop the New network epic supplies.
- **First visit:** shown when `list_all_networks` reports `total: 0` and `list_projects` holds no project but `_unassigned`. The heading "Build your first network" and two start cards (Import a network, ".nc file"; Blank network, "Empty network"), disabled with "Coming soon" and an `onSelect` prop each; the header is unchanged. No Recent runs, Projects or Networks sections.
- **Forms and fields:** the dialogs (New project, Rename, Make a copy, and Delete project's typed name) hold their state in TanStack Form, as `frontend-next/CLAUDE.md` asks. `@tanstack/react-form` arrives with #1678 (Create a project from Home), whose PR says why. Their fields are shadcn's `input`, `textarea` and `label`, restyled to the tokens and added in #1678's own PR, not a separate one (owner, 13 Nov); #1679 reuses them.
- **New project:** name (required) and description; Create project is disabled until the name holds text; Enter submits; `create_project`; a 409 shows "A project of that name already exists." on the name field; success toasts "<name> created" and opens the project.
- **Rename (network and project):** one dialog, name preselected, Rename disabled while unchanged or blank; a 409 shows on the field. `update_network` / `update_project`.
- **Make a copy:** project, name (default "<source> · copy"), and From version (`list_network_versions`, current first; hint "Copies that version's inputs. Drafts, results and History stay with the original."). `copy_network` with `project`, `name`, `version_id`. Project default per Design change 6; a "New Project N" is created with `create_project` on submit. Success opens the copy. Opened through `useMakeCopy` (`src/features/networks/make-copy-store.ts`, `{source, open, close}`), the dialog mounted once in `src/routes/_shell.tsx`.
- **Delete network:** one confirm, "This cannot be undone. The network and all its versions are removed." `delete_network`.
- **Delete project:** with no networks, one confirm, "This cannot be undone. The project and its description are removed."; with networks, "This deletes <name> and its N networks, with all their versions. It cannot be undone." and a field "Type <name> to confirm". `delete_project`, with `cascade=true` when it holds networks. Deleting from Home stays on Home.
- **After any write,** Home's queries are invalidated, so its sections refresh.
- **Move to project:** not in this epic. #1680 (Move a network to another project from Home) adds the ⋯ item, in the prototype's look (`MoveToProjectDialog`), once #1145 (Move a network to another project, keeping its history and runs) gives the API.
- **Empty sections:** past first visit, a section with nothing to show is not shown, as the prototype does (no runs: no Recent runs; no project card to show: no Projects).
- **Loading and errors:** per section, four placeholder cards (runs), three (projects) or six placeholder rows (networks) while pending; on failure the section shows the problem's `detail` as received.
- **Words** come from the prototype and go through Lingui, counts with `plural`.

## Testing Decisions

A good test drives the public seam and asserts what a user or an API client sees, never a private helper.

- **Backend, the HTTP API, in Gherkin** (`backend/tests/features/`, run on every warehouse):
  - `list_all_networks` returns networks from two projects by project then name, and newest-updated first with `sort=-updated_at`; a save, then a solve, each move a network to the top; `limit` and `offset` window it and `total` counts all; a summary carries no `timesteps`; a summary's `status` reads `succeeded` after a solve and `not_run` after a later save, and its `unfinished_run_status` reads `queued` while its latest run waits, under the project's new name after a rename, and null when its latest run has ended though an earlier one waits. Hardest case: two networks updated in the same second come back by project, then name, on the git warehouse, which keeps whole seconds.
  - `Network.updated_at` equals the current version's `created_at`, and reading `?version=` an older one reports that version's.
  - `list_projects?sort=-last_updated_at` puts a project whose network was saved last first though its own `updated_at` is older; `network_count` counts its networks; an empty project orders by its own `updated_at`.
  - Prior art: `network_component_counts.feature`, `network_renames.feature`; the contract check that backend CI runs against `contracts/openapi/`.
- **Frontend, a route or component test with MSW** (Vitest, the SDK's handlers): every Zustand store reset after each test, by Zustand's Vitest guide; each section's order and links, the polling rule with fake timers, first-visit detection with only `_unassigned`, the disabled stubs and their tooltip, each dialog's validation and 409, and the cascade text. Hardest case: a project with networks needs its exact name typed; a near match ("GB zonal" for "GB zonal · 20-zone models") keeps Delete disabled.
- **Data grid:** renders rows and the given cells, opens a row by click and by Enter, takes the dark tokens under `.dark`, maps a `set` filter and `groupBy` to the edition, keeps a numeric column right-aligned, and passes an axe check. Hardest case: a click on a link inside a cell follows the link and does not also open the row. Prior art, and the tests a later port brings with it: `frontend/src/lib/data-grid/data-grid.test.tsx`.
- **End to end:** Playwright on #1563 (frontend-next: E2E)'s set-up. Each page sub-issue adds its journey against a real backend and 1440×900 light and dark baselines. Hardest case: Recent runs against a real solve moves from Running to Succeeded without a reload.

## Out of Scope

- Blank network, Import a network (file and folder) and Copy a network… from the split button: the New network epic, being shaped now, which wires this epic's disabled controls.
- Quick look: its own epic, being shaped now.
- The Networks overview page (`/networks`) and its search and paging: the Networks overview epic, being shaped now, which extends `list_all_networks`.
- The project page beyond its stub route: not yet filed.
- The Demo network card: #675 (Ship curated sample networks to open, copy and solve).
- Move to project: its API is #1145 (Move a network to another project, keeping its history and runs), and its ⋯ item and dialog are #1680 (Move a network to another project from Home), which left this epic on 13 Nov to follow #1145 (owner). Story 22 is met there.
- The top bar, the Home and Projects tabs, and the route layouts: #1571 (Frontend Next Header & Shell). Search ⌘K: #1588 (Search ⌘K: find any network or project from anywhere).
- Dropping a file anywhere on the window to import: the owner dropped it from the redesign's import.

## Sub-issues

| # | Sub-issue | Size | Blocked by |
| --- | --- | --- | --- |
| 1 | #1673 List networks and projects by when they were last updated through the API | M | none |
| 2 | #1674 A read-only data table on AG Grid for frontend-next | M | #1562 (frontend-next: tokens and theme) |
| 3 | #1675 Home shows recent runs and the projects updated last | M | #1673, #1561 (frontend-next: SDK and the test chassis), #1562 (frontend-next: tokens and theme), #1563 (frontend-next: E2E), #1716 (Open a network's tabs inside the shell) |
| 4 | #1676 Home shows the networks updated last | M | #1674, #1675, #1748, #1716 (Open a network's tabs inside the shell) |
| 5 | #1677 A first visit to Home shows how to build a first network | S | #1676 |
| 6 | #1678 Create a project from Home | S | #1675, #1677 |
| 7 | #1679 Rename, copy and delete networks and projects from Home | L | #1678 |
| 9 | #1748 Network summaries say the last solve of the current version | S | none |

Sub-issue 8 was #1680 (Move a network to another project from Home); it left the epic on 13 Nov. The open ones build as one stack, a draft PR each: #1676, #1677, #1678, then #1679 as two PRs. That is why #1678 waits on #1677 and #1679 on #1678 alone.

## Further Notes

- The design prototype (tag `handover-2026-11-05`): files `src/pages/home/HomePage.tsx`, `NetworksTable.tsx`, `RowActions.tsx`, `NewNetworkDialogs.tsx` (Start cards, Make a copy, Move), and `src/pages/projects/ProjectsPage.tsx` (`ProjectCards`). Read it for behaviour; nothing is ported from it.
- Sub-issue 2 is the one block without its own e2e step: it adds the shared data grid alone and has no route; sub-issue 4's journey and baselines cover it. Home's Networks table is `DataGrid` with `fitRows`, `onRowOpen` and `sortable: false` on each column, since the grid makes columns sortable by default.
- `_unassigned` is expected to go; first-visit detection, the Unassigned card and the "Unassigned" label are the places that know it.
- The New network, Networks overview and Quick look epics are being shaped in parallel; their links go here once they exist.
- Left by #1673 for the warehouse: `list_projects` and `list_all_networks` read every network record. On git that passes through the 32-entry `RecordCache`, so past about 32 networks each Home load reads every network cold, about three git calls each, and evicts the network page's records. Measure `GET /projects` on git with about 50 networks before Home ships; one fix is a git `list_records` that dates each network from one `for-each-ref` with committer dates. On NON_VERSIONED, `list_records` does not skip a network deleted mid-scan as `list` does, so such a delete answers 500.
