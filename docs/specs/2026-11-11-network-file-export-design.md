# Export a whole network to one file

The design of epic #1659.

The original request (finding #38 of the [PyPSA walkthroughs](https://github.com/transition-zero/tz-ps-composer/wiki/Walkthroughs), also hit in Quickstart 3, step 12):

> Export the whole network (a version) to one .nc file. Don't make any other exports to
> other file formats possible. We do not want csv or xlsx.

## Goal and scope

**Goal.** A user exports one version of a network to one NetCDF (`.nc`) file, from the
network's `...` menu. The file is the file that the network's framework writes for itself:

- a PyPSA network becomes a file that `pypsa.Network("file.nc")` opens;
- a Calliope network becomes a file that `calliope.model.read_netcdf("file.nc")` opens.

A package advertises each file format that it can read or write, by the classes that it
implements. The server finds the packages that are installed, and the frontend shows only
the formats that the server advertises. A new format therefore needs no change to the
service or to the frontend.

**In scope:**

- One file package for each framework. It holds the classes that read and write that
  framework's files.
- Export for PyPSA and for Calliope, as a durable job.
- The import dialog, the New network dialog and the file drop area read the formats from
  the server. The `.nc` constants in the frontend go away.
- **The old frontend, `frontend/`, only.** This is the app that the desktop app, the image
  and the wheel ship today. The owner requires it (2026-11-11).

**Out of scope:**

- CSV and XLSX exports. The request forbids them.
- **The new frontend, `frontend-next/`, the redesign that replaces `frontend/` later.** No
  file under `frontend-next/` changes. The SDK in `frontend-sdk/` is regenerated, and both
  frontends use it, but `frontend-next/` gets no import or export screen from this epic.
- The cloud-hosted path (#692). The file download streams its response, so the 32 MiB
  limit of Cloud Run on a response that is not streamed does not apply. A test on Cloud
  Run is not part of this epic.

## Words used here

- **The third-party `pypsa` library** is PyPSA itself, `pypsa==1.4.0` from PyPI. **The
  third-party `calliope` library** is Calliope itself, `calliope==0.7.0`. Neither word
  means one of our packages.
- **Our framework package** is `tz_ps_pypsa` or `tz_ps_calliope`: the component types and
  the value checks. **Our solver package** is `tz_ps_solver_pypsa` or
  `tz_ps_solver_calliope`.
- **A format** is one kind of network file, named by a slug that never changes, such as
  `pypsa-netcdf`.
- **An export job** is one durable request to write one version in one format. It has an
  id, a status, and, when it succeeds, one file in the object store.

## Why this is not trivial

This section describes the code before #1855, the first part of the epic. #1855 moves
`build_pypsa_network` into `tz_ps_files_pypsa.pypsa_network`, and makes each file package
depend on its third-party library (decision 4).

- **No package can write a file today.** The only code that converts a stored network to
  a `pypsa.Network` is `build_pypsa_network`, in our solver package
  (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:33`). Its only
  caller outside tests is the solver's input read (`_input_handover.py:31`). The Calliope
  equivalent, and the compiler of custom constraints to Calliope maths, are also in our
  solver package (`libs/tz_ps_solver_calliope/src/tz_ps_solver_calliope/solve.py:81-99`,
  `:327-342`, `_custom_constraints.py`).
- **The service may not import a framework package.** The import-linter rules "the
  composer does not know about frameworks" and "tz_ps_http must not import the framework
  or solver packages" (`backend/pyproject.toml:329-370`) forbid it. The service can reach
  a writer only through an entry point.
- **Our readers do not use the third-party libraries today.** `tz_ps_reader_pypsa` reads
  through `xarray` ("No pypsa", `libs/tz_ps_reader_pypsa/pyproject.toml:5-7`), and the
  `pypsa-import` extra promises an install without `pypsa` (`backend/pyproject.toml:31-34`).
  Our Calliope reader imports `calliope` only to read a `model.yaml`
  (`backend/pyproject.toml:402-412`). Each writer needs its third-party library. Decision
  4 settles it.
- **The API process never imports `pypsa` or `calliope` today.** Each solve runs in a
  child process with its own memory limit, and `backend/CLAUDE.md` ("The memory limits
  must fit the machine") sizes the container from those limits "plus what the API uses".
  A version's load holds all of its series, and the build for the third-party library
  makes a second copy. Decision 6 settles it.
- **A durable job has many parts, and the import shows each one.** The import has a store
  (`ImportStore`, `libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/import_store.py:11`),
  a port (`ImportExecutor`, `libs/tz_ps_ports/src/tz_ps_ports/executor.py:39`), a DBOS
  workflow (`import_durably`, `libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:456`),
  a start-up sweep, and a frontend that polls. A new workflow, step or step type moves
  `APPLICATION_VERSION` (`runtime.py:79`, now `"15"`). The export needs each of these.
- **The frontend does not learn from the server what it can import.** The import dialog
  lists every installed framework
  (`frontend/src/features/networks/import-networks-dialog.tsx:361-363`), also a framework
  that has no reader. `.nc` is written into the frontend in several places:
  `folder-read.ts:6`, `network-import.ts:27-30`, `network-drop.tsx:72,170,173,183` and
  `new-network-dialog.tsx:883,890`, all under `frontend/src/features/networks/`.
- **The conversion to PyPSA loses data that an import keeps:**
  - The custom constraints. The import reads them from `meta["composer"]["constraints"]`
    (`libs/tz_ps_pypsa/src/tz_ps_pypsa/constraint_import.py:21-45`), but
    `build_pypsa_network` sets no `meta`.
  - The type of the timesteps. Composer keeps each timestep as text
    (`libs/tz_ps_models/src/tz_ps_models/values.py:168-220`), and the builder gives the
    text to `set_snapshots` (`statics.py:40`).
- **PyPSA does not apply Composer's custom constraints from a file.** Composer adds them
  only at solve time, through `extra_functionality`
  (`libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/solve.py:87`). A PyPSA user who runs
  `n.optimize()` on an exported file therefore gets a different answer when the network
  has custom constraints. The stored outputs in the file are still the ones that Composer
  solved.
- **A Calliope file cannot give back the constraints as Composer wrote them.** The
  compiler renames each constraint to `conductor_{index}` and rewrites its expression as
  Calliope maths (`_custom_constraints.py:121`). No import code reads that maths back.
  Decision 10 settles it.
- **The import job stores the framework, not a format.** The import tables have a
  `framework` column (SQLite revision `0006_record_a_network_import.py:25`, and the
  PostgreSQL equivalent), and `ImportRequest` forbids extra fields
  (`libs/tz_ps_models/src/tz_ps_models/network_import.py:129-133`). Decision 8 settles it.
- **A download through the SDK holds the whole file in memory.** The SDK reads every
  response that is not JSON into a `Blob` (`frontend-sdk/src/client.ts:31-35`), and
  `frontend/src/lib/save-file.ts:1-10` saves that `Blob`. A year of hourly results is
  about 110 million numbers. Decision 7 settles it: the file downloads through a plain
  link.
- **No `.nc` file passes between packages** (`backend/CLAUDE.md`, "Handover & object
  store"). The export file is written by the file package in the child process, and the
  HTTP route only streams its bytes. The route never opens the file as NetCDF.

## Decisions

### 1. Where the read and write code lives: **Decided**

- **Option A: one file package for each framework.** `tz_ps_files_pypsa` replaces
  `tz_ps_reader_pypsa`, and `tz_ps_files_calliope` replaces `tz_ps_reader_calliope`.
  Each holds the reader and the writer. The code that converts a stored network to the
  third-party library's model moves into the file package, and our solver package imports
  it from there.
- **Option B: put the writer in our solver package.** The solver package then has two
  jobs, and export needs the solver.
- **Option C: one package for each framework for everything.** The components, the
  reader, the writer and the solver are in one package. About 100 files or more change,
  and every host that knows a framework installs its solve stack.

**Decided:** A, by @thomaschristopherking in the design session on 2026-11-11.

### 2. How the frontend learns the formats: **Decided**

- **Option A: a `network_files` capability in `GET /capabilities`, with a list of
  formats.** One read, and the ETag of that read already changes with its body
  (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2532`). The capability rule in the
  root `CLAUDE.md` changes to allow the list.
- **Option B: plain `network_import` and `network_export` capabilities, and a new read
  `GET /frameworks/{framework}/file-formats`.** Two reads, and the same facts are in two
  places.

**Decided:** A, by @thomaschristopherking in the design session on 2026-11-11. The body:

```json
"network_files": {
  "is_available": true,
  "reason": "configured",
  "detail": "This server can import or export each of these network files.",
  "formats": [
    { "format": "pypsa-netcdf", "framework": "PyPSA", "title": "PyPSA NetCDF",
      "file_extension": ".nc", "can_import": true, "can_export": true }
  ]
}
```

The rule in the root `CLAUDE.md` becomes: "Each is `{is_available, reason, detail}`. A
capability may also carry the list of choices it offers." A format that the server can
neither import nor export over HTTP is not in the list.

### 3. Which frameworks export: **Decided**

**Decided:** PyPSA and Calliope, by @thomaschristopherking in the design session on
2026-11-11.

### 4. Does a file package always install its third-party library? **Decided**

- **Option A: yes.** `tz_ps_files_pypsa` depends on the third-party `pypsa` library, and
  `tz_ps_files_calliope` on the third-party `calliope` library. The `pypsa-import` and
  `calliope-import` extras then also install that library, with its dependencies (for
  `pypsa`: `linopy`, `highspy`, `scipy`, `geopandas`, `matplotlib`, `plotly` and others,
  `backend/uv.lock`). No shipped install is import-only: the `Dockerfile` installs the
  release wheel, which holds `pypsa` (`backend/release/pyproject.toml:31`). The
  import-linter rule "the Calliope reader imports calliope only to read model.yaml"
  (`backend/pyproject.toml:402-412`) and its test
  (`backend/tests/test_import_contracts.py:455-482`) go away.
- **Option B: no, the library is an extra of the file package,** with the writer in a
  module of its own and an import-linter rule for each framework.

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

### 5. The shape of the entry point: **Decided**

- **Option A: one object for each format, with a read function and a write function.**
- **Option B: two groups, one for readers and one for writers.**
- **Option C: one class for each format, which implements a reader Protocol, a writer
  Protocol, or both.** The owner proposed it.

**Decided:** C, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- One new group, `tz_ps_composer.network_file_formats`, replaces
  `tz_ps_composer.file_loaders`. Each entry point names one class.
- The class holds the format's slug, framework, title and extension once.
- The Protocols are in `tz_ps_ports`, beside the existing `FileLoader`
  (`libs/tz_ps_ports/src/tz_ps_ports/file_loader.py`), which they replace.
- The server reports `can_import` when the class implements `NetworkFileReader`, and
  `can_export` when it implements `NetworkFileWriter`.

```python
class NetworkFileFormat(Protocol):
    format: str            # "pypsa-netcdf"; a client matches on it, so it never changes
    framework: str         # "PyPSA"
    title: str             # "PyPSA NetCDF"
    file_extension: str    # ".nc"
    is_self_contained: bool   # False for calliope-yaml (decision 11)

class NetworkFileReader(NetworkFileFormat, Protocol):
    def read(self, path: Path) -> Any: ...

class NetworkFileWriter(NetworkFileFormat, Protocol):
    def write(self, model: NetworkModel, path: Path) -> None: ...

class PyPSANetCDF:     # in tz_ps_files_pypsa; implements both
    format = "pypsa-netcdf"
    framework = "PyPSA"
    title = "PyPSA NetCDF"
    file_extension = ".nc"
    is_self_contained = True
    def read(self, path: Path) -> Any: ...
    def write(self, model: NetworkModel, path: Path) -> None: ...
```

```toml
[project.entry-points."tz_ps_composer.network_file_formats"]
pypsa-netcdf = "tz_ps_files_pypsa:PyPSANetCDF"
```

`get_file_loader` (`backend/src/tz_ps_composer/dependencies.py:105`) becomes a search of
the formats, by framework and by the file's extension, so
`Network.load_network_file(framework, path)` keeps its signature. The hand-kept list
`_ENTRY_POINT_GROUPS` in `backend/tests/test_import_contracts.py:189-193` changes. The
exact way that the server tests a class against a Protocol is left to the builder.

### 6. Where the export runs: **Decided**

- **Option A: in the API process, in the request.**
- **Option B: in a child process with the solve memory limit.**

**Decided:** B, made durable, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- The export is a DBOS workflow, `export_durably`, beside `import_durably`. It continues
  after a restart.
- Its write step runs the file package's writer in a child process. The child takes
  `compute.solve_memory_limit_bytes` and starts the way the solve process starts
  (`backend/src/tz_ps_composer/solve_process.py`, `tz_ps_runner.LocalProcessSolver`).
- The API process never imports the third-party `pypsa` or `calliope` library.
- The child reads the version as a solve reads its input. How it reads, and where the
  child process code lives, are left to the builder.
- The workflow is new, so `APPLICATION_VERSION` moves.

### 7. How the file reaches the user: **Decided**

- **Option A: a route that writes the file in the request and streams it.**
- **Option B: the same route, read into a `Blob` through the SDK.**
- **Option C: an export job, like the import job.**

**Decided:** C, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

```text
POST /api/projects/p/networks/n:export?format=pypsa-netcdf&version=v5
  -> 202, Location: /api/exports/7f3c
GET  /api/exports/7f3c       -> { "status": "running", ... }
GET  /api/exports/7f3c       -> { "status": "succeeded", ... }
GET  /api/exports/7f3c/file  -> 200, Content-Disposition: attachment; filename="n.nc"
```

- An export store keeps each job: its id, project, network, version, format, status, the
  reason of a failure, and the key of its file. It is beside `ImportStore`, in
  `jobs.sqlite` or in the PostgreSQL warehouse's database, through new revisions.
- The frontend polls and shows the progress as the import does, then starts the download
  with a plain link. The browser writes the file to disk while it arrives.
- The file name is the network's name with the format's extension, through the existing
  `_build_attachment_disposition` (`routes.py:1116`).
- An export of a format of another framework, or of an unknown format, answers 422
  `unknown-file-format`.

### 8. Which route parameter names the format of an import: **Decided**

- **Option A: the import route takes `format`, and the import job stores it.**
- **Option B: keep `framework`.**

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- The dialogs' "Framework" list becomes a "Format" list, filtered by the extension of the
  chosen file.
- The published contract of `import_network` (`contracts/openapi/core-api.yaml:4036-4079`)
  changes. An unknown format answers 422 `unknown-file-format`.
- A new `format` column goes in the SQLite and the PostgreSQL import tables. An existing
  row gets the one format of its framework. `ImportRequest` gains `format`, and the
  response `NetworkImport` keeps `framework` and gains `format`.

### 9. What a PyPSA file holds: **Decided**

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- Every stored input, every series, and the timesteps. The timesteps are dates when every
  stored timestep parses as a date, and text when one does not.
- The custom constraints, in `meta["conductor"]["constraints"]`, where the import reads
  them; it reads a file from before the rename's `meta["composer"]` when `conductor` is
  absent. PyPSA itself does not apply them (see above).
- For a solved version, the outputs (such as `p_nom_opt` and `p`) and the objective. The
  writer of the third-party `pypsa` library keeps `_objective` (`pypsa/network/io.py:1563`
  in PyPSA 1.4.0). The import already leaves out output attributes
  (`libs/tz_ps_pypsa/src/tz_ps_pypsa/statics.py:49-55`), so a new import gives back the
  inputs.

### 10. What a Calliope file holds: **Decided**

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- The inputs, and the custom constraints in two forms:
  - As the `conductor_constraints` maths, so a Calliope user who solves the file gets the
    answer that Composer gets.
  - As Composer's own text, in a file attribute that Composer owns, as the PyPSA file does
    with `meta`. The import reads the text, and leaves out the `conductor_constraints`
    maths and its `conductor_*` lookup inputs. It reads the constraints only while the file
    still applies that maths, because the attribute outlives an edit that removes it. The
    `composer_constraints` maths and `composer_*` lookups of a file from before the rename
    are left out with a warning.
- The labels of the timesteps, in the same attribute. Calliope indexes by date, so a label
  such as `2005-01-01T00:00:00` comes back from a date as `2005-01-01 00:00:00`; the import
  takes the labels the attribute kept while each one still names the date the file holds.
  The export refuses, as `INVALID`, a timestep that is not a date at all.
- The constraint compiler (`compile_constraints`, `build_constraint_math`,
  `build_constraint_data`, `_constraint_maths.py`) and the model build (`_read_model`,
  `solve.py:327-342`) move from `tz_ps_solver_calliope` into `tz_ps_files_calliope`. That
  is about 500 lines moved, with no change to a solve.
- A constraint that does not resolve on Calliope (`_custom_constraints.py:110-120`) fails
  the export job, as it fails a solve.
- No results. The third-party `calliope` library writes results only from a model that it
  solved.

### 11. Is a Calliope `model.yaml` a format of its own? **Decided**

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- A second format, `calliope-yaml`, implements `NetworkFileReader` only, and has
  `is_self_contained = False`, so the HTTP import refuses it as a format it cannot import.
  A `model.yaml` sent as `calliope-netcdf` is refused for its name, because the staged file
  takes the named format's file extension
  (`_validate_the_name_ends_as_the_format_does` in `network_imports.py`). Calliope reads
  every file that a `model.yaml` names, so no YAML must reach the reader.
- `GET /capabilities` lists it with `can_import` and `can_export` false, so a client can
  tell a file it refuses from a file nothing reads. A notebook still reads a `model.yaml`
  through `Network.load_network_file`.

### 12. The names of the file packages: **Decided**

**Decided:** `tz_ps_files_pypsa` and `tz_ps_files_calliope`, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

### 13. When the server deletes an export file: **Decided**

- **Option A: after a full download, and at start-up.**
- **Option B: keep one file for each network.**
- **Option C: after a time limit.**

**Decided:** A, by @thomaschristopherking ([answers](https://github.com/transition-zero/tz-ps-composer/issues/1659#issuecomment-6802824542)).

- The server deletes the file when it has sent the whole response. A download that breaks
  leaves the file, so the user can click again.
- The start-up sweep deletes the file of each export that ended before the process
  started, as `discard_orphan_handovers` does for handovers
  (`libs/tz_ps_runner/src/tz_ps_runner/handover.py:185`). No clock.
- A request for a file that is gone answers 410 `export-file-gone`, and the frontend
  offers to export again.

### 14. Cancelling an export: **Decided**

Added for #2154, after the epic's other parts were built. It mirrors the cancel of an
import, #1946 (PR #1960), so the two jobs read alike.

- **Option A: a cancel route, as an import has.** `POST /exports/{id}:cancel`
  (`cancel_export`) answers the export with 202. `ExportStatus` gains `cancelled`.
- **Option B: no cancel.** A user waits out an export of a large network.

**Decided:** A, by @thomaschristopherking (2026-11-16).

- `ExportStore.mark_cancelled` ends a queued or a running export as `cancelled`, with no
  outcome. A finished export is left as it is, and the route answers 409
  `export-finished`. Cancelling a cancelled export answers 202 again and changes nothing.
- `ExportStore.record_outcome` answers `RecordResult.CANCELLED` for a cancelled export, as
  the run store and the import store do, so an outcome a cancel refused is dropped.
- **A running export's write stops.** The write step gives the export process a
  cancellation that reads the export's status, as a solve's attempt reads its job's
  (`tz_ps_runner.worker`), so `LocalProcessExporter` kills the child at its next poll
  (`durable.cancel_poll_seconds`) and raises `SolveCancelledError`. The write step then
  answers no outcome, and the workflow records none.
- **Nothing a cancelled export wrote is kept.** Each of these deletes every object under
  `exports/<id>/`, the input handover and the file alike: the cancel itself, the mark that
  answers anything but `running`, the write step a cancel stopped, an outcome step the
  store refused, and the start-up sweep (`discard_ended_export_objects`), which now counts
  a cancelled export as ended. The sweep is what finishes a cancel whose own clean-up
  never ran.
- **An unfinished write goes with the objects.** A killed export process can leave the
  write of its file unfinished. No listing shows such a write, so `ObjectStore.discard`
  deletes it with the key it belongs to, and each clean-up names the export's own keys as
  well as the keys the listing holds. A failed export keeps nothing for the same reason: it
  has no file, but it can have an unfinished write of one.
- **Only an enqueued workflow is cancelled in DBOS.** `DbosExportExecutor.cancel_export`
  cancels the workflow only while it waits in the queue with no recorded step, as
  `DbosImportExecutor.cancel_import` does. A workflow that has run must keep running: its
  outcome step is what deletes the file the write made.
- **An export has no phase.** An import reports `reading` then `saving`, because it reads
  a file and then saves a network in two steps; an export has one working step, so there
  is nothing to report between the start and the end.
- `frontend/` ends its poll on `cancelled` (`settleJob`), and the export's toast offers
  Cancel while the export runs.

### 15. How the frontend learns that an export file is gone: **Decided**

Decisions 7 and 13 cannot both hold as written. Decision 7 starts the download with a
plain link, so the browser follows it and the page never sees the answer. Decision 13
says the frontend reads the 410 `export-file-gone` and offers to export again. When a
plain link gets a 410, Chrome shows a failed download, and the page learns nothing.

- **Option A: the export says if its file is still there.** `NetworkExport` gains
  `has_file`, which `GET /exports/{id}` reads from the object store. The frontend reads
  the export before it follows the link.
- **Option B: the frontend remembers its own downloads.** No backend change, and a
  restart that removed the file is not found.
- **Option C: a hidden iframe reads the 410 body.** It depends on how each browser and
  Electron fire `load`, and no jsdom test can check it.

**Decided:** A, by @thomaschristopherking (2026-11-19). It is the only option that reads
the real state of the file.

- `has_file` is True only for a succeeded export whose file is still in the object store,
  so an export that has written its file but not yet recorded its outcome reads False.
- The toast of an export whose file is gone offers "Export again", and downloads nothing.

## Changes by package

- `backend/libs/tz_ps_files_pypsa` (new, from `tz_ps_reader_pypsa`): the reader;
  `build_pypsa_network`, moved from our solver package; the writer; the `PyPSANetCDF`
  class.
- `backend/libs/tz_ps_files_calliope` (new, from `tz_ps_reader_calliope`): the reader; the
  constraint compiler and the model build, moved from our solver package; the writer; the
  `CalliopeNetCDF` and `CalliopeYaml` classes.
- `backend/libs/tz_ps_solver_pypsa` and `tz_ps_solver_calliope`: import the moved code
  from the file packages.
- `backend/libs/tz_ps_calliope`: reads the constraints back from the attribute that
  Composer owns.
- `backend/libs/tz_ps_ports`: `NetworkFileFormat`, `NetworkFileReader`,
  `NetworkFileWriter` and their entry-point group, in place of `FileLoader`; an
  `ExportExecutor` port beside `ImportExecutor`.
- `backend/libs/tz_ps_models`: `ImportRequest` and `NetworkImport` gain `format`; the
  export job's request, record and outcome.
- `backend/libs/tz_ps_datawarehouse`: `ExportStore`, beside `ImportStore`; SQLite and
  PostgreSQL revisions for the export table and for the import table's `format` column.
- `backend/libs/tz_ps_durable_runner`: `export_durably`; the start-up sweep of export
  files; `APPLICATION_VERSION`.
- `backend/libs/tz_ps_runner` or `backend/src/tz_ps_composer`: the export's child process,
  beside the solve process. Where it goes is left to the builder.
- `backend/src/tz_ps_composer`: discovers the formats (`dependencies.py`); the
  `network_files` capability (`capabilities.py`); `NetworkExports`, beside
  `NetworkImports`; `Network.export`; the import takes a format.
- `backend/libs/tz_ps_http`: the capability's schema; `POST …/networks/{name}:export`,
  `GET /exports/{id}` and `GET /exports/{id}/file`; the import route's `format`
  parameter; the problems `unknown-file-format` and `export-file-gone`; the export
  resource's `has_file` (decision 15).
- `backend/pyproject.toml`: the members, the extras, `root_packages`, `mypy_path`, the
  coverage sources, the `[tool.uv.sources]`, and the import-linter contracts. The file
  packages go in a new layer row between the solvers and `tz_ps_pypsa`, because the
  solvers on row 304 cannot import a sibling on that row.
- `backend/release/pyproject.toml`: regenerated with `make release-manifest`.
- `contracts/openapi/core-api.yaml`: the capability, the routes, the import parameter, the
  problem types.
- `frontend-sdk/`: regenerated from the contract.
- `frontend/` (the old frontend):
  - The import dialog, the New network dialog and the file drop area read
    `network_files`.
  - `NetworkActions` (`frontend/src/features/networks/network-actions.tsx:14-24`) takes
    the network's framework and version, from both of its callers
    (`network-buttons.tsx:75` and `networks-grid.tsx:43`), and shows one "Export as …"
    item for each format of that framework that can export.
  - The export's progress, as the import's toasts show it, and the download link.
- `CLAUDE.md` (root): the capability rule (decision 2). `backend/CLAUDE.md`: the rules for
  file format classes and for export jobs.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| An installed file package's format is in `GET /capabilities` | BDD scenario, HTTP: the body lists `pypsa-netcdf` with `can_import` and `can_export` |
| `can_import` and `can_export` follow the Protocols that a class implements | BDD scenario, HTTP: a test package that advertises a reader-only class shows `can_export` false, and is gone when it is removed |
| `calliope-yaml` is in the list, and imports and exports nothing | BDD scenario, HTTP, `@calliope` |
| A file whose name does not end as its format does is refused | BDD scenario, HTTP: a `model.yaml` sent as `calliope-netcdf`, and a `.nc` file sent as a format that reads `.parquet` |
| A PyPSA export opens in PyPSA and holds the version | `tz_ps_files_pypsa` test: write a network, open it with `pypsa.Network`, compare components, inputs, series and timesteps |
| A PyPSA export keeps the constraints across a new import | BDD scenario: import a file with constraints, export it, import the export, compare the constraints |
| A solved PyPSA version exports its results and objective | `tz_ps_files_pypsa` test: `p_nom_opt`, `p` and `objective` are in the file |
| A Calliope export opens in Calliope and holds the inputs | `tz_ps_files_calliope` test (Calliope shard): `calliope.model.read_netcdf(path).inputs` equals the inputs of the model that the solver builds from the same network |
| A Calliope export solves to Composer's answer and keeps the constraints across a new import | BDD scenario, `@calliope` |
| An export job runs to its end and gives the file | BDD scenario, HTTP: `POST …:export` answers 202 and a `Location`; the job succeeds; `GET …/file` answers 200, the media type and the `Content-Disposition` file name |
| An export job continues after a restart | A durability test like the import's: stop the process during the write, start it again, and the job succeeds |
| The API process does not import the third-party library | A test that runs an export and checks that `pypsa` is not in the API process's `sys.modules` |
| The file is deleted after a full download, and kept after a broken one | BDD scenario, HTTP: a second `GET …/file` after a full download answers 410 `export-file-gone` |
| The start-up sweep deletes the file of an ended export | Unit test of the sweep, as for `discard_orphan_handovers` |
| An export in a format of another framework is refused | BDD scenario, HTTP: status 422, slug `unknown-file-format` |
| The import takes a format | BDD scenario, HTTP: an import with `format=pypsa-netcdf` succeeds, and one with an unknown format answers `unknown-file-format` |
| An import recorded before the migration still reads | Warehouse contract suite: a row without `format` reads with its framework's format, on SQLite and PostgreSQL |
| The dialogs offer only importable formats | `frontend` test: a capabilities body with one format shows only that format |
| The menu shows one export item for each format of the framework | `frontend` test: no items when no format can export |
| The desktop app saves the file | Manual check in the desktop app: the save dialog opens, and the file opens in PyPSA |
| A queued export is cancelled, and never starts | BDD scenario, HTTP: 202, the export reads `cancelled` and never started, and nothing is left on its queue |
| A running export's write stops on a cancel | BDD scenario, HTTP: the write is held until it reads the cancel, the workflow ends, and the export keeps no object |
| An export waiting behind another is cancelled with its workflow | BDD scenario, HTTP: the second export's DBOS workflow reads `CANCELLED` |
| A finished export is not cancelled | BDD scenario, HTTP: 409 `export-finished`, and its file still downloads |
| An outcome a cancel refused is dropped, with the file it wrote | `tz_ps_composer` test and the store contract suite on every backend |
| The start-up sweep finishes a cancel's clean-up | Unit test of the sweep: a cancelled export with a file loses it |
| A cancel that kills the write leaves no unfinished write | `tz_ps_composer` tests that list the export's directory on disk, and a `tz_ps_local_objectstore` test that a discard deletes the part file a kill left |
| The export's toast offers Cancel | `frontend` test: Cancel calls the route, and the outcome says the export was cancelled |
| An export says whether its file is still there | BDD scenario, HTTP: `has_file` is true before the download and false after it |
| An export that has not recorded its outcome has no file | `tz_ps_conductor` test: the write has finished, and `has_file` is false |
| An export whose file is gone offers to export again | `frontend` test: nothing downloads, and "Export again" starts a second export |
