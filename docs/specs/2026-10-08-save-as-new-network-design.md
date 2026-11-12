Owner: @jdunkerley

The design was settled on epic #674, and this spec is now its source.

> **How this was decided.** On 2026-10-08 the owner asked to build #674 and answered four questions (Decisions 1–4). Every other decision is **Decided (delegated)**: taken by Claude under the owner's instruction to build it unattended, and recorded here for the owner to confirm or overturn. As with #633, the work proceeds as stacked draft PRs titled `ISSUE 674: … (part n)`, off `main`; sub-issues are not created unless the owner adds `epic:approved`.

## Goal and scope

A modeller copies a network, at its current version or any listed version, under a new name in any project, so a model can be branched into scenarios and each solved on its own.

**Out:** comparing two networks (a later follow-on to `versions:compare`), copying several networks at once, the Versions page's per-row action (it follows once the #633 stack merges), and a copy that avoids loading the model (#654's approach, later).

## Decisions

### 1. Results — **Decided**
The copy starts `not_run`: the source version's results are dropped, as on a restore. By @jdunkerley (2026-10-08).

### 2. Lineage — **Decided**
The copy's first version records where it came from, `copied_from`: the source project, network and version, as a restore records `restored_from`. By @jdunkerley (2026-10-08).

### 3. Destination — **Decided**
Any project, defaulting to the source's, and saving to another project must be easy. By @jdunkerley (2026-10-08).

### 4. Process — **Decided**
An epic on `main`, built unattended as stacked draft PRs: the backend, then the dialog. By @jdunkerley (2026-10-08).

### 5. How the copy is written — **Decided (delegated)**
Load the source version's model, clear its results, set the destination's project and name, and create it with `NetworkWarehouse.add`, which already refuses a name in use and a missing project. This reads and writes every number, like #636's restore; a fast copy from stored documents is #654's follow-up.

### 6. The route — **Decided (delegated)**
`POST /projects/{project}/networks/{name}:copy` with body `{name, project?, version_id?, title?, description?}`; `project` defaults to the source's and `version_id` to the current version. It answers 201 with the new `Network` and a `Location` header, like `create_network`. No `If-Match`: the source is not written. Errors as the existing routes map them: unknown source network or version 404, destination project missing 404, name in use 409 `network-exists`, an invalid name 422.

### 7. The first version's title — **Decided (delegated)**
`Copy of <network> v<n>` (the source network's name and version number), unless `title` is sent; the batch title rules apply. The description defaults to the request note.

### 8. How `copied_from` is stored and served — **Decided (delegated)**
`VersionInfo.copied_from: CopiedFrom | None` in `tz_ps_models`, `CopiedFrom = {project, network, version_id}`. The git warehouse writes it as commit trailers on the copy's first commit and reads them back; the JSON warehouse stores none, as it stores no other genealogy. The contract's `NetworkVersion` gains an optional nullable `copied_from` object.

### 9. File-backed storage — **Decided (delegated)**
The source must be its current version (an older id is 404, as for restore); the copy is written as any create.

### 10. The dialog — **Decided (delegated)**
"Save as new network…" in the network page's actions menu opens a dialog: a project picker, a name, the version to copy from (default current, listed as `v<n> <title>`), and an optional description. An open draft on the source is not copied, and the dialog says so.

- **Another project is one choice away** (Decision 3). The project picker is the dialog's first field, beside the name, never behind an "advanced" toggle. It defaults to the source's project, lists every project (`<No Project>`, through `projectLabel`, only once its listing holds a network or while it is the chosen project), and can be searched by typing.
- **The name follows the project.** It is suggested as the next free variant of the source name among the chosen project's networks, and the name-in-use check runs against that project. Switching project re-suggests the name unless the person has typed one.
- **On success:** a toast "Created <name> in <project>.", both projects' network lists and the explorer refreshed, and navigation to the new network.

### 11. Showing the lineage — **Decided (delegated)**
The new network's page shows "Copied from <project> / <network> v<n>" under its title, linking to the source network. The Versions page shows it on the first version once the #633 stack has merged.

## Changes by package

- `tz_ps_models`: `CopiedFrom`, `VersionInfo.copied_from`.
- `tz_ps_datawarehouse`: `add(..., copied_from=None)` on both adapters; git trailers.
- `tz_ps_composer`: `Project.copy_network(name, *, to_project, to_name, version_id=None, title=None, description="")`.
- `tz_ps_http`: the route and schemas; contract; regenerated SDK.
- Frontend: `features/networks/save-as-network-dialog.tsx`, the menu entry, the lineage line.

## Test plan

| Acceptance criterion | Test |
| --- | --- |
| A copy at a named or current version, in the same or another project, compares as identical to the source version; the source is unchanged | HTTP BDD, git warehouse |
| The copy is `not_run` with no results; `copied_from` names the source | HTTP BDD |
| 404 unknown source or version or destination project, 409 name in use, 422 bad name; file-backed refuses an older version | HTTP BDD, both warehouses |
| `copied_from` round-trips on git, None on JSON | warehouse contract tests |
| The dialog posts the right body, toasts, navigates, refreshes the list; refusals map to fields | route tests |
| Saving to another project: the picker lists every project, the name is suggested and checked against the chosen project, and the copy lands and opens there | route test |
| The lineage line links the source | route test |

## Parts

### Part 1. Copy a network (backend)
Commits this design as the spec. Decisions 5–9; the contract and SDK.

### Part 2. Save as new network (frontend)
Decisions 10–11, with screenshots.
