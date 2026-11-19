# Quick look: see a network's facts from a Networks table row

Owner: @Adam-Mould

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-19-quick-look-design.md`; after that the spec is, and
this body links to it.

Redesigned on 19 Nov 2026 against `main` at 29204adda and #2283. Two things landed under the 18 Nov draft and shrink it to one small PR:

- **The Overview (#2248) built the facts.** `NetworkFacts` (`frontend-next/src/features/networks/network-facts.tsx:443`) already draws the design's component box, All components, the hairline, and the Project, Copied from, Version, Snapshots, Last solve and Last updated rows, with their links, skeletons and failed reads. It takes a `Network` from `get_network`, which `networkOverviewQueryOptions` reads (`frontend-next/src/features/networks/network-overview.tsx:15-25`).
- **The project page (#2283) built the drawer.** `src/ui/drawer.tsx` (shadcn's Base UI Drawer, 426 px, inset 8 px, plain scrim) and the pattern to copy, `ProjectDetails` (`frontend-next/src/features/projects/project-details.tsx` on #2283's branch). #2283 also renders `NetworksTable` on the project page, so a trigger added to the table reaches Home and the project page at once.

What is left is the drawer around `NetworkFacts`, its header and footer, and the two triggers. The owner settled every decision on 19 Nov.

## Goal and scope

From a row of a Networks table, on Home or on a project's page, an ⓘ on hover or "Quick look" in the row's ⋯ menu opens a drawer from the right. It shows the network's name and description, then `NetworkFacts` exactly as the Overview's side panel draws it, each fact linking to its page, and a footer to make a copy, open its map, or open it.

| Quick look | The ⓘ on a hovered row | The ⋯ menu |
| --- | --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-quick-look/drawer-light.png?raw=true" alt="Quick look drawer open over Home" width="300"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-quick-look/row-trigger.png?raw=true" alt="Networks table with the ⓘ beside a hovered row's name" width="300"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-quick-look/row-menu.png?raw=true" alt="Row actions menu with Quick look first" width="300"> |

**Design changes**, kept from the 9 Nov draft:

1. **No results tile** (Objective, Solve time, capacity by carrier). The component box always shows.
2. **No Draft row.** The epic that first creates a draft adds it.
3. **"Last updated", not "Last edited".**

New on 19 Nov:

4. **The drawer shows `NetworkFacts` whole** (Decision 1): the design's rows plus First snapshot, Last snapshot and Weightings, and Snapshots and Weightings open their edit dialogs from the drawer, as on the Overview. The 9 Nov "No Version row" goes with it: `NetworkFacts` draws Version (`network-facts.tsx:254`), as the design does.
5. **No Network details on a network's page** (Decision 2).

**Out of scope:** the results tile; the Quick look trigger on Runs page rows (whichever epic builds that page); a URL for an open Quick look; any type outside PyPSA; and Network details on a network's page (Decision 2).

## Decisions

### 1. Which rows the drawer shows — **Decided: B** (owner, 19 Nov: "happy for the quick look panel to show it all")

`NetworkFacts` draws the Overview's panel: the design's rows plus First snapshot, Last snapshot and Weightings, and Snapshots and Weightings open the edit dialogs (`network-facts.tsx:498-560`).

- **Option A: a `compact` prop on `NetworkFacts`.** It hides First snapshot, Last snapshot and Weightings, and turns off the two edit dialogs. The drawer then matches the design's list. About 10 lines in `network-facts.tsx`, and the Overview is unchanged.
- **Option B: `NetworkFacts` as the Overview draws it.** No change to the component, but the drawer shows three rows the design does not, and an edit dialog opens over the drawer.

**Recommendation was** A. The owner chose B: `NetworkFacts` stays unchanged.

### 2. Network details on a network's page — **Decided: A** (owner, 19 Nov)

The 18 Nov draft added an ⓘ to the network row that opened the same facts in a popover (<img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-quick-look/network-details.png?raw=true" alt="Network details popover" width="200">).

- **Option A: drop it.** The Overview's side panel, "Network at a glance" (`network-overview.tsx:72-82`), now shows the same `NetworkFacts` one tab away. One sub-issue, no shell change.
- **Option B: keep it as a second sub-issue.** `NetworkFacts` with `compact` inside `src/ui/popover.tsx`, in `network-tabs.tsx`'s row. About 40 lines, no new read (the route already holds the `Network`).

**Recommendation:** A. The facts already have a home on the network's page, and the user asked to simplify.

### 3. Where Quick look's open state lives — **Decided: A** (owner, 19 Nov)

Both triggers sit inside `NetworksTable`: the ⓘ in its Name cell (`frontend-next/src/features/networks/networks-table.tsx:21-32`) and `NetworkMenu`, which the table renders (`networks-table.tsx:60-62`). `frontend-next/CLAUDE.md:59-61` mounts an overlay in `_shell.tsx` only when it is opened from more than one place.

- **Option A: local state in `NetworksTable`.** The table holds the open row and draws `<QuickLook>` beside the grid. `NetworkMenu` gains an optional `onQuickLook`. Home and the project page both get it through the table. No store and no `_shell` mount.
- **Option B: a `useQuickLook` store mounted once in `_shell.tsx`,** as `useMakeCopy` is. It holds `{project, name}`. This is what a trigger outside the table (a Runs page row) would need.

**Recommendation:** A. One component opens it today; B can follow when the Runs page adds a trigger.

### 4. The drawer before `get_network` answers — **Decided: A** (owner, 19 Nov)

The design draws only the loaded drawer. The row gives the name at once; everything else comes from `get_network`.

- **Option A: the name at once, then `NetworkFacts`'s own states.** The header shows the row's name; the body shows skeleton rows until `get_network` answers, then the facts (whose own rows already skeleton and fail one by one). A failed read shows `ReadFailed` with Retry (`frontend-next/src/features/networks/read-failed.tsx`). A 404 (`isApiNotFound`, `frontend-next/src/lib/errors.ts:4`) reads "This network no longer exists." with only Close in the footer.
- **Option B: build the box and rows from the row's `NetworkSummary`** and read `get_network` only for the description and Copied from. Nothing waits, but `NetworkFacts` cannot be reused, since it takes a `Network`; this is the 18 Nov draft's separate facts component.

**Recommendation:** A. It reuses `NetworkFacts` and `ReadFailed` whole, and the read also warms the cache for Open, since the Overview reads the same query.

## Changes by package

All in `frontend-next/`. No change to `contracts/`, `backend/` or `frontend-sdk/`.

- `src/features/networks/quick-look.tsx` (new): `QuickLook({ network: NetworkSummary | undefined, open: boolean, onOpenChange })`, copying `ProjectDetails`'s drawer shape:
  - `DrawerHeader`: "Quick look" and Close.
  - Body: the name (19 px semibold), the description from `get_network` when set, then `<NetworkFacts network={…} />`, unchanged (Decisions 1, 4). A click on any link in the body closes the drawer.
  - Footer: Make a copy (ghost, left; closes the drawer, then `useMakeCopy.getState().open({project, name})`), Open map (ghost, → `…/map`), Open (primary, → the network).
- `src/features/networks/networks-table.tsx`: the ⓘ in the Name cell (24 px ghost `icon-xs`, `Info` at 14 px, `aria-label` "Quick look at {name}", `title` "Quick look", shown on row hover (the ⋯ menu's Quick look is the keyboard route), its click stopped from opening the row), the open state (Decision 3) and `<QuickLook>`.
- `src/features/networks/network-menu.tsx`: "Quick look" with `InfoIcon`, first, above Rename…, through an optional `onQuickLook`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| On Home, the ⓘ on a row opens "Quick look" with the network's name, description, component box, Project, Snapshots, Last solve and Last updated. Home stays behind it. | `routes/_shell/-index.test.tsx`, MSW handlers for `list_all_networks` and `get_network` |
| "Quick look" in the row's ⋯ menu opens the same drawer. Escape closes it, and focus returns to the trigger. | `routes/_shell/-index.test.tsx` |
| On a project's page, the ⓘ opens the same drawer. | `routes/_shell/projects/$project/-index.test.tsx` |
| Clicking Snapshots in the drawer opens Edit time axis for that network. | `routes/_shell/-index.test.tsx` (Decision 1) |
| Clicking Buses goes to `…/components/buses` and closes the drawer. | `routes/_shell/-index.test.tsx` |
| A Ctrl-click on a link leaves the drawer open. | `routes/_shell/-index.test.tsx` |
| Make a copy closes the drawer and opens Make a copy for that network; Open goes to the network. | `routes/_shell/-index.test.tsx` |
| A 404 reads "This network no longer exists." with only Close; a 500 shows Retry. | `routes/_shell/-index.test.tsx` (Decision 4) |
| A 404 from a read inside the facts reads "This network no longer exists." in the drawer and leaves the page in place. | `routes/_shell/-index.test.tsx` (Decision 4) |

Visual parity is shown in the PR as `frontend-next/CLAUDE.md` requires, with the design and this tree side by side at 1440×900, light and dark.

## Sub-issues

1. #2314 Quick look a network from a Networks table row
