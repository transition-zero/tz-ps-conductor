# Networks CRUD: The Remaining Part

2026-09-30 · James Dunkerley

This design was approved on epic #326, and this file is now its source.

It is "PR D" of `docs/specs/2026-09-21-networks-crud-design.md` (lines 228–496), checked
against `main` at `f0c57b3d`. PR C was delivered by the objects-by-default stack, and it
handed the `expected_version_id` contract test on to PR D (spec:54-57, :63-65, :215-219).
Paths are relative to the repository root.

## Goal and scope

A modeller can delete a network, and so empty a project and delete it. They can do this over
HTTP, in the Python API and in the UI. A network gains a description of its own, which the
modeller can read and edit. The epic also closes the version-addressing and concurrency gaps
that the networks design leaves to PR D.

**In scope:**
- `DELETE …/networks/{name}`.
- The version routes.
- The optimistic-concurrency guard: `expected_version_id`, then `If-Match`, then 412.
- A network-level description: in the model, the contract and the Python API, set at
  create and changed by `PATCH …/networks/{name}` (Decision 11).
- The Python API for all of the above.
- The frontend delete actions, and showing and editing the description, with a stale edit
  shown as a conflict.

**Out of scope, or settled by a decision below:**
- A `PUT` replace (Decision 1).
- Paging, which #327 already owns for `…/networks` (Decision 7).
- Network rename.
- Component CRUD.

## Why this is not trivial

1. **A literal `PUT` replace would lose every series.**
   - The spec says "anything absent from the body is absent from the new version" (spec:313), and a client round-trips the shape that `GET …/components` returns (spec:311-312).
   - That body never carries a series: `serialize_write_body` strips every series value (`backend/libs/tz_ps_models/src/tz_ps_models/component.py:373-379`), and no route reads input series back (`docs/specs/2026-09-23-series-patch-design.md:242-247`).
   - So get → edit → put would delete every uploaded series. Carrying series inline instead would break #290's rule that no number becomes a Python float (`routes.py:295-305`).
2. **The concurrency guard cannot live in the route.**
   - The git adapter reads the tip itself inside `update` (`git_json_network_warehouse.py:816-822`, called at `:604-610`). A stale `parent_version_id` therefore branches and becomes current, with no conflict (`warehouse.py:311-313`).
   - The port forbids check-then-write (`warehouse.py:315-319`).
   - `Project.save_network` passes `network.version` as the parent (`backend/src/tz_ps_composer/project.py:285-288`). So today, a stale Python save silently displaces a newer version.
   - `expected_version_id` must go down to `NetworkWarehouse.update` (`warehouse.py:266-274`) and into both adapters.
3. **Git's network delete ignores a pending project rename.**
   - Every write checks `_is_a_rename_pending` (`git_json_network_warehouse.py:399-401`, `:529-536`), but `delete` (`:1006-1032`) and `delete_version` (`:961-1004`) do not.
   - A delete that lands between a rename's intent and its ref transaction removes the refs the roll-forward expects (`_git_rename.py:103-133`).
   - No test covers it.
4. **The version-delete refusals have no Problem mapping.**
   - `LastVersionError`, `CurrentVersionCannotBeDeletedError` and `VersionHasDerivedVersionsError` are raised at `git_json_network_warehouse.py:986-997` and `json_network_warehouse.py:465-471`.
   - They are absent from `_PROBLEM_BY_ERROR` (`tz_ps_http/app.py:220-286`), so they become 500s as soon as a route exists.
   - `CurrentVersionCannotBeDeletedError` is not re-exported from `tz_ps_composer` (`backend/src/tz_ps_composer/__init__.py:3-12`).
5. **Run history outlives the network.**
   - Run records live in the run store, and a `Run` keeps naming the network (`routes.py:622-635`).
   - The runner already copes:
     - results answer 409 `results-expired` (`libs/tz_ps_runner/src/tz_ps_runner/runner.py:144-151`, `app.py:237-239`);
     - a queued run fails with "no longer stored" (`worker.py:181-183`);
     - a publish after the delete writes nothing (`worker.py:229-234`).
   - Whether that behaviour is the one we want is Decision 3.
6. **AG Grid's row context menu is enterprise-only, and is refused at compile time** (`frontend/src/lib/data-grid/columns.ts:5-17`). A row menu has to be a cell-renderer column holding the shadcn `DropdownMenu`, and no grid has one yet (`networks-grid.tsx:33-77`).
7. **A network has no title or description of its own.**
   - A `Network` has only project, name, framework, created_at, version_id, status, metadata and timesteps (`contracts/openapi/core-api.yaml:207-243`, `tz_ps_http/schemas.py:169-177`). Title and description belong to a version (`schemas.py:184-192`).
   - The network page is a header and nothing else (`frontend/src/features/networks/network-page.tsx:33-57`).
   - So #326's original "title and description of a save" has nothing on the page to attach to.
   - The network needs a description of its own: a project keeps one on itself and updates it
     in place (`backend/libs/tz_ps_models/src/tz_ps_models/project.py:15-27`), but
     `NetworkModel` has none (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:56-100`).
     The only "description" a network has today is each version's save message
     (`backend/libs/tz_ps_models/src/tz_ps_models/version.py:44-45`).

## Already done

| Item | State | Evidence |
| --- | --- | --- |
| The port's `delete` and `delete_version` | done | `warehouse.py:455-473` |
| JSON adapter's delete and delete_version | done; delete_version always refuses, since JSON keeps one version | `json_network_warehouse.py:459-471` |
| Git adapter's delete and delete_version | done, but not rename-aware (see above) | `git_json_network_warehouse.py:961-1032` |
| A project delete refused while it holds networks | done, in both adapters, in the contract and in BDD | `json_project_warehouse.py:250-261`, `git_json_project_warehouse.py:316-337`, `core-api.yaml:624-650`, `api_lifecycle.feature:351-357` |
| The UI's project delete item enables at zero networks | done by construction; it only needs the network delete to invalidate the listing | `frontend/src/features/projects/project-actions.tsx:21-57` |
| Alert dialog and toast pattern | done, for projects | `delete-project-dialog.tsx:39-79` |
| A 404 shows as a not-found page | done | `network-page.tsx:21-30` |
| The series staging space (#290) | nothing needed: staging is per call | `project.py:255-262`, `series_patch.py:52-61` |

**Not started:**
- The composer's `delete_network` and `delete_network_version`.
- Both HTTP routes, and their contract entries.
- `PUT`, `If-Match`, 412 and `ETag`.
- The version routes, and the three 409 mappings.
- The delete cases in the shared network contract suite.
- The frontend delete actions.

## Decisions

### 1. What "update a network" means over HTTP — **Decided**

- **Option A: a `PUT` full replace, as the spec has it.**
  - It needs a new request schema and a rule for series.
  - If series are carried forward, it is not a replace, which contradicts spec:313 and series-patch:63-64 ("one verb must not mean both").
  - Otherwise, a series read route has to be built first, so that a client can send them back.
  - It is size L on its own.
- **Option B: no new write route.** An optional `If-Match` on the writes that already exist: `POST …/components/{type}` (`routes.py:396-424`) and `PATCH …/series` (`routes.py:273-310`).
  - These are the writes a UI will call first, so the 412 is worth having now, over a small surface.
  - `PUT` waits until a series read exists.
- **Option C: `PATCH …/networks/{name}` for network-level fields.**
  - The only mutable one is `timesteps` (`schemas.py:162`), and changing it makes every stored series the wrong length.
  - Name is rename, framework is fixed at create, and status and metadata are solve output (spec:314-316).
  - So there is little to patch, and a hard validation problem.

**Recommendation:** B. The port guard goes in now, and `PUT` waits for the component-editing work, once a series read exists.

**Decided:** B, by @jdunkerley (2026-09-30), "for now". A `PATCH …/networks/{name}` for the new description is settled separately, under Decision 11.

### 2. What `If-Match` carries, and 412 against 409 — **Decided**

- **Option A: the `version_id` as a strong entity-tag, `"<version_id>"`** (spec:332).
  - The generated SDK cannot read response headers (`orval.config.ts`, `includeHttpResponseReturnType: false`), so the client takes the value from the body's `version_id`, which every network body carries.
  - `ETag` is emitted on reads and writes, for caches.
- **Option B: an opaque hashed ETag.** The frontend would need a header it cannot read.

**Also:**
- 412 `precondition-failed` means "your `If-Match` is stale".
- The existing 409 `version-conflict` (`app.py:234`) stays for a race lost inside the write.
- DELETE takes no `If-Match` (spec:394-395).
- **JSON honours the guard as well.** It compares `_read_version_id` under its existing record lock (`json_network_warehouse.py:172-175, 296-301`). This replaces the spec's 501 `PreconditionUnsupportedError` path (spec:383-392). Each write stores a fresh token in the record as its `version_id`, so two writes inside one clock tick still differ; a record written before the token keeps its mtime id until its next write (**Decided** by @jdunkerley, 2026-10-02).

**Recommendation:** A, with the three rules above, and the JSON guard in place of a 501.

**Decided:** A as recommended, by @jdunkerley (2026-09-30): `If-Match` carries the `version_id`; 412 `precondition-failed` is kept apart from the 409 `version-conflict`; DELETE takes no `If-Match`; the JSON adapter honours the guard instead of answering 501.

### 3. What deleting a network does to its runs and results — **Decided**

- **Option A: keep the run records; results answer 409 `results-expired`.**
  - This is today's behaviour, and tests already pin it (`runner.py:144-151`, `worker.py:181-183, 229-234`, `test_local_solve_worker.py:91`).
  - The rename design relies on it (`docs/specs/2026-09-28-rename-project-design.md:110-114`).
  - The cost: `GET /runs` lists runs that name a network which no longer exists (`routes.py:581-583`).
- **Option B: refuse the delete while a run is queued or running** (409 `network-has-active-runs`).
  - The delete path needs the runner, which `Project` does not have.
  - It needs a run-store query by network.
  - It is racy unless the delete shares a lock with submit.
- **Option C: delete the runs too.**
  - The run store has no delete, so this needs a migration (`_migrations/versions/0001-0003`).
  - It needs a cross-store step, which cannot be atomic.

**Recommendation:** A, plus one BDD scenario pinning `results-expired` after a delete.

**Decided:** A, by @jdunkerley (2026-09-30), for this epic, with a follow-on that moves to cleaning up a network's runs when the network is deleted (see "What this leaves to a later part").

### 4. Git history on delete — **Decided**

- **Option A: delete the refs, as implemented** (`git_json_network_warehouse.py:1006-1032`).
  - The commits become unreachable. The app never runs `git gc`, so they stay on disk until someone runs it by hand.
  - The name can be reused cleanly.
  - This matches `delete_` meaning "remove from storage, permanently" (`backend/CLAUDE.md:1269`), and matches what JSON does.
- **Option B: tombstone, by moving the refs under a `deleted/` namespace.**
  - It allows undo, and keeps old runs' results reachable.
  - Every ref scan, the migration scan and the rename's ref transaction would have to skip tombstones.
  - The adapters would diverge.

**Recommendation:** A. Undo goes on the list of things this part leaves to a later one.

**Decided:** A, by @jdunkerley (2026-09-30), with a follow-on to run `git gc` periodically, so the unreachable objects a delete leaves do not stay on disk for ever (see "What this leaves to a later part").

### 5. A project delete: refuse while it holds networks, or cascade — **Decided**

- **Option A: keep the refusal.**
  - The backend is unchanged.
  - The UI already enables delete at zero networks (`project-actions.tsx:30-36`).
- **Option B: cascade**, always, or behind `?cascade=true`.
  - It needs a loop over the networks under the project lock, whose lock order is project then networks (`json_project_warehouse.py:253-256`).
  - A partial failure leaves a half-emptied project.
  - It contradicts the contract's "Does not cascade" (`core-api.yaml:628-630`).

**Recommendation:** A.

**Decided:** B, by @jdunkerley (2026-09-30): add the ability to cascade, and offer it on the project screens. As proposed for the shape (still open to change on this issue):
- **Opt-in:** `DELETE /api/projects/{project}?cascade=true` deletes the project's networks and then the project. Without `cascade`, a project that holds networks is still refused with 409, so no existing client deletes networks by surprise. The contract's "Does not cascade" becomes "Cascades only when asked".
- **Under the project lock:** the cascade holds the project lock and takes each network lock in turn, in the existing order of project, then networks (`json_project_warehouse.py:253-256`). A network created mid-cascade waits for the lock and then finds the project gone.
- **Stopping part-way:** JSON deletes network by network, so a crash can leave a half-emptied project. The cascade can be run again and finishes the job, since deleting what is already gone is not an error inside a cascade. Git deletes every network's refs and the project record in one `update-ref` transaction, so it is all or nothing.
- **Runs:** as Decision 3, the deleted networks' run records stay, and their results answer `results-expired`.
- **A pending rename:** like a network delete (sub-issue 1), the git cascade finishes a pending rename of the project first.
- **Python API:** `Project.delete(cascade=False)`, or the factory's delete taking `cascade`, following the existing delete's shape.
- **UI:** when the project holds networks, the delete item stays enabled and its dialog says it will delete the project and its *N* networks, and asks the modeller to type the project's name to confirm. With no networks, the dialog is unchanged.

### 6. Which version routes ship — **Decided**

- **Option A: all of them, in one backend part.**
  - `GET` and `DELETE …/versions/{id}`, and the filters on `GET …/versions`: `solved`, `status`, `run_id` and `parent_version_id` (they are already in the Python API, `project.py:132-149`).
  - The three 409 mappings: `last-version`, `current-version` and `version-has-derived-versions`.
  - `Project.delete_network_version`.
  - There is no frontend consumer yet. On JSON, `DELETE` always answers `last-version`.
- **Option B: only the 409 mappings now, and the routes later.**

**Recommendation:** A, as its own part after the delete, so that it doesn't hold up the UI.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

### 7. Paging — **Decided**

- **Option A: here**, as spec:422-434 has it.
- **Option B: networks paging stays with #327,** which already specifies `limit`, `offset` and search for `…/networks`. Versions paging moves there too, or is deferred.

**Recommendation:** B, so that two epics don't edit one route.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

### 8. The frontend's first edit — **Decided**

- **Option A: edit the network's description** (Decision 11), on the network page, with `If-Match` from the body's `version_id`.
  - It keeps #326's criterion "a stale `If-Match` reaches the UI as a conflict" in this epic.
  - It is the smallest real edit the UI can make.
- **Option B: no update UI in this epic.** The conflict criterion moves to the network overview or component-editing epic, and BDD pins the backend's 412 here.
- **Option C: edit a version's title and description.** Only possible as the title of a new save, and there is nothing on the page to save.

**Recommendation:** A.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

### 9. How the frontend treats a 404 and a 412 — **Decided**

- **A delete that answers 404 `network-not-found`,** because someone else deleted it first:
  - (a) treat it as done: invalidate, and toast "{name} was already deleted.";
  - (b) toast the problem's `detail` as a failure, the pattern at `delete-project-dialog.tsx:43-45`.
- **After deleting the network being viewed:** navigate to the project first, then `removeQueries` for the network, its versions, components and results. This is the order at `delete-project-dialog.tsx:47-57`, and it stops the page refetching into an error.
- **A 412, once it has a consumer:** toast "{name} changed since you opened it.", with a Reload action.

**Recommendation:** (a) for the 404, plus the navigation order above.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

### 10. Python API names — **Decided**

- **Option A: `Project.delete_network(name)` and `Project.delete_network_version(name, version_id)`.**
  - This follows spec:455-464 and the verb table (`backend/CLAUDE.md:1267-1269`).
  - `save_network_version` becomes private (spec:471-474).
- **Option B: `Network.delete()`.**
  - It reads well, but a `Network` in hand may be unsaved.
  - It would be a second way to do one thing.

**Recommendation:** A. Open PR #314 renames other `Project` methods, but not these, so whichever lands second rebases.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

### 11. Where a network's description lives, and what changing it does — **Decided**

- **Option A: a field on `NetworkModel`, so it is versioned.**
  - Both adapters already store the whole model, so storage needs no new place.
  - A `PATCH` of the description saves a new version. Its title says so, for example "Changed the description".
  - Its history travels with the network, like everything else in it. A rename carries it.
  - The cost: each edit adds a version, so editing the description of a solved network gives it an unsolved current version. That is the rule for every other change today.
- **Option B: a field on the network record, changed in place, like a project's description.**
  - It matches `ProjectModel` (`project.py:15-27`), and an edit does not touch the network's version or its solve status.
  - `NetworkRecord` holds only record-level facts that never move (`network.py:955-984`). The git adapter has nowhere to keep a mutable record field yet: it needs a new ref or blob beside the version refs, which every ref scan, the migration and the rename's ref transaction must then carry.
  - The two adapters would store it differently.
- **Option C: show the current version's description (the save message) as the network's.** No model change, but it mixes up "what this network is" with "what this save changed", and it changes on every save.

**Also:**
- `POST …/networks` accepts an optional `description` (default `""`).
- The `Network` body in the contract gains `description` (`core-api.yaml:207-243`).
- `PATCH …/networks/{name}` takes `{"description": …}` and nothing else for now, with an optional `If-Match` (Decision 2). An unchanged description writes nothing, as a project's does.
- The Python API: `Network.description`, set at create, and saved like any other change.

**Recommendation:** A. It needs no new storage, keeps the adapters alike, and gives the description a history. The cost of a new version per edit is the same rule every other network change already follows.

**Decided:** as recommended, by @jdunkerley (2026-09-30).

## Changes by package

- **`tz_ps_datawarehouse`:**
  - `NetworkWarehouse.update(..., expected_version_id: VersionId | None = None)`. The guard is on the tip, not the lineage (spec:352-381).
  - The git guard expects `expected_version_id` instead of the tip it read for itself.
  - The JSON guard compares under its record lock.
  - Git's `delete` and `delete_version` are made rename-aware, retrying through `_write_after_any_pending_rename`.
  - The delete and delete_version cases, and the `expected_version_id` contract test, go into `test_network_warehouse_contract.py`.
- **`tz_ps_models`:**
  - `NetworkModel.description: str = ""` (Decision 11, option A).
- **`tz_ps_composer`:**
  - `Project.delete_network` and `Project.delete_network_version`.
  - `Network.description`, set at create.
  - An optional `expected_version_id` on `save_network` and `Network.save`.
  - `save_network_version` made private.
  - `CurrentVersionCannotBeDeletedError` re-exported.
- **`tz_ps_http`:**
  - `DELETE …/networks/{name}` (204; 404, 503).
  - `GET` and `DELETE …/versions/{version_id}`, with filter query parameters.
  - Problem mappings: `last-version`, `current-version` and `version-has-derived-versions` (409), and `precondition-failed` (412).
  - `If-Match` on the existing write routes, and `ETag` on network reads and writes.
  - `description` on `POST …/networks` and on the `Network` body, and
    `PATCH …/networks/{name}` for it.
- **`contracts/openapi/core-api.yaml`:**
  - The operations above.
  - The `delete_project` 409 text now points at network delete (`:628-630`).
- **`frontend`:**
  - Regenerate the SDK.
  - A `DeleteNetworkDialog`, modelled on `delete-project-dialog.tsx`.
  - A `NetworkActions` menu, in:
    - an actions column in `networks-grid.tsx`;
    - a `SidebarMenuAction` on each network node in `explorer.tsx:218-232`;
    - `PageHeaderActions` in `network-page.tsx`.
  - Invalidate `getListNetworksQueryKey(project)`.
  - The network page shows the description, with an edit that sends `If-Match` and shows a
    412 as a conflict with a Reload action.
  - Screenshots in the PR.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A network deletes over HTTP and in the Python API, on both backends | `api_lifecycle.feature` outline on `<backend>`: create, delete (204), `GET` answers 404 `network-not-found`, and the listing is empty. `tests/test_project.py`: `delete_network`; an absent name raises `NetworkNotFoundError`. |
| Emptying a project lets it be deleted | BDD: project and network; delete the project (409); delete the network; delete the project (204). |
| A deleted network's runs answer `results-expired` | BDD: solve, delete, then `GET /runs/{id}/results` answers 409 `results-expired`. |
| A delete racing a pending rename loses neither | `test_git_rename.py`: stop a rename at each point it can stop, then delete the network under the old project. The rename finishes, the delete raises `NetworkNotFoundError`, and the network and its series remain under the new project. |
| The contract and the routes agree | `api_contract_conformance.feature` (existing, both ways). |
| Version routes and refusals | BDD: `GET …/versions/{id}`; an unknown id answers 404; deleting the current version answers 409 `current-version`; a version with a child answers 409 `version-has-derived-versions`; the only version answers 409 `last-version`; the filters narrow. `api_problem_documents.feature`: the three slugs. |
| The swap is atomic | `test_network_warehouse_contract.py`, both adapters: a write naming a displaced `expected_version_id` raises, and the displacing write survives. A mismatched `parent_version_id` lands while the tip is Y, and raises once the tip has moved. |
| A stale `If-Match` answers 412, not 500 | BDD: two writes with the same `If-Match`; the second answers 412 `precondition-failed`; an unchanged `If-Match` succeeds. |
| The UI deletes from the row, the tree and the page | `networks-grid`, `explorer.test.tsx` and `network-page.test.tsx` through MSW: confirm; toast "Deleted {name}."; the network leaves the grid and the tree; the page moves to the project; a refusal toasts its `detail`; a 404 counts as already deleted. |
| A network has a description | BDD on both backends: create with a description; `GET` returns it; `PATCH` changes it and saves a new version; an unchanged `PATCH` writes nothing; a `PATCH` with a stale `If-Match` answers 412. `tests/test_network.py`: `Network.description` round-trips through save and get. |
| The UI edits the description, and shows a conflict | `network-page.test.tsx` through MSW: the description shows; an edit saves and shows the new value; a 412 shows "{name} changed since you opened it." with Reload, and Reload shows the other edit. |
| A project deletes with its networks when asked | BDD on both backends: a project with two networks; `DELETE` without `cascade` answers 409; `DELETE ?cascade=true` answers 204; the project and both networks answer 404; their runs answer `results-expired`. JSON: a cascade stopped after the first network is run again and finishes. Git: a cascade racing a pending rename loses neither. `tests/test_project.py`: the cascade flag, and the refusal without it. |
| The UI deletes a project with its networks | `project-page.test.tsx` and `explorer.test.tsx` through MSW: with networks, the dialog names the count and asks for the name; the wrong name keeps Delete disabled; the right name deletes, toasts, and navigates home. |
| Project delete enables once its networks are gone | `project-page.test.tsx`: disabled with one network; delete it; the item enables; the project deletes. |

## What this leaves to a later part

- Networks and versions paging: #327.
- A `PUT` replace, once a series read route exists: the network overview or component-editing epic.
- Undo of a network delete: git tombstones (Decision 4, option B).
- **Run `git gc` periodically** (the follow-on to Decision 4). A deleted network's commits become unreachable but stay on disk until `git gc` runs, and the app never runs it. The follow-on decides where it runs (a scheduled job, a housekeeping step on startup, or a CLI command), how often, and that it must not run while a write holds a lock. It is #423.
- **Cleaning up a network's runs when it is deleted** (the follow-on to Decision 3). Today the run records stay, and their results answer 409 `results-expired`. The follow-on removes them instead. It needs a delete in the run store, with a migration (`_migrations/versions/0001-0003`), a rule for queued and running runs (refuse, cancel or let them fail), and a cross-store step that runs after the network delete, since the two stores cannot share one transaction. It is #422.
