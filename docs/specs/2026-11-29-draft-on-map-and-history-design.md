# The draft on the Map and a draft rung in History

Epic: #2769. Its `## Decisions` section holds the settled decisions this design cites by number.

## Goal and scope

A network's open draft shows in two more places:

- **The Map tab draws the draft.** Buses, lines and other components added, renamed,
  changed or deleted in the draft appear on the canvas as they will after Save. Today the
  canvas draws the saved version, while the inspector and the Split table already show the
  draft (`docs/specs/2026-11-19-network-map-design.md:118`). The inspector says "The map
  shows the saved version until you save." (`frontend/src/features/inspector/component-inspector.tsx:323`).
- **History gets a draft rung.** The draft appears as a row above the newest version, in
  the slot the History design left for it, and can be picked to compare the draft against
  the version it was made from.

Out of scope: editing on the map canvas; drafts of earlier versions (an earlier version
never loads the draft, `frontend/src/routes/_shell/projects/$project/networks/$name.tsx:29-33`);
the Overview's draft counts (#2746, which can reuse rung 1); comparing the draft against
an arbitrary version unless decision 10 asks for it.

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
  `frontend/src/features/map/map-table.tsx:308`).
- **The map's columns share the draft's attribute names**
  (`core-api.yaml:7914-7917`), so an overlay can work client-side, but series answer
  their mean (`:7921-7922`), which a draft's series edit does not carry.
- **The camera fits only on mount** (`frontend/src/features/map/map-canvas.tsx:158-162`;
  `MapView` keyed by version, `map-page.tsx:57, 87`). A redraw on each edit must not move it.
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

## Changes by package

- `frontend/src/features/drafts/` (or `features/map/`): a pure overlay of the draft on the
  map's columns, and a hook that reads the base map and returns the draft's data.
- `frontend/src/features/map/`: the canvas draws the hook's data on the latest version;
  stale handling, selection identity; change marking with ghosts for removed features.
- `frontend/src/features/inspector/component-inspector.tsx`: drop the saved-only note.
- `frontend/src/features/history/`: a draft row in the `VersionPanel` slot; the draft pick
  token through `utils.ts`, the route and the stepper; a client-built comparison fed to
  `CompareTable`.
- `docs/specs/`: the new spec; the map spec's draft rules and the History spec's draft slot
  updated.
- `frontend/e2e/`: one journey.
- No backend or contract change unless decision 1 or 10 takes B or C.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A bus and a line added in the draft draw on the map; a deleted one does not | Vitest at `MapPage`, draft seeded with `storeInIndexedDb` as `map-split.test.tsx` does |
| A renamed bus keeps its lines attached | Vitest at the overlay's public API |
| An edit redraws without moving the camera | Vitest at `MapPage` |
| A stale draft follows decision 6 | Vitest at `MapPage` |
| A reader tab draws the draft and redraws on another tab's write | Vitest at `MapPage` in the reader role, writing as `store.test.ts:84-102` does (`storeInIndexedDb` then the broadcast) |
| The draft row appears with the chip's count; none with no changes | Vitest at `HistoryPage` (`history-page.test.tsx`) |
| Picking the draft sets `?to=~draft`, survives reload, and turns into the new id after Save | Vitest at `HistoryPage` through the router |
| Compare · Draft lists the draft's added, changed and removed components and constraints | Vitest at `HistoryPage` |
| Draft a bus, see it on the map, compare it in History | Playwright journey seeded through `components:batch` as `e2e/draft-dialogs.spec.ts` does |
