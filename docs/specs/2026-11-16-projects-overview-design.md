# Projects: see, search and tidy every project

The design of epic #2145. Owner: @Adam-Mould

This document holds the design, and epic #2145 records every decision.

## Problem Statement

In the redesigned app, the Projects tab opens a placeholder that reads "Coming soon". Home shows only the six projects updated last, so someone with more projects has no way to see them all, find one by name, compare how many networks each holds, or clear out several old ones at once. The current app's projects list cannot delete more than one project at a time and has no paging.

## Solution

The Projects tab lists every project as cards, the one updated last first, each with its name, how many networks it holds and when it was last updated. A switch beside the search box turns the cards into a table that adds each project's description and sorts by name, network count or last updated with a click on the header. A search box narrows both views by name. Projects come 48 to a page with a pager underneath, and the address holds the search, the order and the page, so any view can be linked or reloaded. Each project's ⋯ menu renames or deletes it. In the table, ticking projects brings up a bar at the bottom to delete them together; they leave the list at once, and any the server refuses come back with a message. New project sits in the header. The page says what to do when there are no projects, when a search matches nothing, and when the list cannot be read.

## Screenshots

From the design, at 1440×900. The design's projects carry demo names; Composer shows the server's.

| Light | Dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/cards-light.png?raw=true" alt="Projects page as cards, three across, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/cards-dark.png?raw=true" alt="Projects page as cards, dark" width="420"> |
| Cards, newest updated first. Composer adds a pager under the grid when there is more than one page (Design change 1). | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/table-light.png?raw=true" alt="Projects page as a table with Name, Networks, Updated" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/table-dark.png?raw=true" alt="Projects table, dark" width="420"> |
| The table. Composer adds a Description column between Name and Networks (Design change 3). | The same, dark. |

| State | |
| --- | --- |
| A. A card's ⋯ menu, shown on hover | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/card-menu.png?raw=true" alt="Card menu with Rename and Delete project" width="420"> |
| B. The table sorted by name. Composer sorts on the server and keeps the order in the address (Design change 2). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/table-sorted.png?raw=true" alt="Table sorted A to Z with an up arrow on Name" width="420"> |
| C. Two projects ticked and the selection bar. Composer clears ticks whenever the rows change (Design change 7). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/table-picked.png?raw=true" alt="Two rows ticked, selection bar with Delete" width="420"> |
| D. The same, dark | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/table-picked-dark.png?raw=true" alt="Two rows ticked, dark" width="420"> |
| E. Delete 2 projects. Composer deletes optimistically (Design change 4). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/bulk-delete.png?raw=true" alt="Delete 2 projects dialog listing both with network counts" width="420"> |
| F. New project, Home's dialog. Composer opens it from the button only, with no `?new=project` (Design change 9). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/new-project.png?raw=true" alt="New project dialog" width="420"> |
| G. A search with no match. Composer's Empty adds Clear search (Design change 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/search-none.png?raw=true" alt="No projects found" width="420"> |
| H. No projects. Composer's Empty adds New project and keeps the search box (Design change 5). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/empty.png?raw=true" alt="No projects yet" width="420"> |
| I. At 760px wide, two cards across. Below 640px Composer wraps the search and the switch under the title (Design change 8). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-projects-overview/narrow.png?raw=true" alt="Two cards across at 760px" width="420"> |
| J. The pager, which the design does not draw (Design change 1). Sub-issue 2's PR shows it. | |
| K. Loading and a failed read, which the design does not draw (Design changes 5, 6). Sub-issue 2's PR shows them. | |
| L. A bulk delete the server partly refuses (Design change 4). Sub-issue 4's PR shows it. | |

## Design changes

1. **48 projects a page, with a pager under the list** in shadcn's pagination look: "1–48 of 130" at the start, then previous, page 1, the current page with one either side, the last page, an ellipsis for each gap, and next. Each is a link that sets `page`. Hidden when one page holds everything. The design lists every project at once. 48 fills whole rows at three and at two across. Picture: row J.
2. **Search, sort and page live in the address and run on the server.** The design filters and sorts in the browser and forgets both on reload. The order set in the table also orders the cards; with no `sort`, both are newest updated first, as the design's cards are. Picture: row B.
3. **The table has a Description column** between Name and Networks: muted, one line, cut short with an ellipsis, blank when there is none, not sortable and not searched. The design team dropped it; a project's description is the one thing that tells two similarly named projects apart. Cards stay as drawn. Pictures: the table rows.
4. **A bulk delete is optimistic.** Delete closes the dialog, clears the ticks and removes every chosen project from the list at once. A project the server refuses comes back on the refetch, and a toast reads "Could not delete <name>: <the problem's detail>", one for each. The design deletes from its own store and draws no failure. Picture: row L.
5. **The Empty states are shadcn's `Empty`** (`src/ui/empty.tsx`), each with an icon, a title, a sentence and an action:
   - No projects: the folder icon, "No projects yet", "A project holds your networks and their versions.", and New project. The search box stays in the header. Picture: row H.
   - No match: the search icon, "No projects found", "Try a different name, or start a new project.", and Clear search, which removes `search` from the address. Picture: row G.
   - A failed read: the alert icon, "Could not load projects", the problem's `detail` (else "Try again."), and Retry, which refetches. Picture: row K.
6. **Loading draws placeholders:** the route's `pendingComponent` draws six card-shaped `Skeleton`s on the first load. Changing page, search or sort keeps the old rows until the new ones arrive, so nothing else needs a loading state, except a page a delete has emptied while projects remain (`total > 0`): it draws the placeholders while the delete is pending or the list is refreshing. A delete that leaves no projects shows the Empty state at once. Picture: row K.
7. **Ticks clear whenever the rows change:** a new page, search or sort, Esc (unless a dialog is open), switching to cards, and confirming a delete. The design keeps a tick hidden by a search. A tick that cannot be seen is never acted on. Picture: row C.
8. **Below 640px the search and the switch wrap under the title,** full width, with New project beside the title. The design keeps one row at every width. Picture: row I shows 760px, where nothing wraps.
9. **No `?new=project` address.** The design opens New project from `?new=project`, which its ⌘K palette links to; #1588 (Search ⌘K: find any network or project from anywhere) can add it. Picture: row F.

## What makes it hard

1. **`list_projects` sorts every project in memory, then slices a page,** and orders names by code point, so `alpha` sorts after `Zeta` (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py`, `list_projects`). Search has to filter before the slice so `total` counts matches, and a case-blind name order changes the default order every client sees.
2. **AG Grid's server-side row model is Enterprise.** frontend-next's `DataGrid` registers the Community client-side model (`frontend-next/src/components/data-grid/edition.ts`), which sorts the rows it holds when a header is clicked. The page must turn the click into `?sort=` and stop the grid reordering the 48 rows the server sent.
3. **Infinite scroll would double the cache.** `useInfiniteQuery` keeps its own entry under a different key, and this SDK's infinite queries page by an `after` cursor, not `offset` (`frontend-sdk/orval.config.ts`). Both views read the one `getListProjectsQueryOptions` key so switching costs nothing.
4. **There is no bulk delete.** `delete_project` removes one project a call, with `cascade=true` for one holding networks (`contracts/openapi/core-api.yaml`), and a git-backed warehouse queues writes behind one lock. Five projects are five requests that can each fail.
5. **An optimistic delete must reach every cached page.** A project removed only from the page on screen reappears when someone moves to a page or search they visited before the delete. The removal walks every `list_projects` entry by its path, as `invalidatePath` does (`frontend-next/src/lib/query-client.ts`, from #1679 (Rename, copy and delete networks and projects from Home)).

## User Stories

1. As a modeller, I want the Projects tab to show every project as cards, the one updated last first, so that I pick up where I left off.
2. As a modeller, I want each card to show the project's name, how many networks it holds and when it was last updated, so that I can tell projects apart without opening them.
3. As a modeller, I want to click a card or a row to open its project, so that I can get to its networks.
4. As a modeller, I want 48 projects a page and a pager to move between pages, so that the page stays quick with many projects.
5. As a modeller, I want the address to keep the page, the search and the order, so that a reload or a shared link shows the same list.
6. As a modeller, I want a page number past the end to show the last page, so that an old link still lands somewhere useful.
7. As a modeller, I want New project in the header, so that I can start a project from the list and land in it.
8. As a modeller, I want to be told when there are no projects and offered New project, so that I know how to start.
9. As a modeller, I want to see why the list could not load and be able to retry, so that a brief outage does not leave me stuck.
10. As a modeller, I want placeholders while the list loads, so that the page does not jump.
11. As a modeller, I want to search projects by name, ignoring case, so that I find one among many.
12. As a modeller, I want a search that matches nothing to say so and let me clear it in one click, so that I am not left on an empty page.
13. As a modeller, I want to switch between cards and a table, so that I can scan or compare.
14. As a modeller, I want my choice of cards or table remembered in this browser, so that I do not switch every visit.
15. As a modeller, I want the table to show each project's name, description, network count and last updated, so that I can compare projects side by side.
16. As a modeller, I want to sort the table by name, network count or last updated, either way, with a third click back to newest first, so that I can find the biggest or the stalest.
17. As a modeller, I want the order I chose in the table to carry over to the cards, so that switching view keeps my place.
18. As a modeller, I want to rename a project from its ⋯ menu on a card or a row, so that I can fix a name without opening it.
19. As a modeller, I want to delete a project from its ⋯ menu, so that I can remove one I no longer need.
20. As a modeller, I want to tick projects in the table and see how many I have ticked, so that I can act on several at once.
21. As a modeller, I want a header tick box that ticks every project on the page, so that I can clear a page quickly.
22. As a modeller, I want ticks to clear when I change page, search or order, press Esc or switch to cards, so that I never delete a project I cannot see.
23. As a modeller, I want deleting several to show me the projects and how many networks go with them before I confirm, so that I do not lose work by accident.
24. As a modeller, I want deleted projects to leave the list at once, and any that could not be deleted to come back with the reason, so that the page stays quick and honest.
25. As a modeller, I want the page to work in a narrow window, so that I can use it beside other windows.
26. As an API client, I want to search `list_projects` by name, so that a client can page through matches without reading every project.
27. As an API client, I want to sort `list_projects` by name, network count or last updated, either way, so that a client can page through any order.

## Implementation Decisions

### API (`backend/libs/tz_ps_http/`, `contracts/openapi/core-api.yaml`)

- `list_projects` takes `search` (contract change): optional string; leading and trailing spaces dropped; blank means no filter; matches a project whose name holds it, ignoring case (`casefold`), with every character literal, `_` and `%` included. It filters before `limit` and `offset`, so `total` counts matches.
- `ProjectSort` grows to `name`, `-name`, `network_count`, `-network_count`, `last_updated_at`, `-last_updated_at` (contract change). The default stays `name`. Names compare by `casefold`, ties by name. Why, over keeping code point order: a person reads `alpha` before `Zeta`.
- Both stay in the route, over the records it already reads; no warehouse change. Why, over a database query: the route already holds every record, and project counts are small.
- The SDK is regenerated (`frontend-sdk/`).

### frontend-next

#### Page (`src/routes/_shell/projects/index.tsx`, `src/features/projects/`)

- The route replaces the stub's `Placeholder`. `validateSearch`: `search?: string`, `sort?: ProjectSort`, `page?: number` (a positive integer, else dropped). An absent `sort` asks for `-last_updated_at`; the page never writes the default into the address.
- One query: `getListProjectsQueryOptions({ search, sort, limit: 48, offset: (page − 1) × 48 })` with `placeholderData: keepPreviousData`, called by the route's `loader` and the page, as `frontend-next/CLAUDE.md` requires. `pendingComponent` draws the placeholders. Nothing goes in `beforeLoad`.
- A `page` past the end (`total > 0`, no items) replaces `page` with `ceil(total / 48)`, or drops it for page 1, once no project delete is pending and the list's fetch is idle, so a refused delete keeps its page.
- Header: `PageHeader`, `PageHeaderTitle` and `PageHeaderActions` in `src/components/page-header.tsx`, moved out of Home's `home-page.tsx` with its sticky, shrink-on-scroll behaviour, and used by both. Title "Projects". Actions: the search pill, the cards/table switch, and New project (`variant="default"`, the page's one primary), which opens #1678 (Create a project from Home)'s `NewProjectDialog` unchanged.
- Search pill: the design's (`Search projects`, 260px, grey fill, search icon), an `Input` with `type="search"`. Typing waits 150 ms, then writes `search` (dropping `page`), replacing the history entry. Clearing it removes `search`.
- Cards: #1675 (Home shows recent runs and the projects updated last)'s `ProjectCard` with its ⋯ (Rename…, Delete project…), in a grid of one column, two from `sm`, three from `lg`. `ProjectCard` loses its `_unassigned` special case, on Home too: it shows `project.name` rather than `ProjectName`, and always renders the ⋯. Why: this page treats no project differently, and the server's 409 is the refusal the ⋯ already shows.
- Pager: `ListPager` in `src/components/list-pager.tsx` `{ page, total, pageSize }`, built on shadcn `pagination` (added by its CLI, restyled to the tokens), its links made with TanStack Router's `Link` and `search` so pages open in a new tab. Text through Lingui: "{from}–{to} of {total}". #1766 (Networks: browse, search and sort every network across projects) reuses it.

#### Table (`src/features/projects/projects-table.tsx`)

- Cards or table: shadcn `toggle-group` (added by its CLI), two icon items "Cards" and "Table". The choice is a Zustand store with `persist` (`zustand/middleware`), key `conductor:projects-view`, values `cards` (default) or `table`, in `src/features/projects/use-projects-view.ts`. Why, over `localStorage` by hand: the tree already uses Zustand, and `persist` handles the read and the write.
- `DataGrid` with `fitRows`. Columns: Name (the project's name, medium weight, `flex: 1`), Description (muted, one line, ellipsis, `flex: 2`, `sortable: false`), Networks (`network_count`, right-aligned, 140px), Updated (`last_updated_at` through `useRelativeTime`, 180px), ⋯ (the `ProjectMenu` from `project-card.tsx`, exported from its own `project-menu.tsx`). A row opens `/projects/$project` through `onRowOpen`.
- `DataGrid` gains `sort?: { colId: string; direction: "asc" | "desc" } | null` and `onSortChange`. With `sort` given, the grid shows that sort's arrow and does not reorder rows itself; a header click calls `onSortChange` with the next step of the column's cycle. Name starts ascending; Networks and Updated start descending; the third click gives `null`. The page maps them to `sort` in the address: Name ↔ `name`/`-name`, Networks ↔ `network_count`/`-network_count`, Updated ↔ `last_updated_at`/`-last_updated_at`. `null` removes `sort`, so the order is newest updated first with no arrow.

#### Selection and bulk delete (`src/components/selection-bar.tsx`, `src/features/projects/delete-projects-dialog.tsx`)

- `DataGrid` gains `rowSelection` (AG Grid's `{ mode: "multiRow", selectAll: "currentPage" }`), `onSelectionChange(rows: TRow[])` and a `ref` to the grid's api for `deselectAll()` and `focus()`, which returns focus to the cell it was on, or the last row left. The checkbox column and the header box are AG Grid's own, themed from the tokens through the Theming API (`checkboxCheckedBackgroundColor` and the rest). Why, over hand-made boxes and a `useSelection` hook: the grid already ticks, counts and part-ticks the header.
- `SelectionBar` `{ count, onClear, children }`: nothing at 0; otherwise a toolbar (`aria-label` "Selected") fixed bottom centre, 32px up, with the "{count} selected" chip, its children, a separator and Clear selection (×). `SelectionBarAction` is a button with `variant?: "default" | "destructive"`. Colours as the design's selection bar: an inverted panel in light, a raised panel with a strong line in dark, from tokens. It knows nothing of AG Grid. #1741 (Project page: browse and tidy a project and its networks) and #1766 reuse it.
- `ProjectsTable` holds the ticked rows from `onSelectionChange` and renders `SelectionBar` and the dialog itself, so switching to cards unmounts the ticks with it. The grid clears every tick whenever `rows` changes (`onRowDataUpdated`), which covers a new page, search or sort and a confirmed delete; a refused project comes back unticked. A header click also calls `deselectAll()` at once, and so does typing in or clearing the search box, so no tick outlives its search or order while the new rows load. Esc clears them too (unless a dialog is open).
- The dialog: title "Delete {n} projects"; a grey box of the names, wrapped in full, each with "{n} networks", six shown, then "and {n} more"; then "Their {n} networks are deleted with them, with every version. This cannot be undone." for one project "Its {n} networks are deleted with it, with every version. This cannot be undone."; or, with no networks, "This cannot be undone."; Delete (destructive, left) and Cancel (focused). No typed name, as the design draws it.
- Delete: one `useDeleteProject` call per project, `cascade: true` when it holds networks, all sent at once. Before the calls are sent, the confirmed projects leave every cached `list_projects` page at once, and `total` drops by the number removed from each page, through a `removeListItems(queryClient, path, match)` helper beside `updateListItems` in `src/lib/query-client.ts`. Each `onError` toasts "Could not delete {name}: {detail}" (else "Could not delete {name}. Try again."). Once every call has settled, one invalidation refreshes `list_projects`, `list_all_networks` and `list_runs`, so a refetch never brings back a project whose delete is still pending. No success toast: the rows have already gone. Why, over #1741's "Deleted 3 of 5" with failures kept ticked: the rows leave at once and a toast names each refusal.

## Testing Decisions

- **Backend, Gherkin scenarios** (`backend/tests/features/project_search_and_sort.feature`, beside #1681 (List networks and projects by when they were last updated through the API)'s `last_updated.feature`, whose steps they reuse): `search` matching any case, `total` counting matches, `offset` within matches, each sort both ways, ties by name. Hardest case: `search=_b` answers `a_b` and not `aXb`. The contract check in CI holds the route to `core-api.yaml`.
- **Frontend, component tests** (Vitest, axe): `ListPager` (the window of numbers, ellipses, hidden on one page, the range text), `SelectionBar` (count, actions, clear, nothing at 0), `DataGrid`'s controlled sort (a header click calls `onSortChange` with the cycle's next step and leaves row order unchanged) and its selection. Prior art: `src/components/data-grid/data-grid.test.tsx`.
- **Frontend, a route test with MSW** (`src/routes/_shell/projects/-index.test.tsx`; prior art `src/routes/_shell/-index.test.tsx`): the address drives the request (`search`, `sort`, `page` to `limit` and `offset`); typing writes `search` after 150 ms and drops `page`; a header click writes `sort`; a page past the end moves to the last page; each Empty state and Retry; the view switch remembered across a remount; bulk delete. Hardest case: deleting three where one answers 500 leaves two gone, brings the third back after the refetch, and shows one toast naming it.
- **End to end** (Playwright on #1563 (frontend-next: E2E)'s set-up against a real backend, `e2e/projects.spec.ts`, prior art `e2e/home.spec.ts`): Home's View all, a second page, search, switch to table, sort by Networks, tick two and delete them. Hardest case: after deleting every project on the last page, the page moves to the new last page and the range text drops. The PR's light and dark screenshots at 1440×900 stand in for baselines, as `frontend-next/CLAUDE.md` says.

## Out of Scope

- Any special case for `_unassigned`. The page shows it like every project: `project.name` as `list_projects` sends it, its ⋯ and its tick. Until #2144 (Retire the Unassigned project) lands, the server refuses its rename and delete with 409 `reserved-project`, and the page shows that as any refusal; it is the real-backend case for the delete's revert and toast. #2150 (frontend-next: show _unassigned like any other project) removes Home's remaining special cases.
- `frontend/`'s Created column, per-column filters, project count and Import / New network buttons: the design drops them, and the page's header keeps one primary.
- Searching descriptions: the design searches names only.
- Infinite scroll for the cards: it would keep a second cache of the same projects (What makes it hard 3).
- Ticking cards: the design ticks rows only.
- A bulk delete endpoint: one call a project is enough at project counts, and the warehouse queues writes anyway.
- A typed-name confirmation on bulk delete: the design draws none; the single delete keeps its own.
- Remembering the sort per browser: the address carries it.
- Actions other than Delete in the selection bar: none is designed.
- `?new=project`: #1588 (Search ⌘K: find any network or project from anywhere).
- Any change to `frontend/`: the redesign is frontend-next only.
- Home's Projects section: unchanged; its View all already links here.

## Sub-issues

| # | Sub-issue | Size | Blocked by |
| --- | --- | --- | --- |
| 1 | #2200 Search and sort the project listing through the API | M | none |
| 2 | #2201 Every project on its own page as cards, paged and searchable | M | #2200, #1679 |
| 3 | #2202 See projects as a sortable table | M | #2201 |
| 4 | #2203 Select projects and delete them together | M | #2202 |

## Further Notes

- This epic adds the parts #1741 (Project page: browse and tidy a project and its networks) and #1766 (Networks: browse, search and sort every network across projects) had planned to add: `SelectionBar`, `DataGrid`'s selection, `sort` and `onSortChange` props, shadcn `pagination` and `ListPager`. Both are edited to reuse them, and #1741's partial-failure rule (its Design change 7) becomes this epic's optimistic delete.
- Built on `main` once #1672 (Home: see your latest projects, networks and runs at a glance)'s stack has merged: #1937 (Home shows the networks updated last), #1939 (A first visit to Home shows how to build a first network), #1941 (Create a project from Home), #1942 (Rename and delete networks and projects from Home) and #1943 (Make a copy of a network from Home and the version badge).
