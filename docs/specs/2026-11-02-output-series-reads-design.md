# Read a solve's output series a page at a time, and write an output's CSV on the server

The design of epic #1383.

## Goal and scope

A solve's output series are read a page at a time from the server, as input series are, and an output's CSV is written by the server. Today every output view reads `GET …/results`, the whole network's results body as JSON: the series set view (board D), the series sheet, the version grid and the run page. On the set view that means reading every output of every type to show eight components of one attribute.

Measured on this machine with a synthetic solve, one fresh process for each read (`GET …/results`):

| Output values | Response | Server time | Server RSS peak |
| --- | --- | --- | --- |
| 2.2 M | 40 MB | 0.38 s | 560 MB |
| 8.8 M | 159 MB | 1.0 s | 1.26 GB |
| about 27 M (2019 zonal network, solved; extrapolated) | about 490 MB | about 3 s | about 3.6 GB |

That is about 18 bytes of JSON and 130 bytes of server memory for each value. #1302 measured 150 MB of JSON at 1.4 s and 308 MB of heap to parse in the browser, so the solved 2019 zonal network would take about 1 GB of heap. Its largest output, `generators/p`, is 23.2 M values, over the browser download's `DOWNLOAD_CAP` of 10 M (`frontend/src/features/series/wide-series-actions.tsx:25-30`).

This settles #1323's open item 6 ("An output's download stays in the browser") and reopens decision 8 of `docs/specs/2026-10-28-series-editing-redesign-design.md` ("outputs keep the whole-results page", `:70-72,333-344`).

**Left out:**
- `GET /runs/{id}/results` stays whole, since the run download relies on it (`frontend/src/features/runs/download-results.tsx:62`).
- A cache of extracted partitions on git (decision 10).
- Writing an output: the series writes still refuse outputs (`backend/libs/tz_ps_models/src/tz_ps_models/framework.py:452-462`).
- Spec 15e's meaning of "series exist" for an axis change stays inputs only (`docs/specs/2026-10-05-series-and-time-axis-api-design.md:340-346`).

## Why this is not trivial

- **The contract excludes outputs from every series read,** in four places:
  - `get_network_series`: "No series a solve wrote is included; those are read from `GET …/results`" (`contracts/openapi/core-api.yaml:3134-3137`).
  - `series:index`: "No series a solve wrote is listed" (`:3346-3349`).
  - `series:csv`: "Writes the input series" (`:3431`).
  - The item read: "One input series" (`:3513`).
  - The set read also promises that "a client can send a read straight back" to the `PATCH`, which refuses outputs.
- **Each warehouse excludes outputs by its own rule:**
  - git and JSON by the framework at read time (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/git_document_store/_input_series.py:66-90`, `tz_ps_models/network.py:1376-1382`).
  - PostgreSQL by an `is_output` column fixed at write time (`postgresql/_schema.py:205`, `postgresql/network_warehouse.py:200-201`).
  - On a framework the host does not register, git calls nothing an output and PostgreSQL disagrees.
- **Results and the series reads disagree:**
  - **On which version a read with no `version` means.** Results reads the newest `SUCCEEDED` version (`backend/src/tz_ps_composer/project.py:358-391`); the series reads read the current one.
  - **On problems.** Results answers 409 `network-not-solved` (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2084-2088`); the series reads answer empty.
  - **On non-finite values.** Results drops a whole series holding one (`backend/libs/tz_ps_http/src/tz_ps_http/results.py:98-100`); the series reads write `"NaN"` and `"Infinity"` (`backend/src/tz_ps_composer/series_read.py:21-28`).
- **Switching the set view alone saves nothing on the page before it.** The version grid, the version rail and the run page fetch the whole results body too, and share its cache (`frontend/src/features/components/component-version-grid.tsx:37-63`, `versions/version-type-rail.tsx:69-76`, `runs/run-constraints.tsx:9-13`). The results route loads the whole version to build its body (`routes.py:2080-2093`).
- **The item read's not-found check loads the whole network** (`project.py:677-690`). On a solved version that load carries every output: about 3.6 GB on the 2019 network.
- **Calliope outputs cannot be opened in the set view at all.**
  - Almost all of them are port-family members, `flow_out[carriers=…]` (`backend/libs/tz_ps_calliope/src/tz_ps_calliope/component_types.py:165-202`).
  - The set view finds an output only by its exact field name (`frontend/src/features/series/attribute-series-page.tsx:165-178`).
  - PyPSA's `p2` hits the same wall.
- **Today's output download asks for the wrong version.** It sends `version ?? indexVersion`, which on an edited network is a version with no results (`attribute-series-page.tsx:860-862`).
- **Tests pin outputs out:** `tests/features/series_reads.feature:129-138` and `series_index.feature:75`. The memory tests bound input reads only.

## Decisions

### 1. Route shape — **Decided**

- **Option A: an `output` flag on the four series reads.**
  - One implementation and one frontend reader.
  - Each route has two meanings, of the version with no `version` and of the problems, depending on the flag.
- **Option B: parallel routes under results:** `…/results/series`, `…/results/series:index`, `…/results/series:csv` and `…/results/series/{type}/{attribute}/{component}`.
  - Results' rules for the version and the 409 apply as they stand, and the series reads' contract stays true word for word.
  - It costs four new operation IDs. They share one `Project` read underneath, so they differ from A only at the HTTP edge.
- **Option C: include outputs by default.**
  - It breaks the "send a read straight back" promise.
  - It breaks every input caller of `series:index`: the type grid, the copy dialog, the save dialog and the sheet import (`component-type-grid-page.tsx:108,183`, `copy-series-dialog.tsx:189`, `save-dialog.tsx:195`).

**Recommendation:** B.

**Decided:** B, routes under results (`…/results/series`, `…/results/series:index`, `…/results/series:csv`, and the item read); the input series reads are unchanged, by @jdunkerley in chat (2026-11-02).

### 2. The version read with no `version` — **Decided**

- **Option A: the current version,** as the series reads do. After any edit, outputs read as empty.
- **Option B: the most recent solve,** as results does (`project.py:358-391`). The outputs may come from a version older than the inputs shown beside them, which is what the set view does today (`attribute-series-page.tsx:225-231`).
- **Option C: `version` is required** for an output read, and leaving it out answers 422.

**Recommendation:** B under 1-B, C under 1-A. The UI always passes a version (decision 11).

**Decided:** A, the current version, as the series reads do. With decision 11, the UI always names a version, so this governs only a client that leaves it out, by @jdunkerley in chat (2026-11-02).

### 3. An output read of a version with no results — **Decided**

- **Option A: 409 `network-not-solved`,** as results answers. A page can tell "not solved" from "no component holds it".
- **Option B: empty,** or 404 `series-not-found` for the item read, as the series reads answer for an input no component holds.

**Recommendation:** A. Whichever is chosen, the item read's not-found check answers from the document or the index, never from a load of the whole network.

**Decided:** A, 409 `network-not-solved`; the item read's not-found check answers without loading the whole network, by @jdunkerley in chat (2026-11-02).

### 4. How the set view learns which components hold an output — **Decided**

Not every component holds every output:
- Calliope drops an all-NaN column (`backend/libs/tz_ps_solver_calliope/src/tz_ps_solver_calliope/placement.py:176-179`).
- PyPSA skips an empty frame (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:150-160`).

Today the set view counts holders from the whole results body (`attribute-series-page.tsx:232-251`).

- **Option A: an output index,** with each output's length, read off the document at no cost per value.
- **Option B: every component of the type is a holder,** and pages are read blind.
- **Option C: the holders come from slim results** (decision 5).

**Recommendation:** A.

**Decided:** A, an output index (`…/results/series:index`) with each output's length, by @jdunkerley in chat (2026-11-02).

### 5. What becomes of `GET …/results` — **Decided**

- **Option A: unchanged.** The version and run pages keep the whole-body cost, which they pay before the set view opens.
- **Option B: an additive flag that leaves the series out** (for example `?series=false`).
  - It answers the objective, the constraints and the output constants, built from a read with no series (`Project.get_network_no_series`, as `list_components` uses at `routes.py:2013`).
  - The version grid, the rail and the run page switch to it.
  - An output series of one value is answered as a constant, so a single-snapshot network's grid still shows each value in its cell.
  - The slim form takes a memory bound. `backend/CLAUDE.md`'s "Add no memory bound for the results response" then covers only the whole form.
- **Option C: network results stop carrying series** (a breaking change). `GET /runs/{id}/results` stays whole.

**Recommendation:** B now, and C once nothing reads series from it.

**Decided:** B, an additive flag that leaves the series out of `GET …/results`; C may follow once nothing reads series from it, by @jdunkerley in chat (2026-11-02).

### 6. Non-finite output values — **Decided**

- **Option A: the series reads' meaning.** `"NaN"`, `"Infinity"` and `"-Infinity"` are kept as `ExtendedFloat`, so a partly-NaN Calliope output that results drops today becomes readable.
- **Option B: results' meaning.** A series holding one is dropped.

**Recommendation:** A, stated in the contract.

**Decided:** A, kept as `ExtendedFloat`, stated in the contract, by @jdunkerley in chat (2026-11-02).

### 7. Port-family outputs: PyPSA `p2` and every Calliope `flow_out[carriers=…]` — **Decided**

The backend already serves a family member under its full name (`core-api.yaml:3496-3503`, `component.py:960-978`).

- **Option A: out of scope.** No Calliope output series opens in the set view.
- **Option B: the set view resolves a member through `familyMember`** (`frontend/src/features/components/grid/grid-fields.ts:68-86`), as its own rung.

**Recommendation:** B.

**Decided:** B, as its own rung (sub-issue 5), by @jdunkerley in chat (2026-11-02).

### 8. Downloading an output — **Decided**

- **Option A: the server writes it,** through the output CSV route. There's no `DOWNLOAD_CAP` for outputs, and it's staged like an input (`backend/src/tz_ps_composer/series_csv.py:103-137`).
  - The contract's "reads back through the series import as all unchanged" (`core-api.yaml:3448-3449`) is reworded for an output, because the import ignores outputs (`frontend/src/features/components/import/map-columns.ts:53`).
- **Option B: built in the browser,** read page by page.

**Recommendation:** A.

**Decided:** A, the server writes it through `…/results/series:csv`, with no `DOWNLOAD_CAP` for outputs, by @jdunkerley in chat (2026-11-02).

### 9. How the warehouse port exposes outputs — **Decided**

- **Option A: new methods, `write_output_series` and `get_output_series_index`.**
  - The names stay true.
  - It roughly doubles the plumbing across the sync form, the async form (`warehouse.py:884`), both wrappers and three adapters, which `test_async_forms.py` holds equal.
- **Option B: a `kind` parameter on the existing methods,** renamed to drop "input". A port method is renamed.
- **Option C: a field on `SeriesSelection`.** It's the smallest diff, but `write_input_series` would then write outputs.

**Recommendation:** A. Whichever is chosen, the helper for "a document holding only results" sits beside `document_without_results` and `clear_results` (`tz_ps_models/network.py:1156-1171,1376-1382`), as `backend/CLAUDE.md` requires.

**Decided:** A, new methods `write_output_series` and `get_output_series_index`, by @jdunkerley in chat (2026-11-02).

### 10. A read's cost on git — **Decided**

A page of 8 generators' `p` extracts every generator's `p` partition (`_git.py:870-892`), so the disk I/O for each page grows with the partition, not the page.

- **Option A: accept it, and measure on the 2019 network.**
- **Option B: a bounded cache on disk of extracted partitions,** by commit and pair. It brings eviction, Windows file-removal and lock rules. This is #1344's deferred option C.
- **Option C: a read that names a version is immutable** (`Cache-Control`), so the browser and React Query absorb repeats.

**Recommendation:** A and C. B only if the measurement demands it.

**Decided:** A and C: measure a page read on the solved 2019 network in sub-issue 2, and mark a read that names a version immutable. B (the partition cache) only if the measurement demands it, by @jdunkerley in chat (2026-11-02).

### 11. The UI's version and query keys — **Decided**

Output queries are keyed under the results key today (`frontend/src/features/series/series-read.ts:76-84,279-283`).

- **Option A: the UI always names a version** for an output read, so each key is immutable and nothing needs invalidating after a run.
- **Option B: reads with no version too,** which a run's success must invalidate beside the results keys.

**Recommendation:** A.

**Decided:** A, the UI always names the version it reads outputs at, by @jdunkerley in chat (2026-11-02).

## Changes by package

- **`tz_ps_models`:** the results-only document helper, beside `document_without_results`.
- **`tz_ps_datawarehouse`:** the output read and index on the port, the async form, both wrappers and the git, JSON and PostgreSQL adapters; the contract suite.
- **`tz_ps_composer`:** `project.py` (the output reads, and a not-found check without a full load), `series_read.py` and `series_csv.py`.
- **`tz_ps_http` and `contracts/openapi/core-api.yaml`:** the routes of decision 1; slim results (decision 5).
- **Frontend:**
  - `features/series/`: `series-read.ts`, `attribute-series-page.tsx`, `wide-series-actions.tsx`, `series-sheet.tsx`.
  - `features/components/component-version-grid.tsx`, `features/versions/version-type-rail.tsx` and `features/runs/run-constraints.tsx`.
  - The regenerated SDK, and the `frontend/CLAUDE.md` shared-pieces rows.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| An output read and an output index of a solved version hold exactly its output series; an input read still holds none; a version with no results answers none | Warehouse contract suite, on git, JSON and PostgreSQL, plain and through both wrappers |
| A page of outputs extracts only the partitions it names on git | `test_git_warehouse_handover.py`, which deletes the partitions a read must not touch, as #1344's tests do |
| Paged output reads of a solved network give the values results gives (with decision 6's non-finite values); the version and problems follow decisions 2 and 3 | BDD scenarios at the HTTP routes, versioned and unversioned, with a `@calliope` scenario |
| The output read and the output CSV hold no Python object for each value | Output cases in `tests/contract/test_series_read_memory.py` and `test_series_csv_memory.py` |
| The item read's not-found check does not load the network | A test that refuses `get_network` on that path |
| Opening an output in the set view or the sheet makes no `…/results` request; holder counts match the index; the download names its version and is the server's file | Frontend `renderWithRouter` tests with MSW |
| The version grid and the run page fetch no output series, with their constants unchanged | Frontend tests, and a memory bound on slim results |
| PyPSA Link `p2` and Calliope `flow_out[carriers=power]` open and page in the set view | Frontend tests |
