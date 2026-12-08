# The draft on the Map and a draft rung in History

Epic: #2769. This spec holds the design and its settled decisions, which it cites by
number; the epic links here.

## Goal and scope

A network's open draft shows in two more places:

- **The Map tab draws the draft.** Buses, lines and other components added, renamed,
  changed or deleted in the draft appear on the canvas as they will after Save, so the
  canvas, the inspector and the Split table show the same draft.
- **History gets a draft rung.** The draft appears as a row above the newest version, in
  the slot the History design left for it, and can be picked to compare the draft against
  the version it was made from.

Out of scope: editing on the map canvas; drafts of earlier versions (an earlier version
never loads the draft, `frontend/src/routes/_shell/projects/$project/networks/$name.tsx:29-33`);
the Overview's draft counts (#2746, which can reuse rung 1); comparing the draft against
any version but its base (decision 10); a reader tab drawing the draft (#2784).

## Why this is not trivial

- **The server cannot see the draft.** The map is one read,
  `GET …/networks/{name}/map?version=` (`contracts/openapi/core-api.yaml:7903-7963`), and
  the draft lives only in IndexedDB (`frontend/src/features/drafts/store.ts:42-55`).
- **The draft is an op log, not tables.** `Draft = { baseVersion, entries }`
  (`frontend/src/features/drafts/draft.ts:43-46`); an entry is an `update` with each
  field's `before` (`:16-21`), a `create` with a body (`:23-30`), or a `delete` with
  cascade and referrers but no body (`:32-39`). A rename is an update that patches `name`
  (`:89-94`), so it must follow into `bus0`, `bus1` and `carrier`. `overlayRows` and
  `followRenames` already do this for the Split table (`draft.ts:977-1106`,
  `frontend/src/features/map/map-table.tsx`).
- **The map's columns share the draft's attribute names**
  (`core-api.yaml:7914-7917`), so an overlay can work client-side, but series answer
  their mean (`:7921-7922`), which a draft's series edit does not carry.
- **The camera fits only on mount** (`frontend/src/features/map/map-canvas.tsx`;
  `MapView` keyed by version in `map-page.tsx`). A redraw on each edit must not move it.
- **History's pair is two version ids**, resolved from `?from=&to=` and dropped when
  unknown (`frontend/src/features/history/utils.ts:92-117`;
  `routes/…/$name/versions/index.tsx:83-101`). A draft pick needs a token the URL,
  route, picker and stepper (`history-page.tsx:100-108`) all accept.
- **Compare is a server diff of two stored versions**:
  `GET …/versions:compare?from=&to=` (`core-api.yaml:7022-7082`) built by
  `build_version_comparison` over two stored documents
  (`backend/src/tz_ps_conductor/project.py:295-303`). There is no dry-run of a batch
  (`core-api.yaml:7261-7330`). `CompareTable` takes a ready `NetworkVersionComparison`
  (`frontend/src/features/history/compare-table.tsx:642-712`), so a comparison built in
  the client of the same shape renders unchanged.
- **The slot exists but is empty.** `VersionPanel` takes `draft?: ReactNode` and joins the
  first row's rail to it (`version-panel.tsx:32-114`); `HistoryPage` passes nothing
  (`history-page.tsx:125-132`). Epic #2316 decision 3 chose "B, no draft row now; the
  panel leaves a slot", and its design draws a draft row and "Compare · Draft".
- **The draft record has no time and no author** (`frontend/src/features/drafts/record.ts:36-56`);
  `stamp` is a compare-and-set token, not a time (`store.ts:459-460`).
- **Overlaps.** #2658 replaces the map read with `components:columns` and rewrites the
  map page (open, ready). Epic #2675 (#2735–#2740) adds readers that "show the draft
  live" and the access hook every surface uses. #2725 edits the map inspector and
  Split table.

## Decisions

The owner settled each decision on the epic. The owner's answers of 30 November
(https://github.com/transition-zero/tz-ps-conductor/issues/2769#issuecomment-7271365024)
amend 4, 7, 8, 10 and 18.

1. **How the map gets the draft's data: A, overlay in the client.** Read the map of the
   draft's base version, apply the draft's entries to its columns with the existing
   rename-following, and draw the result as a saved map is drawn. No backend or contract
   change.
2. **Series edits on the map: A, ignored.** A marker sized from a series keeps the saved
   mean, as do a bus's load detail and the values that choose which member of a grouped
   marker selects.
3. **What the map shows when a draft exists: A, always the draft,** on the latest version.
   There is no Saved | Draft toggle.
4. **Marking the draft's changes: C.** Added and changed features are marked, in the Split
   table's `--draft-mark` resolved to a colour MapLibre parses, with a legend entry.
   Removed features draw as ghosts that selection refuses. A ghost marker draws only where
   its saved spot would draw in full; ghost buses and lines draw at every zoom. A type's
   tab fades every ghost but its own type's; a bus filter fades every ghost off its bus.
5. **Selection identity: C.** An added component selects by its draft name, and opens
   view-only; every other component selects by its saved name.
6. **A draft behind the latest version on the map: C.** It draws the saved current map until
   its changes are moved.
7. **Reader tabs: A, readers draw the draft, read-only.** Deferred to #2784, which waits
   for #2675's access hook.
8. **The draft row in History: B.** It sits at the top of the panel, reads "Draft" and the
   chip's count, and joins the rail only when its base is Current; a draft behind the latest version shows
   "Drafted on vN" and no rail. There is no row with no changes or on a read-only version,
   and no time or author. With one saved version and a draft, History shows the list with
   the draft row, so it can be picked.
9. **Picking the draft: A, `?to=~draft`, Compare side only.** Base stays a saved version
   and Swap is disabled while the draft is picked.
10. **How the draft is compared: A, in the client, against the draft's base only.**
    Picking another Base is refused. The component list does not carry a component's
    explicit constants, so a draft change to one shows `default → 50` where the server's
    comparison shows `40 → 50`; #2783 is the backend follow-up.
    Amended 30 Nov: a draft whose changes the comparison lists none of, such as a value
    edit of a series the base holds, shows "No differences to show" and "Your draft's
    changes don't change anything this comparison lists.", not the saved versions' "These
    versions hold the same inputs."
11. **Actions on the draft row: A, none beyond picking.** Save, Discard and Undo stay in
    the tab bar.
12. **Sequencing: A.** Built on `main`, with the map rungs rebased after #2658 merges.
13. **What the pair becomes: A.** Picking Draft, by click or stepper, sets the pair to the
    draft's base and the draft. Clicking a saved row while Draft is picked replaces Draft
    with that row. Amended 8 Dec: the two saved versions then take Base and Compare by
    age, the older in Base (`2026-11-19-network-history-design.md`). A URL with Draft and another Base is rewritten to the draft's base.
    With no draft, or its base gone, the token is dropped as an unknown id is, once the
    local draft read has settled.
14. **The pick after Save, Discard or Undo: A.** The pick follows the saved id only when
    Save created a version, even while a remainder survives. A Save that wrote nothing, a
    Discard, an Undo to no changes and a reader whose draft disappears clear Compare.
15. **The draft row when Current is not the first row: A.** The row stays at the top and
    its rail runs down to Current's lane through the rows between.
16. **A draft whose series rest on another version: A, behind everywhere.** The map draws
    the saved map, and the History row reads "Behind latest" and gives no
    comparison until then.
17. **Drawing and picking ghosts: A, at their saved geometry, in their own layers.**
    Clustering, grouping and picking use live components only. A component created and
    deleted in the same draft leaves no ghost, and the camera's fit counts ghosts.
18. **Links on the draft side of Compare: A, to the live network's tabs** at the latest
    version, where the draft is shown. The Base side links to its saved version, except
    while the draft is compared against Current: Base values are then plain text, since a
    link to Current opens the live network, which shows the draft.
19. **A saved version id spelled `~draft`: A, the token always means the draft.** Such a
    version cannot be picked through the URL in History, but is reachable from its own
    page.

## Changes by package

- `frontend/src/features/map/`: `draft-map.ts`, a pure overlay of the draft on the map's
  columns, and `use-draft-map.ts`, a hook that reads the base map and returns the draft's
  data. The canvas draws the hook's data on the latest version; stale handling, selection
  identity; change marking with ghosts for removed features.
- `frontend/src/features/inspector/component-inspector.tsx`: drop the saved-only note.
- `frontend/src/features/history/`: a draft row in the `VersionPanel` slot; the draft pick
  token through `utils.ts`, the route and the stepper; a client-built comparison fed to
  `CompareTable`.
- `docs/specs/`: the new spec; the map spec's draft rules and the History spec's draft slot
  updated.
- `frontend/e2e/`: one journey.
- No backend or contract change (decisions 1 and 10).

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A bus and a line added in the draft draw on the map; a deleted one does not | Vitest at `MapPage`, draft seeded with `storeInIndexedDb` as `map-split.test.tsx` does |
| A renamed bus keeps its lines attached | Vitest at the overlay's public API |
| An edit redraws without moving the camera | Vitest at `MapPage` |
| A draft behind the latest version follows decision 6 | Vitest at `MapPage` |
| A reader tab draws the draft and redraws on another tab's write | Deferred to #2784, after #2675 |
| The draft row appears with the chip's count; none with no changes | Vitest at `HistoryPage` (`history-page.test.tsx`) |
| Picking the draft sets `?to=~draft`, survives reload, and turns into the new id after Save | Vitest at `HistoryPage` through the router |
| Comparing the draft lists its added, changed and removed components and constraints | Vitest at `HistoryPage` |
| Draft a bus, see it on the map, compare it in History | Playwright journey seeded through `components:batch` as `e2e/draft-dialogs.spec.ts` does |
