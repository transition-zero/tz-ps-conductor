Owner: @jdunkerley

The design was settled on epic #563.

## Goal and scope

The frontend for editing a network's components (§4.4 of the product spec of 17 Aug 2026, which is not in this repository: "the heart of the app"),
over the component API that epic #479 built. A modeller browses each component type in a
grid that tells set values from defaults, edits cells, adds, renames and deletes
components, and saves the whole set of edits as **one titled version**.

The stack builds on #557 (`issue-549-slice-timesteps`, which carries #558's time-axis UI)
and retargets to `main` when #557 lands.

**In:** component types in the explorer tree with counts; one grid per type, generated
from the framework's field metadata; a client-side draft kept across reloads; inline
editing with reference pickers; an Add sheet; rename; delete with a cascade preview; save
with a suggested title; a refused save mapped back to its cell; a draft behind the latest version rebased with
conflict flags. Three small backend rungs that the UI needs.

**Out:** editing series, and charts (a series cell is a read-only chip); read-only views
of an old version and the version-history panel; server-side sort and filter (the grid
loads a whole type; a follow-up moves it to AG Grid's infinite row model); Playwright
journeys (#335).

### Mockups

Built on layout B (Decision 3), in the app's current look, 1440×860.

| | |
| --- | --- |
| ![Grid with a draft](2026-10-06-component-editor-mockups/01-grid-with-draft.png) **1. Grid with a draft.** Changed cells amber, new row green, deleted row struck through, a client-check failure on `p_nom`; tree dots mark changed types. | ![Cell edit](2026-10-06-component-editor-mockups/02-cell-edit.png) **2. Cell editing.** A reference opens a picker of the target type's names; a cleared cell offers Reset to default. |
| ![Add component](2026-10-06-component-editor-mockups/03-add-component.png) **3. Add component.** Required fields, then the grid's default fields, then all; an advisory reference that names nothing warns. | ![Save version](2026-10-06-component-editor-mockups/04-save-version.png) **4. Save.** Suggested title, optional description, every change listed. |
| ![Save refused](2026-10-06-component-editor-mockups/05-save-refused.png) **5. Save refused.** `operations[n]` mapped back to its change, with Go to cell; the draft is kept. | ![Delete with referrers](2026-10-06-component-editor-mockups/06-delete-with-referrers.png) **6. Delete with referrers.** The cascade closure, before it joins the draft. |
| ![Draft behind](2026-10-06-component-editor-mockups/07-stale-draft-rebase.png) **7. Draft behind.** Move changes to the new version: what carries over, what was dropped, what needs you. | |

## Why this is not trivial

- **No UI edits a component today.** Nothing in `frontend/src` calls `editComponents`,
  `updateComponent` or `deleteComponent`; components appear only in query keys
  (`frontend/src/features/networks/delete-network-dialog.tsx:34-60`).
- **The grid wrapper cannot edit.** `DataGridColumn` is an allow-list of `ColDef` keys
  without `editable`, `cellEditor` or `valueSetter` (`frontend/src/lib/data-grid/columns.ts:8-38`),
  `DataGridProps` exposes no events (`data-grid.tsx:11-20`), and `edition.ts` registers no
  editor modules (`edition.ts:1-37`). AG Grid community ships the editors; no package is added.
- **The batch has no title, no cascade and no `removed`.** The title is built inline from
  the operation count (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:1141-1146`); a batch
  delete only re-checks referrers at the end (`routes.py:1189-1194`, `1215-1220`);
  `ComponentBatchWrite` has no `removed` (`contracts/openapi/core-api.yaml:772-797`).
- **Every version's description is already taken** by a request note,
  `"request urn:uuid:<id>"` (`routes.py:1867-1869`), so a user description competes with
  it (Decision 10).
- **No read lists one component's referrers.** `list_referrers` (direct, with attribute and
  strength) and `list_dependents` (the required-only closure) exist
  (`backend/libs/tz_ps_models/src/tz_ps_models/references.py:58-120`) and back the single
  `DELETE ?cascade=true` (`routes.py:1033-1086`), but no route exposes them.
- **`…/{component_name}:referrers` is ambiguous.** Item routes match the name with `.+`
  (`routes.py:138-145`) and a component name may hold `:` and `/` (only `.` and `..` are
  refused, `routes.py:1638-1643`), so that path is already a read of the component named
  `ES3:referrers` (Decision 9).
- **Counting components per type builds the whole model.** `list_components` loads the
  network and counts in Python (`routes.py:1288-1332`). The stored document already holds
  every component's `component_type` and `name`, read without a model by
  `list_component_keys` (`tz_ps_models/network.py:984-994`), and each network record is
  built from that parsed document (`.../adapters/outbound/stored_network.py:164-181`).
  The stored type name's casing varies, so a count must normalise it and map it to the url
  token (`backend/src/tz_ps_composer/component_type_spellings.py:48`) (Decision 8).
- **A cell does not know it holds a series.** A component body never carries one, and an
  update naming one is refused (`routes.py:1646-1680`); the grid reads `series:index`
  (#552) to draw the chip.
- **Columns are more than `fields`.** Port-family members such as `bus2` and `efficiency3`
  are valid body keys (`core-api.yaml` `ComponentBody`; `schemas.py:428-432`).
- **Type spellings differ by place.** An operation's `type` is the url token
  (`generators`), a body's `component_type` the type name (`Generator`), and 409 and
  unresolved-reference locations use the type name (`references.py:25`).
- **A refused batch is located per operation**: `detail` starts `operations[n]` and each
  `errors[].location` is `operations[n].<attr>` or `<Type>.<name>.<attr>`
  (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:428-460`). `mapProblem` handles only
  `body.*` (`frontend/src/features/projects/problem.ts:60-86`), so the draft needs its own
  mapper.
- **The network page is a leaf route** (`frontend/src/routes/_shell/projects/$project/networks/$name.tsx:7-21`);
  child routes need it split into a layout plus an index, keeping each page's
  pending, error and not-found components on the page, not the layout
  (`frontend/CLAUDE.md:175-182`).

## Decisions

All ten were settled by the owner in the design session on 2026-10-06; 8–10 came out of
the evidence gathered after the first seven.

### 1. How edits are saved — **Decided**

- **Option A: a draft, saved as one version** through `components:batch`. Matches spec §4.4
  ("4 unsaved changes", review, discard, save). Needs a title on the batch (Decision 2).
- **Option B: each edit saved at once** through the item routes. Simplest; every cell edit
  is a version.
- **Option C: B now, A later.** Reworks the grid's edit path later.

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

### 2. What the save step asks for — **Decided**

- **Option A: title suggested and editable, description optional.** The title is suggested
  from the draft ("Edit 3 generators, 1 bus"); both are optional on the wire, so a script
  may send a batch without them and keep today's `edit {n} components`.
- **Option B: title required, starting empty** (spec §4.4).
- **Option C: no dialog;** save with the server's title, rename the version later (no
  version-rename route exists).

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

### 3. Where the editor lives — **Decided**

- **Option A: a Components tab on the network page,** with a type rail inside it.
- **Option B: types as children of the network in the explorer tree,** one route per type
  (`…/networks/$name/components/$type`, by url token), the draft owned by a network-level
  layout route. The pattern the Frameworks section already uses
  (`frontend/src/features/explorer/frameworks-tree.tsx:69-134`).

**Recommendation:** B.

**Decided:** B, by @jdunkerley (design session, 2026-10-06).

### 4. A delete that other components require — **Decided**

- **Option A: a referrers read, and `cascade` on a batch delete.** The dialog shows exactly
  what will go before it joins the draft; the batch result lists `removed`.
- **Option B: `cascade` on the batch only,** with no preview.
- **Option C: a cascade delete outside the draft,** through the item route, as its own
  version.

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design session, 2026-10-06). The route's shape is Decision 9.

### 5. How long a draft lives — **Decided**

- **Option A: memory only,** with leave and unload guards.
- **Option B: `sessionStorage`,** per tab, with the same guards.
- **Option C: `localStorage`,** keyed `composer.draft.<project>/<network>`, holding the base
  `version_id`. Survives a reload and a restart; leaving the network keeps it, and the
  tree's dot shows it waits. A network that moved on shows the Draft behind bar (Decision 6).

**Recommendation:** C.

**Decided:** C, by @jdunkerley (design session, 2026-10-06).

### 6. A draft behind the latest version (the network moved on, or a 412 on save) — **Decided**

- **Option A: rebase with conflict flags.** The draft keeps each edited field's value
  before the edit. Re-read the touched types at the new version: a field whose current
  value equals that before-value carries over; one that differs is flagged *v9 has X; you
  set Y from Z*, keep mine or take theirs. An update or delete whose target is gone is
  flagged or dropped; a create whose name is now taken is flagged. No backend change.
- **Option B: re-send the same operations** with the new `If-Match`; the draft wins any
  field changed on both sides, silently.
- **Option C: discard only.**

**Recommendation:** A.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

### 7. How the grid gets its rows — **Decided**

- **Option A: server pages with a pager.** Only name sort and `name_prefix` filter are
  honest; the draft overlay merges per page.
- **Option B: load the whole type** through 200-row pages
  (`core-api.yaml:128-133`) into one cached query; AG Grid's client-side row model
  (`frontend/src/lib/data-grid/edition.ts`) then sorts, filters and searches every column,
  and the reference pickers reuse the same query for the target type's names.
- **Option C: AG Grid's infinite row model,** server pages scrolled in; the same sort and
  filter limits as A.

**Recommendation:** B.

**Decided:** B now, with the intent to move to C, by @jdunkerley (design session,
2026-10-06). The grid reads rows through one row-source hook that also applies the draft
overlay, so C replaces that hook with a datasource and nothing else; a follow-up issue
asks for server-side sort and filter.

### 8. Where the per-type component counts come from — **Decided**

The tree shows a count per type (mockup 1).

- **Option A: `component_counts` on the `Network` body,** url token → count, empty types
  left out. Counted in `build_record` from the document it already parses
  (`stored_network.py:164-181`), so `get_network` and `list_networks` gain it at no extra
  read; the casing of a stored type is normalised and mapped to the url token
  (`component_type_spellings.py:48`). Every network body grows by one small map.
- **Option B: a network-level verb, `GET …/components:counts`,** beside `series:index`
  (`routes.py:524-560`). The `Network` body stays as it is; the tree makes one more request
  per opened network.
- **Option C: no backend change.** The client asks each type's list with `limit=1` and
  reads `total`: 15–30 requests per opened network, each building the full model
  (`routes.py:1288-1332`).

**Recommendation:** A. The tree already holds the `Network` body, the count costs nothing
on the read path, and the project page can show a component count (spec §4.2) from the
same field.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

### 9. The shape of the referrers read — **Decided**

- **Option A: a network-level verb, `GET …/components:referrers?type=<token>&name=<name>`,**
  mirroring `series:index`. No clash with any item path. Answers
  `{required: [{type, name, attribute}], cascade: [{type, name}], advisory: [{type, name, attribute}]}`
  from `list_referrers` and `list_dependents` (`references.py:58-120`), the functions the
  single `DELETE ?cascade=true` uses, so preview and delete cannot disagree. It reads the
  saved version, so the client drops any referrer whose binding field the draft already
  moved, and the save's `removed` is final.
- **Option B: `GET …/components/{type}/{component_name}:referrers`,** registered before the
  item route. Reads naturally, but a component literally named `x:referrers` can then no
  longer be read (`routes.py:138-145`, `1638-1643`).
- **Option C: a dry run of the batch,** `POST components:batch?dry_run=true`, answering the
  `ComponentBatchWrite` (with `removed`) without saving. Previews against the draft's end
  state exactly, but a POST that writes nothing is a new pattern in this API, and every
  preview sends the whole draft.

**Recommendation:** A. It is the smallest route that cannot collide with a component name,
and the save result covers the rare case where the draft changes the closure.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

### 10. What a user's version description does to the request note — **Decided**

Every write sets the version's description to `"request urn:uuid:<id>"`
(`routes.py:1867-1869`).

- **Option A: the user's description replaces the note** when one is given; without one
  the note stays. The correlation id stays in the response's `instance` and the logs.
- **Option B: keep both,** the user's text, a blank line, then the note. Traceable from the
  version alone, but the history panel shows the urn under every described version.
- **Option C: a separate `request` field on `NetworkVersion`,** the description left to the
  user. Cleanest, but a contract change to every version body and a warehouse change to
  store it.

**Recommendation:** A. A version a person described is read by people; the id is still in
the logs.

**Decided:** A, by @jdunkerley (design session, 2026-10-06).

## Changes by package

- `contracts/openapi/core-api.yaml`: `component_counts` on `Network`; `title`, `description`
  on `ComponentBatch`; `cascade` on a delete `ComponentOperation`; `removed` on
  `ComponentBatchWrite`; `GET …/components:referrers?type=&name=` and its body.
- `backend/libs/tz_ps_datawarehouse`: counts in the record built from the stored document.
- `backend/libs/tz_ps_http`: schemas and routes for the above; batch title and description
  threaded to `Network.save(title=, description=)` (`backend/src/tz_ps_composer/network.py:160-179`).
- `backend/src/tz_ps_composer`: cascade inside a batch, reusing `remove_component_and_dependents`
  (`network.py:714-730`); a referrers read wrapping `list_referrers` and `list_dependents`.
- `frontend/src/sdk/generated`: regenerated (`pnpm generate-api`).
- `frontend/src/lib/data-grid`: editing options on `DataGridColumn` and `DataGridProps`
  (editable, editor, value setter, cell-changed callback, row selection), and the community
  editor and selection modules in `edition.ts`; kept edition-neutral.
- `frontend/src/routes/_shell/projects/$project/networks/`: `$name.tsx` becomes a layout;
  `$name/index.tsx` the overview; `$name/components.tsx` the draft layout;
  `$name/components/$type.tsx` the grid.
- `frontend/src/features/explorer`: a network node expands to its types with counts and
  draft dots.
- `frontend/src/features/components/` (new; added to `scripts/check-boundaries.ts`):
  - `draft/`: the pure draft model and its `localStorage` store;
  - `rows/`: the row-source hook (whole type, draft overlay), the seam for the infinite model;
  - `grid/`: columns from `FieldDescription` and port families, set-vs-default renderer,
    editors (number with unit, bool, string, reference picker on cmdk, reset to default),
    series chip from `series:index`, column chooser remembered per type;
  - `add/`, `delete/`, `save/`, `rebase/`: the sheet and dialogs in the mockups;
  - a batch problem mapper from `operations[n]` and `<Type>.<name>.<attr>` to draft entries.

### The draft model

One entry per component, keyed by `(url token, original name)`:

- **update**: a merge patch and each touched field's value before the edit; a rename is a
  `name` in the patch.
- **create**: the full body.
- **delete**: `cascade`, and the referrers the preview read.

Rules: an edit back to its before-value leaves the patch, and an empty patch leaves the
draft; editing a draft-created component changes its body, and deleting it removes the
create; deleting an updated component replaces the update; Reset to default is `null` in a
patch and an absent field in a create; every changed cell and review row has Revert.

**Renames.** The grid shows names as the draft leaves them. A rename also rewrites
references to the old name inside other draft entries (saved components are rewritten by
the server). The batch goes **renames, then creates and updates, then deletes**, so every
reference it carries already uses the new names when the server checks references after
the last operation. A swap (A→B, B→A) is left to the server to refuse.

**Client checks** are only a value that parses as its `value_type` (`bool`, `int`, `float`,
`string`, with `"Infinity"`, `"-Infinity"`, `"NaN"` for an extended float) and a required
field left empty. Everything else is the server's, shown verbatim at the field.

**Saving.** `POST components:batch` with `If-Match: "<base version>"`, title and
description. 200 clears the draft, invalidates the network, its versions and the touched
types, and toasts "Saved v9" (plus "· N warnings", opening the advisory references, and
the `removed` list when it differs from the preview). 422, 404 and 409 `component-exists` /
`component-has-referrers` map to their entry and cell, and the dialog stays open with Go to
cell. 412 and 409 `version-conflict` open the rebase (Decision 6).

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The network body carries a count per type, by url token, empty types absent | HTTP route test on `GET …/networks/{name}` and the list; contract conformance |
| A batch saves its title and description; without them the title is `edit {n} components` | HTTP route test, then `GET …/versions` |
| A batch delete with `cascade` removes the closure and lists it in `removed`; without it a required referrer refuses | HTTP route tests on `components:batch` |
| The referrers read lists required, cascade and advisory, matching what `DELETE ?cascade=true` removes | HTTP route test comparing the read with the delete's `removed` |
| Draft: edits coalesce, revert empties, renames rewrite draft references, `toBatch` orders renames, creates and updates, deletes | vitest on the `features/components/draft` public API |
| Rebase carries over, flags conflicts, drops gone targets | vitest on the draft public API |
| The tree lists a network's types with counts and draft dots | route test, `renderWithRouter` with msw |
| The grid shows set values in full ink, defaults muted, units in headers, series chips | route test on `…/components/generators` |
| A cell edit joins the draft, survives a reload, and the bar counts it | route test; re-render reads `localStorage` |
| Save posts the operations with `If-Match` and the title, and clears the draft | route test asserting the request msw received |
| A refused save marks the cell with the server's message | route test with a `problemResponse` 422 at `operations[1].p_nom` |
| Add, rename and delete (with the cascade dialog) produce the right operations | route tests |
| A 412 on save opens the rebase with the conflicting field flagged | route test |

Every UI PR embeds light and dark screenshots at 1440×860 on `pr-assets`.

## Sub-issues

1. #564
2. #565
3. #566
4. #567
5. #568
6. #569
7. #570
8. #571

After the stack: a follow-up issue for server-side sort and filter on the component list,
and the grid's move to the infinite row model (Decision 7).
