# Network file import design

## Goal and scope

**Goal.** A modeller loads a PyPSA network from a NetCDF (`.nc`) file in the app. It lands
as version 1 of a new network, and the network page shows what was imported.

- **The New network dialog becomes two-way.** It offers "New empty model" beside
  "Load a model", as the mockups and
  `docs/specs/2026-09-26-frontend-project-management-design.md:35` describe.
- **It is built for local and Docker-hosted Composer first,** at the owner's direction of
  2026-10-08: `make dev`, and the image built from the `Dockerfile` with `deploy/`.

**Out of scope.**

- **The cloud-hosted path, filed as #692.** That is a signed-URL upload for Cloud Run's
  32 MiB body limit, and bucket staging. #152's upload decisions (signed URLs, the client
  confirming the upload, one ticket per file) belong there. The import already runs as a
  durable job here (decision 6), so the cloud only needs to swap the transport and the
  staging, not the read, the save or the summary.
- **Formats other than PyPSA NetCDF.**
- **Multi-file models**, for example OSeMOSYS.

## Why this is not trivial

Evidence is from research on `main` at f7046bbf.

- **Saving is slow, not reading.**
  - **Reading is fast.** `Network.load_network_file` reads `backend/tests/fixtures/example_3.nc`
    (135 KB) in 0.04 s warm and 0.74 s cold. A generated 13.2 MB file with 200 generators
    and 20 loads over an hourly year reads in 1.8 s.
  - **Saving to the git warehouse is slow.** 40 generators × 8760 took **101 s**, and the
    200-generator file **307 s**. 98 s of the 101 is `_duckdb.executemany` in
    `_series_codec._create_rows_table`
    (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_codec.py:321-326`).
  - **It runs twice,** once for the git tree and once for the JSON mirror
    (`_json_mirror.py:69` → `json_network_warehouse.py:228`).
  - **So today an import of any real size blocks the request for minutes.**
- **No upload exists in the contract.** It has no `multipart`, no `octet-stream` and no
  `format: binary`; the only "uploaded" wording is `invalid-uploaded-series`
  (`contracts/openapi/core-api.yaml:218`).
  - **There is a precedent for a raw body:** `update_network_series` streams one
    (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:585-609`, `:748-762`, described
    by hand in `openapi_extra` at `:576-582`). The rule is written down at
    `backend/CLAUDE.md:629-633` and `:1572-1577`.
- **Multipart would add a dependency.** FastAPI's `UploadFile` needs `python-multipart`,
  which is not in `backend/uv.lock`. `tz_ps_http` depends only on fastapi and uvicorn
  (`backend/libs/tz_ps_http/pyproject.toml:6-13`).
- **The reader needs a real file path.** It opens the file with `xr.open_dataset(path)`
  (`backend/libs/tz_ps_reader_pypsa/src/tz_ps_reader_pypsa/_opening.py:23-24`), and
  `netcdf4` is the only engine installed (`uv.lock:1613`).
  - The `ObjectStore` port hands out streams, never a path
    (`tz_ps_ports/object_store.py:13-47`).
  - In the image, `/data` is the writable volume (`Dockerfile:44-48`, `:55`,
    `deploy/config.json:2`).
- **Nothing limits request size today.** Uvicorn starts with only the app, host and port
  (`tz_ps_app/__main__.py:103-108`), and `HttpServerConfig` holds host, port and origins
  (`tz_ps_http/config.py:12-17`).
- **The reader's warnings are only logged.** For example `tz_ps_pypsa/statics.py:99,138,164-176,315`
  and `piecewise.py:50,91`. #145 asks for them "in the import summary once #325 has one".
- **An unreadable file has no HTTP mapping.**
  - `NetworkLoadError` carries a `LoadFailureReason` (`tz_ps_ports/errors.py:26-33`) and
    is unmapped.
  - A missing reader is a bare `ImportError` (`backend/src/tz_ps_composer/dependencies.py:94-97`), which
    would surface as a 500.
- **The response already holds most of the summary.** Create already answers
  `schemas.Network`, with `timesteps` and `component_counts` (`schemas.py:199-209`,
  `routes.py:866-878`). The app shows both (`network-time-axis.tsx`, the explorer's
  counts).

## Decisions

The owner asked for initial decisions to be taken while away (2026-10-09). Each is marked
**Decided**, gives the alternatives, and stays open to change
until the owner confirms it and adds `epic:approved`.

### 1. Make the series save fast before the import — **Decided**

- **Option A: rung 0 replaces `executemany` with a bulk insert,** for example DuckDB's
  `register` of an Arrow or pandas frame, or `INSERT … SELECT FROM` a relation, in
  `_series_codec._create_rows_table`.
  - Every series write gets faster, not only imports.
  - The warehouse contract tests pin that the stored bytes do not change.
- **Option B: build the import on today's save.** A real import then holds the dialog
  for minutes.
- **Option C: make the import a durable job.** See decision 6.

**Recommendation:** A. It fixes the cause, it helps every series write, and it keeps the
import job quick.

**Decided:** A, rung 0 replaces `executemany` with a bulk insert, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 2. How the file reaches the API — **Decided**

- **Option A: a raw request body,** with `Content-Type: application/x-netcdf` (or
  `application/octet-stream`), streamed to disk. This is #290's pattern.
  - It adds no dependency.
  - Orval types the body as a `Blob`, and `customFetch` passes it through
    (`frontend/src/sdk/client.ts:22-29`).
- **Option B: `multipart/form-data`,** with a file part and form fields.
  - It is one ordinary form, and Starlette spools the file to disk itself.
  - It needs `python-multipart`, a new dependency.
- **Option C: a path on the server's disk.** It is useless from a browser, and reading
  arbitrary server paths is a security hole.

**Recommendation:** A. It reuses #290's streaming, adds no dependency, and #692 can later
swap the transport for signed URLs.

**Decided:** **B, `multipart/form-data`**. This brings in `python-multipart` (FastAPI's `UploadFile` needs it), and the owner's choice approves that new dependency. #692 can still swap in signed URLs for the cloud, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 3. The route — **Decided**

- **Option A: `POST /projects/{project}/networks:import`.** A colon verb, as in
  `…/{name}:copy` (#688) and `…/components:batch`. It answers 201 with `Location` and
  `ETag`, as create does.
- **Option B: a second media type on `POST /projects/{project}/networks`.** One route
  would then serve JSON (create empty) and NetCDF (import). That is harder to describe in
  the contract and to type in Orval.

**Recommendation:** A. It follows the existing verbs, and each route has one body type.

**Decided:** A, `POST /projects/{project}/networks:import`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 4. Where the name and framework travel — **Decided**

The body is the file, so the other inputs go elsewhere.

- **Option A: query parameters,** `?name=&framework=&title=&description=`. They are
  validated as `NetworkCreate`'s fields are, with `name` as an `AddressableName`.
- **Option B: request headers.** They are less visible, and awkward in the contract and
  in Orval.

**Recommendation:** A.

**Decided:** A, query parameters, kept with multipart: the file is the only form part, and `name`, `framework`, `title` and `description` stay in the query, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 5. A size limit — **Decided**

- **Option A: a new config key, `http_server.max_import_bytes`,** with a generous default
  of 1 GiB.
  - The route counts bytes while it streams and refuses with 413 `file-too-large` before
    it reads the file.
  - Config is read through `get_config` in the composition root (`backend/CLAUDE.md:325-358`).
- **Option B: no limit.** Local disk is the only bound.
- **Option C: a limit in `StorageConfig`** (`tz_ps_datawarehouse/config.py:35-50`). That
  mixes transport with storage.

**Recommendation:** A. It costs little, it protects a Docker volume from a runaway upload,
and it gives #692 a place to tighten the limit.

**Decided:** A, `http_server.max_import_bytes`, default 1 GiB, 413 `file-too-large`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 6. Synchronous, or a job — **Decided**

- **Option A: synchronous.** Read and save in `asyncio.to_thread`, as the series upload
  does, so the server keeps answering other requests.
  - Locally and in Docker, nothing times out: neither uvicorn nor the Vite proxy sets a
    request timeout (`frontend/vite.config.ts:27`).
  - A tab closed mid-import loses nothing, because the save is one warehouse write.
- **Option B: a durable job.** That needs a run kind for imports (a schema migration), a
  new workflow and a DBOS version bump (`tz_ps_durable_runner/runtime.py:40`), plus
  polling.
- **Option C: synchronous now, with a 202-and-poll shape reserved.**

**Recommendation:** A, once rung 0 makes the save fast. A durable job belongs to #692.

**Decided:** **B, a durable job**. The route answers 202 with the import's id, the import runs as a DBOS workflow, and the app polls it. Where the job lives is decision 12, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 7. Where the uploaded file waits — **Decided**

- **Option A: a temp file under the storage root** (for example `<root>/tmp`), made with
  `tempfile` in the composition root and deleted in a `finally`.
  - This follows the `upload/<staging_id>/…` precedent (`backend/CLAUDE.md:1578-1586`,
    `series_patch.py:38`, `:85-99`).
  - It lands on `/data` in Docker, not in the container layer.
- **Option B: the object store, then copied to a temp file** because the reader needs a
  path. That writes the file twice.
- **Option C: the system `/tmp`.** It may be small, or the container layer, in Docker.

**Recommendation:** A. The `.nc` stays at the edge, as `backend/CLAUDE.md:1515` requires.

**Decided:** A, a temp file under the storage root. Because the import is a job, the file lasts until the job ends, surviving a restart, and is deleted when the import succeeds or fails, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 8. Refusals and their problem slugs — **Decided**

- **Reused, unchanged:**
  - 404 `project-not-found`
  - 409 `network-exists`
  - 422 `unknown-framework`, which also covers a reader that is not installed: map that
    `ImportError` instead of letting it 500
  - 422 `invalid-network-values`
- **New:**
  - **422 `network-file-unreadable`,** for `NetworkLoadError`, with its
    `LoadFailureReason` as the extension member `reason`. It also covers a file that reads
    but cannot be modelled, for example MultiIndex snapshots
    (`backend/tests/features/netcdf_file_import.feature:40-46`), through a typed error.
  - **413 `file-too-large`.**
- **Alternative:** a separate slug for "read but unsupported". That is finer, but the app
  shows both the same way.

**Recommendation:** as above. Register only the specific error types
(`backend/CLAUDE.md:407-409`).

**Decided:** as proposed. At submit: 404 `project-not-found`, 409 `network-exists`, 422 `unknown-framework` (including a reader that is not installed) and 413 `file-too-large`. In the job: an unreadable or unsupported file fails the import with reason `network-file-unreadable`, plus its `LoadFailureReason`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 9. What the summary reports — **Decided**

- **Option A: answer `NetworkImport { network: Network, warnings: [WriteWarning] }`.**
  - `WriteWarning {type, location, message}` already exists (`schemas.py:359-362`).
  - The counts and time axis come from `network`.
  - For a first cut, the reader's warnings are captured from its log records during the
    import, so no port changes. A structured warning channel from the reader is a
    follow-up.
- **Option B: answer `Network` alone, and add warnings later.**
- **Option C: change the `Framework.import_network` contract now** to return warnings.

**Recommendation:** A, with log capture first. It closes #145's reporting criterion
without a port change.

**Decided:** A, the finished import carries the new network and its `WriteWarning`s, with the reader's warnings captured from its log records for now, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 10. The version's title, and the default name — **Decided**

- **Version title:** `Import <filename>`. `title` and `description` can be overridden by
  query, and the description falls back to the request note, as create does.
- **Name:**
  - The API requires `name`.
  - In the app, the name field suggests the file's stem, for example `iberia_2035` from
    `iberia_2035.nc`, through `nextNewName` when that is taken.
  - The network name inside the file (`example_3.nc` holds `seville`) is not used: a stem
    is what the person chose to upload.
- **Alternative:** suggest the name inside the file. It is often empty or generic.

**Recommendation:** as above.

**Decided:** as proposed: the version title is `Import <filename>`; the app suggests the file's stem, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

### 11. How the app presents it — **Decided**

- **Option A: one dialog with a choice.** The New network dialog gets a segmented choice:
  "New empty model" or "Load a model".
  - **Load** replaces the time-axis fields with a `.nc` file input, and keeps name and
    framework.
  - **The button reads "Importing…"** while the import runs, with a spinner: plain
    `fetch` reports no upload progress. The dialog follows the form-dialog rules and stays
    open.
  - **On success the network page opens** with a one-off "Imported" summary. It shows the
    counts by type, the time axis and the warnings, and is passed in router state rather
    than stored.
- **Option B: a separate Import page.**

**Recommendation:** A. It matches the design spec's "two-way page", and the form-dialog
rules already cover a long submit. A mockup is added to the spec in rung 3.

**Decided:** A, the dialog, then polling: "Load a model" uploads, the dialog shows "Importing…" and polls the import, then opens the network page with an "Imported" summary. The import carries on if the dialog is closed, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084051382).

**Mockup.** The dialog in each state, and the landing:

```text
 New network                                   [x]     New network                                   [x]
 An empty network in Sandbox on a modelling           A network in Sandbox read from a model file,
 framework. Components go in afterwards.              which becomes its first version.
 [ New empty model |  Load a model  ]                 [ New empty model |  Load a model  ]
 Name       [ New network 1          ]                Name        [ example_3              ]
 Framework  [ PyPSA                v ]                Framework   [ PyPSA                v ]
 Time axis                                            Model file  [ Choose file  example_3.nc ]
 First timestep [ 2026-01-01 00:00   ]                            A NetCDF (.nc) file of up to 1 GiB.
 Count [ None ]   Frequency [ Hourly v]
                     [ Cancel ] [ Create network ]                       [ Cancel ] [ Import model ]

 While it runs                                        When it fails
 Importing example_3.nc. The import carries on        +- Could not import example_3.nc ------------+
 if you close this dialog.                            | The file is not a network PyPSA can read.  |
     [ Continue in background ] [ (o) Importing… ]    | Could not read example_3.nc: NetCDF: ...   |
                                                      +--------------------------------------------+
                                                                          [ Cancel ] [ Import model ]

 The network page, on landing
 example_3                                       [ Run ] [...]
 +- (v) Imported example_3.nc ------------------------ [ Dismiss ] -+
 | Bus 3   Generator 4   Load 2                                    |
 | 3 timesteps, 2015-01-01T00:00 to 2015-01-01T02:00               |
 | 1 warning                                                       |
 |  * Carrier: A row with no name was skipped.                     |
 +-----------------------------------------------------------------+
 Components ...
```

- **Closing the dialog while it runs leaves the import running.** The upload itself holds
  the dialog open, as every form dialog does; once the API has accepted the file, the
  footer offers "Continue in background", and the end is announced by a toast:
  "Imported example_3." with an Open action that lands on the summary, or "Could not
  import example_3.nc." with the reason.
- **A name another write took while the import waited** goes back on the name field,
  with the next free name filled in.

### 12. Where an import job lives — **Decided**

The import is now a durable job (decision 6), but it is not a solve. Runs are "solves of a network
version": `RunStore.submit` refuses a run that names no version, and the `Executor` port has only
`submit_solve`.

- **Option A: a separate import record.** An `imports` table in `jobs.sqlite` and an `ImportStore`
  port, a `submit_import` on the executor, an import DBOS workflow, and `GET /imports/{id}`
  answering `{status, network?, warnings, failure?}`.
  - Runs stay solves, so the per-network run list does not change.
  - It is a second store and a second workflow.
- **Option B: a `kind` on runs and jobs.** Imports use the run tables, statuses and polling
  (`GET /runs/{id}`).
  - Less new code.
  - But every run listing, the latest-run pill and the run page must skip imports, and a run with
    no network version breaks `RunStore.submit`'s rule.

**Recommendation:** A. An import is not a solve, and it is cleaner to keep the run model unchanged.
It shares the job database and the DBOS runtime: its own queue, or the same `tz-ps-solve` queue with
its own workflow.

**Decided:** A, a separate import record, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/325#issuecomment-6084113735).

**Migration numbering:** #718 (epic #717, the solver log) takes migration **0005**, so the import's
table takes the next free number when it is built.

## Changes by package

- **Dependencies:** `python-multipart` is added to `tz_ps_http` (decision 2, approved).
- **`tz_ps_datawarehouse`:** a bulk series insert in `_series_codec` (rung 0).
- **`tz_ps_composer`:** `Project.import_network(name, path, *, framework, title, description)`. It
  loads the file, sets the name, saves version 1, and returns the version with any captured
  warnings.
- **Ports, store and runner (decision 12):**
  - an import record and its store, with a migration numbered after #718's 0005;
  - `submit_import` on the executor;
  - an import DBOS workflow (bumping `APPLICATION_VERSION`), which runs `import_network` and then
    deletes the staged file;
  - recovery re-runs it from the staged file.
- **`tz_ps_http`:**
  - `POST /projects/{project}/networks:import` (multipart, with the file as the only part, and
    `name`, `framework`, `title` and `description` in the query).
  - It counts bytes up to `http_server.max_import_bytes`, copies the upload into a temp file under
    the storage root, checks what can be checked at submit (project, name free, framework known),
    and answers **202** with the import's id and a `Location`.
  - `GET /imports/{id}`.
  - Problem mappings: 413 `file-too-large`; 422 `unknown-framework` for a reader that is not
    installed; `network-file-unreadable` as an import's failure reason.
- **Contract and SDK:** both operations, with their multipart body, the import schema and every
  status, both ways. Then `pnpm generate-api`, which gives a `FormData` body.
- **Frontend:**
  - the two-way New network dialog;
  - the upload mutation, then polling `GET /imports/{id}` until it ends;
  - landing on the network with an "Imported" summary.
- **Docs:**
  - the README's Docker section: the temp directory under `/data`, the size key, and that imports
    run as jobs;
  - `backend/CLAUDE.md`'s HTTP resources, config and runner entries;
  - `frontend/CLAUDE.md`'s Forms note on file inputs.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A 40-generator hourly year saves in seconds, and the stored bytes are unchanged | Warehouse contract suites unchanged, plus a timing guard (rung 0) |
| An upload is accepted as a job: 202, `Location`, and the staged file present | Gherkin: a multipart upload of `example_3.nc` → 202 |
| The import lands as version 1, and the staged file is removed | Gherkin with a threaded executor: poll `GET /imports/{id}` → `succeeded` with the network; the network reads back with counts and time axis; no staged file is left |
| Submit-time refusals | Gherkin outline: name taken 409; unknown framework 422; over the limit 413 (and nothing staged) |
| An unreadable file fails the import, not the request | Gherkin: garbage bytes → 202, then `failed` with `network-file-unreadable` and a `reason`; the staged file is removed |
| A restart mid-import resumes from the staged file | Durable-runner test, as the solve recovery tests do |
| The import reports the reader's warnings | Gherkin: a file with an unnamed row → a warning located at its type |
| The app uploads, shows "Importing…", polls, and lands with the summary | Frontend `renderWithRouter` with MSW and fake timers: success, each refusal, a failed import |

## Sub-issues

1. #725 Bulk-insert series in the git warehouse's save
2. #726 Accept a NetCDF upload as an import job, and commit the spec
3. #727 Run the import as a durable job
4. #728 Report what the import did
5. #729 Load a model from the New network dialog
6. #730 Document importing locally and in Docker

## As built

### Decided during the build

The stack was built unattended. These conventions were taken on the owner's behalf, and
the owner confirmed decisions 13 to 22 on 10 Oct 2026:

13. **The route parses the form itself (#726),** through python-multipart's
    `MultipartParser` in `tz_ps_http.multipart`, not FastAPI's `UploadFile`. Starlette
    spools the whole file to the system temp directory before the route runs, which would
    defeat decisions 5 and 7. The body is declared by hand in `openapi_extra`.
14. **`ImportStore` is a storage contract in `tz_ps_datawarehouse`, beside `RunStore`, and
    `NetworkImports` in `tz_ps_composer` puts the project, the store, the staging space
    and the executor together (#726),** not methods on `Project` or `ProjectFactory`.
15. **`http_server.max_import_bytes` is read per request by the FastAPI dependency
    `read_max_import_bytes` (#726),** not passed into `build_app` as `allowed_origins` is.
16. **`ImportExecutor.submit_import` is a port of its own beside `Executor` (#727),** so a
    solve-only executor carries no import method. The composition root wires two
    executors.
17. **`NetworkImports` is the `ImportSteps` the workflow calls (#727),** as
    `LocalSolveWorker` is the `SolveSteps`. The composition root imports it inside
    `_build_import_steps()`, because `project.py` imports `dependencies.py`.
18. **`DurableRuntime.imports` is optional (#727).** An import recovered into a runtime
    without it raises `ImportStepsNotBoundError`.
19. **A reader reports a warning by logging it with
    `extra=NetworkFileWarning.build_log_extra(...)` (#728).** A record without the extra is
    not reported. Not taken: every WARNING on the thread, or a warning channel on the
    `FileLoader` port.
20. **`add_log_handler` lives in `logging_config` (#728),** and attaches to the root and to
    each package logger `configure_logging` stopped propagating.
21. **Four of #729's choices are written into `frontend/CLAUDE.md` as conventions (#730):**
    a long job is polled by a plain loop over the generated call, not `useQuery`; an import
    that ends after its dialog closed is announced by a toast; a one-off landing summary
    travels in router state (`HistoryState.imported`); `src/test/setup.ts` swaps jsdom's
    `FormData` for Node's.
22. **The import id is carried as genealogy, like `copied_from` (#741):**
    `NetworkWarehouse.add(..., authoring_import_id=)`, read back as
    `VersionInfo.authoring_import_id`. A replayed save that meets `network-exists`
    succeeds when the network's first version carries its own import's id.

Taken on the owner's behalf while building the owner's 10 Oct decision below, and waiting
for the owner's confirmation:

23. **The claim moves with `ImportStore.record_redispatch(import_id, held_by,
    workflow_id)` (#740),** one guarded update that answers `DUPLICATE` unless `held_by`
    holds the claim and the import has no outcome, so the claim stays the guard against a
    second workflow. Not taken: clearing the claim and calling `record_dispatch` again,
    which leaves a window where nothing holds it.

### Where the build differs from the plan above

- **Rung 0 has no timing guard.** A wall-clock bound in CI is flaky; #732 records the
  timings instead (40 × 8760 from 53.8 s to about 3 s; the 200-generator file from 332 s
  to 13.3 s). `_create_wanted_table` and `_create_kept_timesteps_table` still use
  `executemany`.
- **The upload answers 202 `NetworkImport` with `Location: /api/imports/{id}`,** not 201
  with an `ETag` as decision 3 first said, because the import is a job (decision 6).
- **The `file` part must carry a `filename`, and other parts are skipped.** The body is read
  up to the file part's headers before the project, the name and the framework are
  checked, so a form with no `file` part is 422 even when the name is taken.
- **The limit counts the file's bytes as they stream, with no `Content-Length` check,** so
  a browser sees the 413 only after it has sent the limit's worth. The app therefore
  refuses a file over 1 GiB before it sends it (`MAX_IMPORT_BYTES`), which also caps the
  app at 1 GiB when a deployment raises the server's limit.
- **The staged file is `<root>/imports/<uuid>.nc`** (`ImportStagingSpace`), not a
  `tempfile` under `<root>/tmp` deleted in a `finally`: it must outlive the request. The
  workflow's last step records the outcome and then deletes it. Nothing sweeps a file left
  by a kill between staging and recording.
- **`unknown-framework` at submit also covers a framework with no file reader.** In the
  job, `ImportFailureReason` is `network-file-unreadable`, `network-exists`,
  `project-not-found`, `invalid-network-values`, `dispatch-error` or `unknown`, spelt as
  problem slugs. A `LoadFailureReason` travels as the import's `load_failure_reason`, not
  as a problem's `reason` member. A file that reads but cannot be modelled is a leftover
  `ValueError` or `TypeError`, not a new typed error, so a reader bug raising either reads
  as an unreadable file. `error` is the reader's own text with the staged path replaced by
  the file's name; the app shows its own words above it (`importFailureWords`).
- **Warnings are captured in `NetworkImports.import_staged_file`, around
  `Project.import_network`,** which returns a `VersionInfo` and no warnings. Only WARNING
  and above on the importing thread are captured, so an empty unnamed row (INFO) is not
  reported. A failed import keeps the warnings logged before it failed. Each is a
  `WriteWarning` of type `network-file-warning` at `Type.name.attribute`, with the
  framework's type name. #145's reporting criterion is met for whatever a reader logs;
  #145 stays open.
- **Imports run on their own queue, `tz-ps-import`,** at the solve queue's
  `worker_concurrency`. `APPLICATION_VERSION` went to 7 for the workflow and to 8 for
  `ImportOutcome.warnings`. The record's migrations are 0006, 0007 and 0008.
- **Start-up submits again an import a stop left with no workflow (#741).**
  `submit_stranded_imports` runs after `mark_stranded_jobs_failed` and takes every import
  with no outcome whose workflow DBOS does not know. A claimed one is submitted under its
  claimed workflow id, so DBOS starts it once; an unclaimed one goes through
  `DbosImportExecutor.submit_import`.
- **A replayed save answers the network it saved (#741).** The import id is genealogy on
  the network's first version, `VersionInfo.authoring_import_id` (git: an
  `Authoring-Import` trailer). A kill between the warehouse write and the step's
  checkpoint replays into `NetworkAlreadyExistsError`, which `_save_network` answers with
  that version when the id is this import's. The JSON warehouse keeps the id until the network's
  next write, so a replay before then finds the saved network; after a later write it still
  fails `network-exists`.
- **An import a later version bump strands is run again at start-up (#740),** as the
  owner chose on 10 Oct, with no second upload. DBOS will not recover a workflow another
  application version wrote, so `submit_stranded_imports` also takes an import with no
  outcome whose workflow is live (enqueued, pending or delayed) but fails the predicate
  `mark_stranded_jobs_failed` uses. It moves the claim to a new workflow id
  (decision 23), cancels the old workflow, and enqueues `import_durably` under the new
  id. It claims before it cancels, because a cancelled workflow is not live and no sweep
  would take it. A save that landed before the bump is answered by its
  `authoring_import_id` in the git warehouse; the JSON warehouse answers it the same way until
  the network's next write. Solves are unchanged: the job sweep fails them.
- **`GET /imports/{id}` answers the network at the recorded version under the requested
  name,** so `network` is `null` once the network is renamed or deleted. There is no
  listing of imports.
- **The app:** the upload holds the dialog, and only the poll (every 2 s) continues once
  the footer's "Continue in background" closes it. A name another write took while the
  import waited goes back on the name field with the next free name filled in.
  `mapProblem` strips `query.` as well as `body.`. The summary sorts the counts by type
  name.
