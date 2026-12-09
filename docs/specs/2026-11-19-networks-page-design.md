Owner: @Adam-Mould

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/<YYYY-MM-DD>-networks-page-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

A Networks page at `/networks` in `frontend-next/` lists every network in every project, the
one updated last first, fifty to a page. Each row shows the network's name, its project, its
buses, lines and generators, its snapshots, its last solve and when it was updated. A search
box finds networks by part of their name across every page, a click on the Name, Project or
Updated heading sorts every network by that column, and the page, search and sort live in the
address. A row opens its network, a count opens that component table, and the row's ⋯ menu
renames, copies or deletes it, as on Home. Ticking rows brings up the selection bar to delete
several at once. The page is reached from a new Networks tab after Projects and from "View
all" beside Home's Networks table. `frontend/` has no such page.

The page looks and behaves as the design's Networks page, except for the Design changes
below.

Left out:

- Moving networks to another project, one or several: #1145, then #1680.
- Quick look: #1684.
- A Last solve filter: the design turned it off.
- Sorting by Buses, Lines, Generators, Snapshots or Last solve, unless the owner chooses
  otherwise under Decision 2.
- Choosing the page size.

### What changed since the first draft

The first draft of this epic (13 Nov) had four sub-issues and built a pager, `DataGrid` sort
props, a selection bar and a bulk delete of its own. The Projects page (#2205) and the
project page (#2283) have since built all of them. This page now assembles those parts and
needs one backend change: search, and a few more sort keys, on `GET /networks`.

- **No longer needed:** `DataGrid`'s `sort`, `onSortChange` and selection props, shadcn
  `pagination` and `ListPager`, `SelectionBar`, `SearchBox`, `EmptyState`,
  `NetworksTableSkeleton`, and Home's prerequisites #1748, #1676 and #1679, which have all
  landed.
- **Superseded:** the "Deleted 3 of 5, failures stay ticked" rule. #2205's bulk delete is
  optimistic: the chosen rows leave at once, and each refusal comes back with its own toast.
- **Superseded:** "no Queued or Running in Last solve". Home's `LastSolve` cell already shows
  both, and this page reads the same `NetworkSummary`.
- **Superseded:** a disabled "Coming soon" New network button. `NewNetworkButton` works.
- **Wrong now:** the claim that search is "filtered in the route, no warehouse change". The
  route now reads one page from the warehouse.

### Design changes

Where the page differs from the design:

1. **A Networks tab after Projects,** with the design's three-node network glyph and no hover
   animation, lit on `/networks`. The design has no tab and keeps Home lit, which leaves a
   page of every network with no place in the navigation (Decision 5).
2. **Fifty networks a page, with `ListPager` under the table,** as on the Projects page. The
   design lists every network at once (Decision 1).
3. **Search matches the network's name only,** in any case, on the server. The design also
   matches the project's name (Decision 4).
4. **Only Name, Project and Updated sort.** The design sorts any column of its in-memory
   list (Decision 2).
5. **The selection bar offers Delete… only.** Move to project waits for #1145.
6. **A bulk delete is optimistic,** as on the Projects page. The design deletes from its own
   store and never fails (Decision 6).
7. **No Quick look** (eye) button on a row, as on Home.
8. **No networks yet reads "Networks you create or import appear here."** The design's text
   points away from the page's own New network button.
9. **Loading and a failed read,** which the design does not draw: Home's placeholder rows
   under the real header; the problem's `detail` with Retry in the empty-state pattern, as on
   the project page.
10. **"View all" beside Home's Networks heading,** in the Projects section's look. Home
    today has none, and its route test asserts that.

| Light | Dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-networks-overview/networks-light.png?raw=true" alt="The design's Networks page, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-networks-overview/networks-dark.png?raw=true" alt="The design's Networks page, dark" width="420"> |
| The design's page. Composer adds the tab and the pager, sorts three columns, and has no eye button (Design changes 1, 2, 4, 7). | The same, dark. |

## Why this is not trivial

1. **Search needs a warehouse change, not just a route change.** `list_all_networks` hands
   sorting and paging to the warehouse and reads one page back
   (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:579-586`). A name filter, and any new
   order, must go through `list_summaries` on every store: the abstract port
   (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:967`, `:1169`),
   the git index (`adapters/outbound/git_document_store/_network_index.py:93-96`, `:164`),
   PostgreSQL (`adapters/outbound/postgresql/network_warehouse.py:796`), the JSON store
   (`adapters/outbound/git_document_store/json_network_warehouse.py:1114`) and the sync and
   threaded wrappers (`adapters/outbound/sync_wrappers.py:363`, `threaded_wrappers.py:331`).
   #2205's search on `/projects` filters in the route, because that route already holds every
   project; this one does not.
2. **The listing is built for 10,000 to 100,000 networks**
   (`docs/specs/2026-11-10-network-summaries-design.md:12-13`). Loading every network into the
   browser would be about 500 requests of 200 (`contracts/openapi/core-api.yaml:155-160`) into
   a grid that draws every row at once.
3. **Count columns are cheap to show and dear to sort.** The git index stores
   `component_counts` as JSON text (`_network_index.py:46`), and the network-summaries design
   left stored component counts on PostgreSQL for later (its line 447). Sorting by a count
   would mean counting every network on each request.
4. **The default `name` order is project first** (`_network_index.py:94`). A list of networks
   reads by the network's name; changing what `name` means changes the order every client
   sees with no `sort`.
5. **An optimistic delete can corrupt another cache.** #2205's `removeListItems` matches
   every query whose key starts with the path. Under `/networks` that includes the Copy a
   network picker's infinite query (`frontend-next/src/features/networks/copy-network-picker.tsx:53-82`),
   shaped `{pages}` rather than `{items}`, so a plain `.items.filter` there throws.
6. **The parts this page reuses are not on `main` yet.** `ListPager`, `SelectionBar`,
   `DataGrid`'s controlled sort and selection, and `removeListItems` are in #2205;
   `SearchBox`, `EmptyState`, `NetworksTableSkeleton` and `NetworksTable`'s `showProject`,
   `sort` and `noRows` are in #2283, which is stacked on #2205.
7. **Home asserts it has no Networks "View all"**
   (`frontend-next/src/routes/_shell/-index.test.tsx:447-449`); Design change 10 reverses it.

## Decisions

### 1. Where search, sort and paging run — **Decided: A** (owner, 19 Nov 2026)

- **Option A: on the server.** `GET /networks` gains `search` and more sort keys; the page
  asks for `limit=50` and `offset=(page − 1) × 50` and shows `ListPager`, as the Projects page
  does on #2205. Holds at the 10,000 to 100,000 networks the listing is designed for
  (`docs/specs/2026-11-10-network-summaries-design.md:12`). Costs one backend sub-issue
  across every store (Why this is not trivial, 1).
- **Option B: in the browser.** Read every network 200 at a time, as the copy picker does
  (`copy-network-picker.tsx:53-82`), and reuse #2283's client-side search and sort, which
  sorts any column. No backend change. About 500 requests at 100,000 networks, into an
  un-virtualised grid (`frontend-next/src/components/data-grid/data-grid.tsx:34-36`).

**Recommendation:** A. The frontend work is already done by #2205 and #2283 either way, and
only A holds at the scale the listing is built for.

### 2. Which columns sort — **Decided: A** (owner, 19 Nov 2026)

Applies to Option A of Decision 1.

- **Option A: Name, Project and Updated.** Each is a stored column on every store, so each
  is an index or `ORDER BY` away.
- **Option B: also Snapshots and Last solve.** Both are columns of the git index
  (`_network_index.py:47-48`); PostgreSQL needs the same, and Last solve needs a rank
  (Succeeded, then Failed, Infeasible and Invalid, then Not run).
- **Option C: every column, counts included.** Needs stored component counts on PostgreSQL,
  which the summaries design deferred.

**Recommendation:** A. Name, project and recency are how people look for a network; the rest
can follow if someone asks.

### 3. What `sort=name` means — **Decided: A** (owner, 19 Nov 2026)

- **Option A: the network's name first,** ignoring case, then the project, with a new
  `project` key for today's order. Reads as a list of networks should; changes the order of a
  call with no `sort`. Home asks for `-updated_at` (`frontend-next/src/features/home/recent-networks.tsx:15-19`),
  so its order does not move.
- **Option B: keep project first** and add `network_name` for the other order. No client
  sees a change.

**Recommendation:** A. A list of networks reads by the network's name.

### 4. What search matches — **Decided: A** (owner, 19 Nov 2026)

- **Option A: the network's name only,** ignoring case. One rule here, on a project's page
  (#2283) and in ⌘K (#1588).
- **Option B: the network's or the project's name,** as the design and the copy picker do
  (`copy-network-picker.tsx:53-82`). A search for a project's name then lists all its
  networks, which the Project column and the project's own page already do.

**Recommendation:** A.

### 5. How the page is reached — **Decided: A** (owner, 19 Nov 2026)

- **Option A: a Networks tab after Projects,** plus Home's "View all". One more `TabLink` in
  `frontend-next/src/features/shell/workspace-tabs.tsx:12-19` and a `CustomNetwork` glyph in
  `src/ui/icons.tsx` beside `CustomHome` (`:39`) and `CustomFolder` (`:90`).
- **Option B: Home's "View all" only,** as the design draws it, with Home lit on
  `/networks`. The page then has no place in the navigation.

**Recommendation:** A.

### 6. Who builds the networks bulk-delete dialog — **Decided: A** (owner, 19 Nov 2026)

- **Option A: this epic,** as `DeleteNetworksDialog` in `src/features/networks/`, modelled on
  #2205's `DeleteProjectsDialog`, with `removeListItems` taught to skip a `{pages}` cache (Why
  this is not trivial, 5). #2278 (the project page's bulk delete) then reuses it.
- **Option B: wait for #2278** to build it, and widen it to clear `/networks` too. This
  epic's last sub-issue is blocked until then; #2278 has no branch yet.

**Recommendation:** A. Whichever lands first builds it; this epic does not need to wait.

### 7. Where the stack starts — **Decided: A** (owner, 19 Nov 2026)

- **Option A: stack on #2283,** which carries #2205. Every part above is reused as built;
  each rung moves with `/stack` while those PRs are open.
- **Option B: wait for #2205 and #2283 to merge,** then build on `main`. No stack to keep in
  step; nothing starts until both are approved.

**Recommendation:** A. Sub-issue 1 (backend) does not depend on either and can start on
`main` now; sub-issues 2 and 3 stack on #2283.

## Changes by package

Written for the recommendations; a different answer changes the parts it names.

- `contracts/openapi/core-api.yaml`, `list_all_networks`: optional `search` (string; a
  network matches when its name contains it, ignoring case; absent or empty is no filter;
  `total` counts the matches). `sort` becomes `name`, `-name`, `project`, `-project`,
  `updated_at`, `-updated_at`, default `name`. `name` is the network's name, ignoring case,
  then the project; `project` is the project, then the name; ties by project, then name.
  Anything else is 422, as today.
- `backend/libs/tz_ps_datawarehouse/`: `NetworkOrder` gains the new orders and
  `list_summaries` a `search` argument, on the port, the git index (with an index for the
  name order), PostgreSQL, the JSON store and both wrappers.
- `backend/libs/tz_ps_http/`: `NetworkSort`, `_NETWORK_ORDERS` and the `search` query
  parameter on `list_all_networks`.
- `frontend-sdk/`: regenerated with `make -C frontend-sdk api`.
- `frontend-next/src/routes/_shell/networks.tsx`: wiring only. `validateSearch` reads
  `search`, `sort` (the six keys) and `page` (integer ≥ 1); absent means no search,
  `-updated_at` and page 1, never written. The loader prefetches the page's query options.
- `frontend-next/src/features/networks/networks-page.tsx`: header (`PageHeader`, "Networks",
  `SearchBox kind="networks"`, `NewNetworkButton`), `NetworksTable` with `showProject`, the
  sort through `DataGrid`'s controlled `sort` and `onSortChange` (Buses, Lines, Generators,
  Snapshots and Last solve unsortable), `keepPreviousData`, `ListPager` with `pageSize` 50, a
  page past the end replaced by the last page, and the empty, no-match, loading and error
  states. Sort, search and page changes each drop `page` and the ticks.
- `frontend-next/src/features/networks/delete-networks-dialog.tsx` and the page's selection:
  `DataGrid` selection keyed `project/name`, `SelectionBar` with Delete…, an optimistic delete
  through `removeListItems` (skipping caches without `items`), "Could not delete {name}" per
  refusal, one invalidation once every call settles.
- `frontend-next/src/features/shell/workspace-tabs.tsx` and `src/ui/icons.tsx`: the Networks
  tab and `CustomNetwork`.
- `frontend-next/src/features/home/recent-networks.tsx`: "View all" to `/networks`, in
  `recent-projects.tsx`'s look; `-index.test.tsx` updated to expect it.
- `frontend-next/e2e/networks.spec.ts`: the journey.
- Words through Lingui; counts with `plural`; numbers and dates through `i18n`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `GET /networks?search=WIND` answers `acme/Offshore wind` and `zeta/wind 2030` but not `wind-farms/Baseline`, and `total` is 2 | Gherkin scenario over HTTP, on every warehouse |
| With no `sort`, `zeta/Alpha` lists before `acme/Beta`; with `sort=project`, after it | Gherkin scenario, every warehouse |
| `sort=-updated_at`, `name`, `-name`, `project`, `-project` each order as named, ties by project then name; `sort=buses` is 422 | Gherkin scenario outline; the contract check |
| A search with paging: `search=a&limit=2&offset=2` returns the third and fourth matches and the full match count | Gherkin scenario, every warehouse |
| `/networks` shows the 50 networks updated last and "1–50 of 120" when there are 120 | Route test with MSW |
| Clicking Name requests `sort=name` and writes `?sort=name`; a third click removes it; the rows stay in the answer's order | Route test with MSW |
| Clicking Buses does nothing | Route test |
| Typing `wind` requests `search=wind` after 150 ms, writes `?search=wind`, drops `?page` | Route test |
| `?page=9` with three pages shows page 3 | Route test |
| No networks, no match, loading and a failed read with Retry each draw as the reference sheet | Route test; PR screenshots, light and dark at 1440 × 900 |
| Ticking two rows and moving to page 2 leaves nothing ticked | Route test |
| Deleting three removes them at once; a 409 on one brings it back with "Could not delete …" | Route test with MSW |
| The copy picker still opens after a bulk delete | Route test |
| Home's "View all" opens `/networks` with the Networks tab lit | Home route test; e2e |
| View all, sort, page 2, search, bulk delete against a real backend | `frontend-next/e2e/networks.spec.ts` |

## Sub-issues

1. #2309
2. #2310
3. #2311
