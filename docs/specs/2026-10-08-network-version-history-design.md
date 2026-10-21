> `keeps_history` on the versions listing was replaced by `GET /capabilities` (`network_history`) in #872.

Owner: @jdunkerley

The design was settled on epic #633. Decision 14 and the follow-up issues were added here after it, on 2026-10-08, and the epic does not carry them.

> **How this was decided.** On 2026-10-07 the owner asked, before going to bed, for "a design and initial implementation for viewing the version history of networks and allowing comparison between 2 points in the version tree… [and] copy an old version to latest… keeping a log of all decisions taken". The owner answered five questions (Decisions 1–5). Claude took Decisions 6–13 under that instruction; the owner confirmed all eight on 2026-10-08, and decided Decision 14 the same day. Sub-issues are not created until the owner adds `epic:approved`. The work proceeds as stacked draft PRs titled `ISSUE <this>: … (part n)`, on top of the run epic's stack (#619, top PR #632).

## Goal and scope

A modeller can:
- **see a network's history as a tree**, including run versions that branched off because someone saved in between;
- **compare any two versions**: what components were added, removed or changed (field by field), whether the time axis changed, and which input series changed;
- **restore an old version** as a new version on top of the current one.

**Out:** comparing series values, merging branches, deleting versions from the UI (the API already allows deleting leaves), paging the versions list, and a version timeline chart.

### Mockups

| | |
| --- | --- |
| ![](2026-10-08-network-version-history-mockups/01-network-link.png) **1.** The network page's version text links to the Versions page. | ![](2026-10-08-network-version-history-mockups/02-history.png) **2.** The Versions page: the tree with branches, the current version marked, status, Compare with current, Restore…, and selecting two to compare. |
| ![](2026-10-08-network-version-history-mockups/03-compare.png) **3.** The comparison: a summary row, then per type added, removed and changed (old → new per field), the time axis and input series. | ![](2026-10-08-network-version-history-mockups/04-restore.png) **4.** Restore: a new version on top of the current one, with an editable title; results are cleared. |

## Why this is not trivial

- **History is a DAG.** A git-warehouse `version_id` is a commit sha, and the parent is the commit's parent (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/git_json_network_warehouse.py:251-261`, `_git.py:439-440`). A run's version is written as a child of the version it read, and becomes current only by compare-and-set (`backend/libs/tz_ps_runner/src/tz_ps_runner/worker.py:279-291`; `git_json_network_warehouse.py:688-699`). So an overtaken run version is a side branch. A Python `Network` saved stale also forks (`warehouse.py:339-342`; `backend/src/tz_ps_composer/project.py:557-588`).
- **`version_number` counts depth, not order.** It is the parent's number + 1 (`git_json_network_warehouse.py:553-556`), so siblings share a number. Everything keys on `version_id`.
- **The versions list has no "current" flag and no paging** (`contracts/openapi/core-api.yaml:2319-2378`, `NetworkVersionPage` :355-361). The client compares with `Network.version_id` (`frontend/src/features/networks/network-version.tsx:18-20`).
- **A file-backed warehouse keeps one version,** with a new id on every write and no genealogy (`json_network_warehouse.py:177-186, 263, 456-457`; contract :2335-2337).
- **A cheap comparison is possible from stored documents.** A version's document holds component bodies without series, plus a `parameters` list whose series entries carry `form`/`length` (`tz_ps_models/network.py:441-489`; `_series_codec.py:115-158`). It is read with one `git cat-file` (`_read_document_at_commit`). The series index is `list_held_series` (`_input_series.py:72-80`). Loading a whole model at a version reads every parquet partition (`_git.py:601-610`), which the comparison must avoid.
- **The existing `build_network_diff`** (`adapters/outbound/_diffing.py:13-43`) diffs an in-memory model against a stored version, compares series values, has no field-level old → new values, and is used only in tests.
- **Restoring naively forks and keeps results.** Saving a model loaded at v5 makes the new version a child of v5 numbered v5 + 1, colliding with v6 (`project.py:571-643`). An unedited model keeps its `succeeded` status and outputs (`project.py:205-207`), so `GET …/results` would serve v5's old results. A restore must write on top of the current version (`VersionId.LATEST`, `git_json_network_warehouse.py:875-880`) and clear results (`network.py:547-560`, or `document_without_results` :888-903).
- **Non-finite values** are the strings `"NaN"`, `"Infinity"` and `"-Infinity"` (`types.py:8`), so the comparison compares JSON values, never floats with `==`. Curves stay inline (`_series_codec.py:144-147`) and are compared as field values. Port-family members and generic components' extra keys are body keys, so the comparison takes the union of keys. Stored type casing varies (`network.py:1073-1075`), so types are folded.

## Decisions

### 1. Where it lives — **Decided**
**Decided:** a Versions page per network at `/projects/$p/networks/$n/versions`, linked from the network page's version text, showing the history as a tree. By @jdunkerley (2026-10-07).

### 2. What a comparison shows — **Decided**
**Decided:** components added, removed and changed per type with old → new field values; time-axis change; input series added, removed or changed by identity and length (not values). By @jdunkerley (2026-10-07).

### 3. Where a comparison is computed — **Decided**
**Decided:** server-side, `GET …/networks/{name}/versions:compare?from=&to=`. By @jdunkerley (2026-10-07).

### 4. What restoring means — **Decided**
**Decided:** a new version on top of the current one with the old version's content ("Restore v5: <title>"), `If-Match` guarded; the network becomes `not_run`; history is kept. By @jdunkerley (2026-10-07).

### 5. Base and process — **Decided**
**Decided:** a new epic with a decision log; stacked draft PRs on top of #632. By @jdunkerley (2026-10-07).

### 6. How the comparison is computed — **Decided**
- **Option A: from the two stored documents.** Read each with a record-level read, strip outputs (`document_without_results`), and diff:
  - `components` by (folded type, name), with field-level old → new over the union of body keys;
  - series entries by identity and length;
  - `timesteps` (count, first and last, and whether they differ);
  - `description`.

  No parquet is read.
- **Option B: load both models and extend `build_network_diff`.** Reads every number twice, so it is slow on a national model.

**Decided:** A, confirmed by @jdunkerley (2026-10-08). It lives in the composer (`Project.compare_versions`), using a new warehouse method that returns a version's stored document, or document-level pieces, without building a model. Renames show as removed + added; there is no rename detection.

### 7. The comparison's response shape — **Decided**

```json
{
  "from": NetworkVersion, "to": NetworkVersion,
  "timesteps": {"changed": bool, "from": {"count": n, "first": "…", "last": "…"}, "to": {…}},
  "description": {"changed": bool, "from": "…", "to": "…"},
  "components": {
    "<url_token>": {
      "added": [{"name", "body"}],
      "removed": [{"name", "body"}],
      "changed": [{"name", "fields": [{"field", "from", "to"}]}]
    }
  },
  "series": {
    "added": [SeriesKey + "length"],
    "removed": [...],
    "changed": [{SeriesKey, "from_length", "to_length"}]
  },
  "summary": {"added": n, "removed": n, "changed": n}
}
```

- A type with no differences is absent.
- A field absent on one side reads as `null` there, meaning the default applies.
- `from` and `to` take any two version ids of the network, ancestor or not. Comparing a version with itself gives an empty result.
- An unknown id is 404 `version-not-found`.
- On a file-backed warehouse only the current id resolves.

### 8. How restore writes — **Decided**
- **Option A, for this first cut:** load the old version's model, clear its results, and save it with the parent set to the current version (`VersionId.LATEST`) and `expected_version_id` taken from `If-Match`, through a new `Project.restore_version`. This is correct for every network, but it reads and rewrites every number, so it is slow on a national model.
- **Option B:** a warehouse "copy from version" write that reuses the old commit's document and parquet partitions without loading values. Fast, but it is new warehouse code in both adapters.

**Decided:** A now, confirmed by @jdunkerley (2026-10-08), with B recorded as a follow-up for large networks. Route: `POST …/networks/{name}/versions/{version_id}:restore`, with `If-Match` (412 when stale), and an optional body `{title?, description?}`. The default title is `Restore v<number>: <title>`, kept to a single line and to the batch title rules. It answers the new `NetworkVersion`. On a file-backed warehouse an older id is 404.

### 9. Marking the current version — **Decided**
The client compares each version's id with `Network.version_id`, as today. No `is_current` field.

### 10. The tree view — **Decided**
- The client builds the tree from `parent_version_id`, newest first, with a branch gutter. The current version is highlighted and tagged "current".
- A run's version shows "run <id> · from v<n>" and links to `/runs/<id>`. A run version off the current line is labelled "overtaken".
- Each row shows the status pill (reusing the network status), the time, and Compare with current / Restore… (not on the current version).
- Checkboxes pick any two versions for **Compare 2 selected**.
- On a file-backed warehouse (one version, no genealogy), the page shows the single version and says history isn't kept by this storage.

### 11. The compare view — **Decided**
- Route `/projects/$p/networks/$n/versions/compare?from=&to=`, using search params as #632's run page does.
- Header: From and To version cards, Swap, and Restore <from>… when `from` is not current.
- A summary chip row; then per-type sections (added shows the set fields; changed shows old → new per field, using the grid's value formatting for units); then the time axis and input series sections.
- Component names link to the type's grid at the current version.

### 12. Restore from the UI — **Decided**
- Restore… on a row or in the compare header opens a dialog: an editable title (the default as in Decision 8), an optional description, and a warning that results are cleared and an open draft will need re-applying. It offers "Compare with current first".
- On success: toast "Restored v5 as v11.", navigate to the network page, and invalidate the network, versions, components, series index, runs and results.

### 13. Where the link lives — **Decided**
The network page's `v<n> <title>` becomes a link to the Versions page, followed by "· <n> versions". No new section in the explorer tree.

### 14. What the first cut leaves settled — **Decided**
Decided by @jdunkerley (2026-10-08), from the questions the parts raised:
- **Results stop at a restore.** An unversioned results read (`Project.get_results(name)` or `has_results(name)` with neither `run_id` nor `parent_version_id`; `GET …/results` with no `version` or `run`) answers `NetworkNotSolvedError`, 409 `network-not-solved`, after a restore until a later solve succeeds, beside the rule that results stop at an axis change. A read narrowed by version or run is unchanged. A restore marks the version it writes with `VersionInfo.restored_from`, the id it restored, which the git warehouse keeps and the file-backed one does not.
- **Restoring the current version is a no-op.** It writes nothing and answers 200 with the current `NetworkVersion` and its ETag, whatever `If-Match` says, as a patch that changes nothing does.
- **The versions listing says whether the storage keeps history.** `NetworkVersionPage.keeps_history` is true on the git warehouse and false on the file-backed one; the Versions page reads it for the single-version note, rather than guessing from the shape of an id.
- **The Versions page labels a restored version** "restored from v<n>", the number of the listed version with that id, or a short id when it is not listed.
- **Removed components in the compare view are not linked,** since the current version does not hold them. Added and changed components stay linked.
- **`displayValue` lives in `frontend/src/features/components/grid/values.ts`,** beside the other value helpers, and the grid and the compare view import it from there.

Follow-ups filed: #654 (a fast copy-from-version restore, Decision 8 B), #655 (paging the versions list), #656 (search params kept as strings).

## Changes by package

- **`backend/libs/tz_ps_datawarehouse`:** a document-level read of a version that builds no model (git: `_read_document_at_commit`; JSON: the current document only).
- **`backend/src/tz_ps_composer`:**
  - `Project.compare_versions(name, from, to)`, using type folding through `ComponentTypeSpellings`;
  - `Project.restore_version(name, version_id, *, title, description, expected_version_id)`.
- **`backend/libs/tz_ps_http`:** the two routes and schemas.
- **Contract:** the compare and restore operations, their schemas, and the regenerated SDK.
- **`frontend/src/features/versions` (new):** the Versions page, the tree, the compare view and the restore dialog.
- **Routes:** `…/networks/$name/versions/index.tsx` and `…/versions/compare.tsx`.
- **`features/networks`:** the version-text link.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Compare: added, removed and changed components with field values; timesteps; description; series by identity and length; reads no parquet | HTTP BDD on the git warehouse (incl. a long parquet series and a curve); a composer test that fails if a model is built |
| Compare: non-finite values, port-family members, casing folded; any two ids, incl. branches; 404 for an unknown id | HTTP BDD |
| Restore: a new current version on top of current with the old content; status `not_run`; old results not served; 412 on a stale If-Match; the default title | HTTP BDD |
| The Versions page draws the tree with branches, current marked, and run links | Route test |
| The compare view renders the response and swaps | Route test |
| Restore from the UI posts with If-Match, toasts and navigates | Route test |

## Parts (stacked draft PRs; sub-issues only after `epic:approved`)

### Part 1. Compare two versions (backend)
On #632. Commits this design as the spec, with the mockups. The document-level warehouse read, `Project.compare_versions`, the compare route, the contract and the SDK.

### Part 2. Restore a version (backend)
`Project.restore_version`, the restore route, the contract and the SDK.

### Part 3. The Versions page (frontend)
The tree, the link from the network page, Compare with current / Compare 2 selected (navigating to the compare route), and the file-warehouse note.

### Part 4. The compare view and restore (frontend)
The compare route and view, the restore dialog from rows and from the compare header, and invalidation.

Follow-ups: a fast copy-from-version restore (Decision 8, B) for large networks, #654; paging the versions list, #655; search params kept as strings, #656.
