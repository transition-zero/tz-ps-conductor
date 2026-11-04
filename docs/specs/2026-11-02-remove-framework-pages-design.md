# Remove the framework pages

This is the design of epic #1382.

## Goal and scope

Remove the framework pages from the composer's web app: the **Frameworks** section and
everything that exists only to reach or draw it. A user then works only in Projects. The
composer is concentrating on PyPSA for now, so the two framework badges on pages that stay
go too (decision 3), and so do field descriptions in the add and series sheets
(decision 6). The networks list keeps its Framework column.

Paths below are on `main` at `2ef0da21`.

The framework pages are three routes:

| Route | File | Shows |
| --- | --- | --- |
| `/frameworks` | `frontend/src/routes/_shell/frameworks/index.tsx:8-17` | `FrameworksHome`: each framework, its version and its count of component types (`features/frameworks/frameworks-home.tsx:24,33-56,75`) |
| `/frameworks/$framework` | `routes/_shell/frameworks/$framework/index.tsx:10-22` | `FrameworkPage`: version badge, and a grid of component types with description and field count (`features/frameworks/framework-page.tsx:58-61,77-114`) |
| `/frameworks/$framework/component-types/$type` | `routes/_shell/frameworks/$framework/component-types/$type.tsx:10-24` | `ComponentTypePage`: url token, description, version, port families, "Referenced by", and every field with its description, type, unit, default, facts and references (`features/frameworks/component-type-page.tsx:76-133,145-305`) |

They are reached from:

- the section switcher in the breadcrumbs, "Projects | Frameworks" (`features/shell/section.ts:3-12`, `shell/section-switcher.tsx:25-31`, `shell-breadcrumbs.tsx:57,64`);
- the explorer rail, which shows `FrameworksTree` on a `/frameworks` path (`features/explorer/explorer.tsx:58-65`, `explorer/frameworks-tree.tsx:85,107`);
- the framework and type crumbs, with `FrameworkPicker` (`shell-breadcrumbs.tsx:74-95`, `framework-picker.tsx:45-47`);
- the framework badge in a network's header (`features/networks/network-buttons.tsx:55-65`);
- the url-token badge on a component grid page (`features/components/component-type-grid-page.tsx:407-418`).

**Left out:** every framework operation the pages call, which pages that stay also call
(see below), so none of them goes. Decisions 4 and 8 (revised) change the backend for
reasons outside the pages: four operations the app does not call are removed, and
descriptions become opt-in. The Python API's framework discovery
(`discover_frameworks`) is untouched. Showing the lost framework information somewhere else
is a follow-up, not this epic; the badges and field descriptions can come back later
(decisions 3 and 6).

## Why this is not trivial

- **No endpoint goes with the pages.** `list_frameworks`, `get_framework`,
  `list_framework_component_types` and `get_framework_component_type`
  (`contracts/openapi/core-api.yaml:4628-4861`) are all read by pages that stay, for
  example `new-network-dialog.tsx:311`, `network-constraints.tsx:49`,
  `component-type-grid-page.tsx:111,115` and `compare-page.tsx:87,177`. Only two response
  fields are read by the framework screens alone: `Framework.component_type_count`
  (`core-api.yaml:1499`, read at `frameworks-home.tsx:52` and `frameworks-tree.tsx:70`)
  and `ComponentTypeSummary.field_count` (`core-api.yaml:1568`, read at
  `framework-page.tsx:108`). The BDD suite asserts both (`framework_description.py:172,407`).
- **One piece is shared.** `frameworkName` (`features/frameworks/framework-name.ts`) is
  used by `networks/network-buttons.tsx:5,64` and `networks/networks-grid.tsx:4,72,76`.
  Nothing else in `features/frameworks/` is imported outside the pages.
- **The shell has two sections.** With Frameworks gone the switcher holds one entry
  (`section.ts:3-6`), and `explorer.tsx:36,58` and `shell-breadcrumbs.tsx:27-48` branch on
  the section. `frontend/CLAUDE.md:186-187` documents `SECTIONS`.
- **Typed links.** TanStack's typed `to=` makes every remaining `/frameworks…` link a type
  error once the routes go, so the two badges must change in the same PR as the routes or
  before.
- **Nothing flags dead code.** There is no knip or unused-export rule;
  `frontend/scripts/check-boundaries.ts:12-23` checks layers only. The deletions are found
  by hand.
- **Generated and audited files.** `routeTree.gen.ts` is committed and regenerated with
  `pnpm generate-routes` (`frontend/package.json:20`). The a11y audit starts from
  `/frameworks` (`frontend/scripts/a11y-audit.ts:38`, `a11y-findings.ts:84`). The not-found
  page has a framework branch (`shell/shell-not-found.tsx:44,65-75,105`).
- **Information that only these pages show:** a component type's description, its port
  families, what references it, each field's facts and references, and the framework's
  version. A field's description and unit stay visible in the add sheet
  (`add/sheet-field.tsx:333`), the series sheet (`series/series-sheet.tsx:737`) and the grid
  (`components/grid/columns.tsx:447`).

## Decisions

### 1. What "the framework pages" covers — **Decided**

- **Option A: the routes and `features/frameworks` only.** Leaves `FrameworksTree` and
  the switcher pointing at routes that no longer exist (`frameworks-tree.tsx:85,107`,
  `section.ts:5`). Not workable on its own.
- **Option B: A, plus the explorer's frameworks tree and the Frameworks section** (the
  switcher, `section.ts`, and the section branches in `explorer.tsx:58-65` and
  `shell-breadcrumbs.tsx:57-64`). The root crumb becomes a plain "Projects" link.
- **Option C: B, but keep the section switcher** with one entry, for sections still to
  come.

**Recommendation:** B. A switcher with one option is a control that does nothing, and a
later section can bring it back.

**Decided:** B, by @jdunkerley (in a Claude Code session, 2026-11-02; recorded in a comment below).

### 2. Where the shared `frameworkName` goes — **Decided**

- **Option A: move it to `features/networks/`**, its only users
  (`network-buttons.tsx:5`, `networks-grid.tsx:4`), and delete `features/frameworks/`.
- **Option B: leave `features/frameworks/framework-name.ts`** as the folder's one file.

**Recommendation:** A. The folder then goes whole, and the helper sits beside its callers.

**Decided:** A. With the badges gone (decision 3) its only caller is the networks list's
Framework column (`networks-grid.tsx:68-80`), which stays. by @jdunkerley (in a Claude Code session, 2026-11-02; recorded in the comment below).

### 3. The two links into the pages from pages that stay — **Decided**

- **Option A: keep both badges as plain text.** The network header still names the
  framework (`network-buttons.tsx:55-65`) and the grid still shows the url token
  (`component-type-grid-page.tsx:407-418`). Tests change from link to text
  (`network-page.test.tsx:151,1069`, `component-type-grid-page.test.tsx:212,1571`,
  `e2e/networks.spec.ts:110`).
- **Option B: remove both badges.**

**Recommendation:** A. Which framework a network is on is useful context, and the badges
cost nothing once unlinked.

**Decided:** B, remove both badges; they can come back later, as the composer is
concentrating on PyPSA for now. by @jdunkerley (in a Claude Code session, 2026-11-02; recorded in the comment below).

### 4. The API fields only these pages read — **Decided**

- **Option A: no backend or contract change.** `component_type_count` and `field_count`
  stay in the API for API users.
- **Option B: drop both fields.** A breaking change to the published contract
  (`core-api.yaml:1499,1514,1568,1577`), with `schemas.py:560,605`, `routes.py:2210,2364`,
  the BDD assertions (`framework_description.py:172,407`) and a regenerated SDK. About 10
  lines, in a third PR.

**Recommendation:** A, unless you want the contract trimmed. No endpoint becomes unused,
and the counts are cheap and harmless.

**Decided:** A. The backend and the contract keep every operation and field. The frontend's
generated SDK may leave out what the app does not call (decision 7). By @jdunkerley (in a Claude Code session, 2026-11-02; recorded in a comment below).

**Revised (2026-11-03):** the four operations the app does not call are removed from the
backend and the contract: `update_component`, `delete_network_version`,
`list_all_components` and `get_component` (their HTTP routes only; the Python API's
`Network.update_component` and `Project.delete_network_version` stay). And descriptions
become opt-in on the framework API (decision 8). `component_type_count` and `field_count`
stay. Revised by @jdunkerley (in a Claude Code session, 2026-11-03; recorded in a comment below).

### 5. What an old `/frameworks/...` URL does — **Decided**

- **Option A: "Page not found",** through the existing splat route (`_shell/$.tsx:1-8`).
  No code.
- **Option B: redirect `/frameworks` and below to `/projects`.** About 10 lines, and a
  route kept for good.

**Recommendation:** A. Only nightly builds exist (`v0.0.1-nightly.20261029`), the desktop
app keeps no URL (`desktop/src/main.ts:156`), and no doc links to these pages; a web
bookmark is the only case.

**Decided:** A. An old framework URL is treated as any other unknown route, with no special
handling. By @jdunkerley (in a Claude Code session, 2026-11-02; recorded in a comment below).

### 6. The framework information that disappears — **Decided**

- **Option A: accept the loss in this epic.** Follow-ups can bring pieces back.
- **Option B: add the type's description and the framework's version to the component
  grid page header,** in this epic (about 20 lines).
- **Option C: B, plus each field's description as a tooltip on the grid's column
  headers** (about 40 more lines).

**Recommendation:** A, with B or C as follow-up issues if you want them. Field descriptions
already show in the add and series sheets.

**Decided:** A, and further: field descriptions are removed from the sheets as well.
- In the add sheet, the hover help on a field's name goes (`SheetRow`'s `help`,
  `add/sheet-field.tsx:41-91`; its one caller is `:333`).
- In the series sheet, `field.description` is dropped from the sheet's description line
  (`series/series-sheet.tsx:737`). The unit and "One value per timestep" sentences stay.

by @jdunkerley (in a Claude Code session, 2026-11-02; recorded in the comment below).

### 7. How the generated SDK leaves out what the app does not call — **Decided**

The SDK is generated by Orval from the whole contract (`frontend/orval.config.ts`, input
`../contracts/openapi/core-api.yaml`, `mode: "tags-split"`, `clean: true`, `mock: true`).
On `main` three operations have no caller in the app:
- `update_component`, which nothing outside `src/sdk/generated` names;
- `delete_network_version`, likewise;
- `list_all_components`, named only by a test's query key (`network-page.test.tsx:8,746`).

Every framework operation is still called after the removal (see above). Orval filters
operations through `input.filters` (by tag or operation id); it does not drop a field from a
schema, so `component_type_count` and `field_count` stay in the generated types.

- **Option A: an exclude list.** `input.filters` names the operations to leave out (the three
  above). A new contract operation is generated as now.
- **Option B: an include list.** `input.filters` names every operation the app calls, about
  50 today. A new operation is generated only when a change adds it to the list, so the SDK
  holds nothing the app does not call. Each PR that first calls an operation also edits the
  config.
- **Option C: no filter.** The SDK stays the whole contract.

Either filter also drops each operation's MSW handler and faker mock. The convention goes in
`frontend/CLAUDE.md`.

**Recommendation:** A. It leaves out the dead operations without making every new endpoint a
two-place change. B keeps the SDK minimal for good, at the cost of a config edit per new
operation.

**Decided:** A, an exclude list. By @jdunkerley (in a Claude Code session, 2026-11-02;
recorded in a comment below).

**Revised (2026-11-03):** no filter. Orval generates the whole contract as before, and the
operations the app does not call leave the contract instead (decision 4). The design's
premise was also wrong: Orval's `input.filters` selects by tag or schema only, never by
operation id (`@orval/core@8.44.0` `InputFiltersOptions`). Revised by @jdunkerley (in a Claude Code session, 2026-11-03; recorded in a comment below).

### 8. Descriptions on the framework API — **Decided**

Descriptions are in every framework read today: `ComponentTypeSummary.description`
(`list_framework_component_types`), `ComponentTypeDescription.description` and each
`FieldDescription.description` (`get_framework_component_type`), and
`SolveOption.description` (`list_framework_solve_options`). After sub-issue 3 the app reads
only the solve options' (`runs/solve-options-fields.tsx:193`).

**Decided:** opt-in through a boolean query parameter, `?descriptions=true`, on all three
reads. Without it the `description` property is left out of the body (optional in the
contract), not null. The run dialog passes it when it lists solve options. A read's `ETag`
moves with the parameter, since the body does. The convention goes in `backend/CLAUDE.md`.
Not taken: `?include=descriptions` (a list-valued param for later opt-ins), `?view=full`;
component types only; a null field. Revised by @jdunkerley (in a Claude Code session, 2026-11-03; recorded in a comment below).

## Changes by package

- `frontend/src/routes/_shell/frameworks/`: deleted (3 routes, 63 lines).
- `frontend/src/features/frameworks/`: deleted (about 700 lines), `framework-name.ts`
  moved per decision 2.
- `frontend/src/features/explorer/`: `frameworks-tree.tsx` deleted; `explorer.tsx` shows
  only the projects tree.
- `frontend/src/features/shell/`: `section.ts` and `section-switcher.tsx` deleted (per
  decision 1); framework crumbs and `FrameworkPicker` removed from `shell-breadcrumbs.tsx`;
  the framework branch removed from `shell-not-found.tsx`.
- `frontend/src/features/networks/network-buttons.tsx`,
  `frontend/src/features/components/component-type-grid-page.tsx`: the framework and
  url-token badges removed (decision 3). `networks-grid.tsx` imports `frameworkName` from
  its new home (decision 2).
- `frontend/src/features/components/add/sheet-field.tsx`: `SheetRow`'s `help` and its
  hover display removed; a field's error and warning stay in its accessible description
  (decision 6).
- `frontend/src/features/series/series-sheet.tsx`: `field.description` dropped from the
  sheet's description line (decision 6).
- `frontend/src/routeTree.gen.ts`: regenerated.
- `frontend/scripts/a11y-audit.ts`, `a11y-findings.ts`: `/frameworks` start path removed.
- `frontend/CLAUDE.md`: the `SECTIONS` rule removed.
- `frontend/src/test/server.ts:52-53`: comment naming the picker updated.
- `contracts/openapi/core-api.yaml`, `backend/libs/tz_ps_http/` and its scenarios: the four
  uncalled operations removed (decision 4); `descriptions` on the three framework reads
  (decision 8); the convention in `backend/CLAUDE.md`.
- `frontend/src/sdk/generated/`: regenerated from the contract; the run dialog asks for
  solve-option descriptions (decision 8).
- `desktop/`, docs: none. The historical specs that describe the pages stay as written.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The shell offers no way into a Frameworks section | `e2e/shell.spec.ts` (replaces the switcher test at `:140-160`): the root crumb is a "Projects" link and no "Frameworks" control exists |
| The explorer shows the projects tree on every path | `explorer` unit test: the rail renders the projects tree, and no frameworks tree, on a `/projects` path |
| A network's header shows no framework badge | `network-page.test.tsx` (replaces `:151,1069`), `e2e/networks.spec.ts` (`:110`): no framework badge in the header |
| A component grid page shows no url-token badge | `component-type-grid-page.test.tsx` (replaces `:212,1571`) |
| The networks list still names each network's framework | `networks-grid` test: the Framework column reads the framework's name |
| The add sheet shows no field description | `compact-sheet.test.tsx` (replaces `:117-229`): hovering or focusing a field's name shows no description |
| A field's error and warning are still its accessible description | `compact-sheet.test.tsx:275,296`, unchanged |
| The series sheet's description names no field description | `series-sheet` test: the description reads the unit and the timestep sentence only |
| An old framework URL answers "Page not found" in the shell (decision 5 A) | e2e: visiting `/frameworks/pypsa` shows the shell's not-found page |
| Dropping a file still works on the pages that stay | `network-drop.test.tsx` (`:227`) moved off `/frameworks` to a projects path |
| None of the four uncalled operations is served or in the contract (decision 4, revised) | `api_problem_documents.feature`: a read and a merge patch of one component and a delete of one version answer 405 `method-not-allowed`, a read of every component 404 `not-found`; `api_contract_conformance.feature` passes |
| Each framework read leaves `description` out unless asked, and its `ETag` moves with the asking (decision 8) | `framework_description.feature`: for the component type list, one component type and the solve options, no object in the default body carries a description, every one carries it with `?descriptions=true`, and the two `ETag`s differ |
| The run dialog still shows each solve option's description (decision 8) | `run-network.test.tsx`: the dialog shows a description the server answers only with `descriptions=true` |
| The generated SDK holds no operation the app does not call (decision 7, revised) | `make -C frontend api` leaves the tree clean, with Orval's config as on `main` |

Deleted with the pages: `features/frameworks/*.test.tsx`, `explorer/frameworks-tree.test.tsx`,
`shell/section-switcher.test.tsx`, `e2e/frameworks.spec.ts` and its four snapshots.
