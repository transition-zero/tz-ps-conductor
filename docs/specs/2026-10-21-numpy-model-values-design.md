# Hold every model number as a numpy float64 array

## Goal and scope

**The problem.** An import holds about 1 KB of memory for each series value at its peak. A
series value is one number of one time series, for example the `p_max_pu` of one generator
at one hour. A file stores it in 8 bytes. So a large network needs more memory than a laptop
has, and the backend stops.

| Network | File size | Series values | Peak now (about) | Result on a Mac with 16 GB |
| --- | ---: | ---: | ---: | --- |
| `elec_s_512` | 159 MB | 19.7 M | 20 GB | succeeded in 131 s, with swap |
| `elec_s_1024` | 286 MB | 35.4 M | 35 GB | succeeded in 400 s, with swap |
| `elec_s` | 641 MB | 79.1 M | 80 GB | the backend stopped with no error in the log |
| `elec` | 902 MB | 110.8 M | 110 GB | not run |

Files: `gs://general-blob-for-sharing-files-not-used-by-a-service/pypsa-eur/v0.7.0/networks/<network>.nc`.
On Linux with 16 GB and no swap, the kernel killed the server during the import of
`elec_s_512`. Found by the import test in #1016.

**Where the memory goes.** Measured on synthetic PyPSA networks of 2.0 M, 10.1 M and 20.1 M
values, with a sampled RSS:

| Part | Cost |
| --- | ---: |
| Python with `pypsa` imported | 0.37 GB, fixed |
| The model: a Python float for each value (`Parameter.values: tuple[ExtendedFloat, ...]`) | 41 bytes for each value |
| `model_dump(mode="json")`, which every warehouse write holds | 49 bytes for each value |
| The DuckDB write in `_series_codec.py` (`deepcopy`, a 5-tuple for each value, six Python lists given as query parameters) | about 1,000 bytes for each value |

**The goal.** The model holds every number as a read-only numpy `float64` array, at 8 bytes
for each value. The warehouse gives the model's own arrays to DuckDB, with no copy for each
value. Expected peak for one import (arithmetic from the measured costs, not a run on the
real files):

| Network | Values | Peak now | Peak after this epic |
| --- | ---: | ---: | ---: |
| `elec_s_128` | 5.9 M | 6.3 GB (measured) | 1.5 GB |
| `elec_s_512` | 19.7 M | about 20 GB | 1.8 GB |
| `elec_s_1024` | 35.4 M | about 35 GB | 2.0 GB |
| `elec_s` | 79.1 M | about 80 GB | **2.7 GB** |
| `elec` | 110.8 M | about 110 GB | 3.2 GB |

The figure after the epic is 0.37 GB, plus 1.07 GB for DuckDB at its default limit, plus 8
bytes for each value for the model and 8 bytes for each value for the file data that the
reader holds during the load.

**The import also gets faster.** The PyPSA reader converts each value to a Python object one
at a time (`libs/tz_ps_pypsa/src/tz_ps_pypsa/dynamics.py:158`, `statics.py:54-66`). In a
profile of the load of 2.0 M values, that work took 6.9 s of 8.8 s. The same 230 series
became read-only `float64` arrays in 10.5 ms.

**Out of scope:**

- The HTTP wire and the OpenAPI contract. They keep the strings `"Infinity"`,
  `"-Infinity"` and `"NaN"` (`contracts/openapi/core-api.yaml:1109-1121`).
- The stored document format. A stored network needs no migration, and every version
  stored before this epic still loads.
- The series read and patch routes, which already stream through DuckDB and make no Python
  float (`src/tz_ps_composer/series_read.py`, `series_patch.py`).
- The PostgreSQL warehouse's series, which it does not store yet
  (`libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/postgresql/network_warehouse.py:90-91`).

## Why this is not trivial

1. **Model equality raises on an array.** `ComponentModel.__eq__` compares `__dict__`
   (`libs/tz_ps_models/src/tz_ps_models/component.py:247-260`). With an array of two or more
   values it raises "The truth value of an array ... is ambiguous". With one value, NaN
   against NaN gives `False` with no error. Callers: `_diffing.py:27`, `tz_ps_http/routes.py:1759`
   and `:2426`, `tz_ps_composer/network.py:198`, Calliope `import_network.py:220-222`.
2. **The code finds a series by its Python type.** `is_series_value` accepts only a list or a
   tuple (`tz_ps_models/values.py:19-21`). The component store, the metadata view, the stored
   body and the Calliope classes route by it. Today the model refuses an array:
   `Generator(p_max_pu=np.array([0.1, 0.2]))` gives "Value for p_max_pu is not of a
   currently supported metadata type".
3. **`model_dump(mode="json")` writes a float `inf` or `nan` as `null`, with no error.** This
   already loses data today: `Generator(p_nom_max=math.inf, p_min_pu=math.nan)` saves both
   as `null` and reads them back as `None`. When every number is a float, the JSON edge must
   write the strings itself, for scalars and metadata as well as for series.
4. **`ComponentModel.parameters` copies every value on every call.** It builds a new
   `Parameter` for each series, and its validator loops over each value
   (`component.py:728-740`, `parameter.py:292-300`). `NetworkModel.parameters`,
   `validate_values`, `list_input_series` and `serialize_parameters` each call it.
5. **The warehouse gets every value from the JSON dump, never from the model.** Six write
   paths call `model_dump(mode="json")`: `stored_network.py:124`,
   `json_network_warehouse.py:424`, `git_json_network_warehouse.py:741` and `:902`,
   `_git.py:1417`, `postgresql/network_warehouse.py:113`. The codec is built on a 5-tuple
   `Row` and a `float()` for each value (`_series_codec.py:57`, `:158-160`, `:346-376`).
6. **DuckDB reads a NaN in a registered numpy array as NULL.** The write must carry a NaN
   flag column, as `_series_codec.py:344-358` does today.
7. **The stored documents already spell a non-finite number in two ways.** An inline series
   writes the strings. A short series that comes back from parquet goes into the document as
   Python floats (`_series_codec.py:575-577`, then `:747`), and `json.dumps` writes bare
   `NaN` and `Infinity` tokens.
8. **A copy of a read-only array is writeable.** `copy.copy`, `copy.deepcopy` and `pickle`
   each give a writeable array, and `ComponentModel.__deepcopy__` (`component.py:242-245`)
   and `NetworkModel.__deepcopy__` (`network.py:292-297`) use them.
9. **A truth test on `values` or `x_values` raises on an array:** `parameter.py:232`, `:321`,
   `network.py:462`, `:776`, `:811`, `component.py:669`.
10. **The generated PyPSA annotations name `Sequence[ExtendedFloat]`** (88 lines in 13
    modules, from `ci_scripts/generate_pydantic_models.py:14`, `:90-96`, `:625-633`), and
    `tz_ps_pypsa/parameters.py:33-47` reads that shape.
11. **A Python loop over an array is 8 times slower than over a tuple** (one million
    floats: 66.3 ms against 8.2 ms; `values.sum()` takes 1.3 ms). So each check that reads
    one value at a time must change to numpy operations, or the import gets slower than
    today.
12. **A test pins the dependencies of `tz_ps_models`** to `["pydantic", "tz-ps-constraints"]`
    (`tests/test_import_contracts.py:432-439`).
13. **About 40 test files and 2 notebooks** pin a tuple or a sentinel string in memory. The
    notebook asserts that break are in
    `docs/examples/unsupported-framework/build_a_network_on_an_unsupported_framework.ipynb`
    (cells 6 and 8) and `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb`
    (cells 13 and 16).

No process or checkpoint boundary carries a value. DBOS checkpoints and the solver pipe hold
keys, statuses and text only, and `libs/tz_ps_runner/tests/test_no_network_crosses_a_port.py`
enforces it.

## Decisions

### 1. Which library holds the numbers? **Decided**

- **Option A: numpy.** Measured for 20.1 M values: 0.62 GB above the start and 1.7 s for
  the write. Installed size 34 MB. 21 installed packages already need it, `pandas` and
  `pypsa` included.
- **Option B: pyarrow.** Measured for the same write: 1.77 GB and 7.7 s. Installed size
  152 MB. It keeps NaN as NaN, but `libs/tz_ps_datawarehouse/pyproject.toml:9-11` excludes it
  on purpose.
- **Option C: no new dependency.** One `INSERT` for each series with a `DOUBLE[]` parameter.
  Measured: 0.91 GB and 59 s.

**Decided:** A, numpy, by @thomaschristopherking (in a Claude Code session, 2026-10-21).
NaN reaches DuckDB through a numpy NaN flag column and the existing `CASE WHEN is_nan` SQL.

### 2. How much memory must the epic remove? **Decided**

- **Option A: the codec only.** `elec_s` peaks at about 9.9 GB.
- **Option B: the codec, and no JSON dump copy of the values.** About 4.7 GB.
- **Option C: B, and the model holds arrays.** About 2.7 GB.

**Decided:** C, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 3. What does a Python caller get from a series? **Decided**

- **Option A: the array everywhere.** `Parameter.values`, `find_value` and the cells of
  `build_frame` give the array. The strings exist only in JSON.
- **Option B: arrays inside, tuples outside.** Each public read builds today's tuple.

**Decided:** A, by @thomaschristopherking (in a Claude Code session, 2026-10-21). This
covers every kind of value: a constant's `values`, a curve's `values` and `x_values`.

### 4. Do single numbers follow the same rule? **Decided**

**Decided:** yes, by @thomaschristopherking (in a Claude Code session, 2026-10-21).
`network.objective`, `RunAttribute.value`, a constant from `find_value` and a component's
scalar fields are `float("inf")` or `float("nan")` in memory, never `"Infinity"` or `"NaN"`.

### 5. How does a test hold the memory bound? **Decided**

- **Option A: one write of 10 M values against a fixed limit.**
- **Option B: writes of 1 M and 10 M values, and a limit on the bytes for each added
  value.** The test measures the RSS of a child process of its own, because `tracemalloc`
  does not count DuckDB's memory.

**Decided:** B, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 6. What does equality mean for a `Parameter` and a component? **Decided**

- **Option A: value equality.** `numpy.array_equal(a, b, equal_nan=True)`, so NaN equals
  NaN and -0.0 equals 0.0. This keeps today's results: the sentinel strings make NaN equal to
  NaN now, and `postgresql/_values.py:31-32` and Calliope `import_network.py:220-222` depend
  on that.
- **Option B: bit-for-bit equality.** NaN equals NaN, but -0.0 differs from 0.0. This
  matches the JSON text comparison at `_git.py:1397`.

In both options a `Parameter` is not hashable. No code outside the tests hashes one.

**Recommendation:** A. It keeps every result that callers get today.

**Decided:** A, value equality with NaN equal to NaN and -0.0 equal to 0.0; a `Parameter` is not hashable, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 7. How does a pydantic field declare the array? **Decided**

- **Option A: an annotated type, `FloatArray`, with its own core schema.** The schema
  validates a sequence or an array into a read-only `float64` array, and serializes it. This
  is how `VersionId` and `ObjectKey` work (`backend/CLAUDE.md`, "Domain model").
- **Option B: `arbitrary_types_allowed=True` on each model,** with a field validator and a
  serializer on each field. A probe shows that this gives no JSON schema and no serializer.

**Recommendation:** A. One type carries the validation, the read-only rule and the
serializer, and every model that names it gets them.

**Decided:** A, one annotated type `FloatArray` with its own core schema, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 8. Where are the strings `"Infinity"` and `"NaN"` written on output? **Decided**

- **Option A: in the model's own serializers.** In JSON mode, `Parameter`, the component's
  scalar fields and `NetworkModel.metadata` write the strings. Every edge that calls
  `model_dump(mode="json")` is then correct, and the `null` loss in item 3 above stops.
  Note: `ser_json_inf_nan="strings"` covers only `model_dump_json`, not
  `model_dump(mode="json")`.
- **Option B: each edge encodes.** The model dumps plain floats, and the warehouse, the HTTP
  layer, the handover and the run store each call one shared encoder.

**Recommendation:** A. One place writes the strings, so a new edge cannot forget them.

**Decided:** A, the model's own serializers write the strings in JSON mode, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 9. Which spelling do new stored documents use? **Decided**

- **Option A: what each path writes today,** the bare `NaN` and `Infinity` tokens from item 7
  included.
- **Option B: the strings on every path from now on.** The readers accept all three
  spellings (the string, the bare token and `null`) without end.

**Recommendation:** B. One spelling going forward, and the readers must accept the old ones
in any case.

**Decided:** B, the strings on every path; the readers accept the string, the bare token and `null`, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 10. How does the warehouse get the arrays from the model? **Decided**

- **Option A: two calls on `NetworkModel`.** One dumps the document with each series
  replaced by its identity and length. The other yields `(SeriesIdentity, array)` pairs. On
  read, a builder takes a document and a mapping of arrays.
- **Option B: the warehouse reads `ComponentModel.parameters` itself.** The warehouse then
  knows where a component keeps a series.

**Recommendation:** A. Where a series lives stays inside `tz_ps_models`.

**Decided:** A, two calls on `NetworkModel`, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 11. Where does a series live in a component? **Decided**

- **Option A: in the pydantic field, as today.** `component.p_max_pu` gives the array. The
  generated annotations change from `float | Sequence[ExtendedFloat]` to
  `float | FloatArray` (88 lines, regenerated).
- **Option B: in `_explicit_parameters`, with the constants and curves.** One store and one
  projection. `component.p_max_pu` no longer gives the series, unless a property is added for
  each series attribute.

**Recommendation:** A. A notebook reads `generator.p_max_pu` today, and it keeps working.

**Decided:** A, in the pydantic field, as today, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 12. Which inputs does the model keep accepting? **Decided**

- **Option A: a list, a tuple, a pandas `Series`, an array and the three strings.** The
  `FloatArray` validator converts them to a `float64` array with numpy operations. This keeps
  every notebook input and reads every stored document.
- **Option B: numbers only.** The HTTP layer and the readers convert the strings before they
  build a model.

**Recommendation:** A. A stored document holds the strings, and a load must accept them.

**Decided:** A, a list, a tuple, a pandas `Series`, an array and the three strings, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 13. Does a `Parameter` copy the input array? **Decided**

- **Option A: copy.** The validator copies the input into a new `float64` array and sets it
  read-only. Each copy path (`__deepcopy__`, `model_copy(deep=True)`) sets the copy read-only
  again. This costs memory once for each write.
- **Option B: view.** No copy when the input is already `float64`. The validator sets the
  caller's own array read-only, which changes an object that the caller holds.

**Recommendation:** A. The model never changes an object that it does not own. The copy is
temporary on an import, because the reader drops its frame afterwards.

**Decided:** A, the validator copies the input and sets the copy read-only, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 14. Do the framework defaults change too? **Decided**

`ParameterType.default` holds the strings for a non-finite default (`parameter.py:179-185`).
It describes the framework for a client and is not a value of the network.

- **Option A: leave them as they are.**
- **Option B: floats in memory, and the HTTP edge writes the strings.**

**Recommendation:** A. They are wire metadata, and the wire writes the strings in both
options.

**Decided:** A, the framework defaults stay as they are, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 15. How does the network know that it has unsaved edits? **Decided**

Each `Network` that `Project.get_network` loads keeps the full JSON text of its model
(`src/tz_ps_composer/project.py:278`, `src/tz_ps_composer/network.py:419-421`). Before each
solve, `network.py:1133` makes the text again and compares the two. For `elec_s`, each text is
about 1.5 GB (an estimate of about 20 characters for each value, not measured). The first one
stays in memory for as long as the `Network` exists.

- **Option A: keep the text comparison.**
- **Option B: an edit counter on the model.** Each change increments it, and a save records
  it. A change path that does not increment it makes a solve skip the save and solve the
  version saved before.
- **Option C: a digest.** A save records a SHA-256 of the document without series and of each
  array's bytes. A solve computes it again and compares. numpy gives the bytes of an array
  with no Python float, so no change path needs to remember anything.

**Recommendation:** C. It keeps no copy of the values, and it cannot miss a change.

**Decided:** C, a digest of the document without series and of each array's bytes, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 16. What does a load make of `"NaN"` in a slot that can hold text? **Decided**

A component's `unmapped`, `NetworkModel.metadata` and an extra attribute on a generic
component are typed `MetadataValue = bool | int | float | str`
(`libs/tz_ps_models/src/tz_ps_models/values.py:14`). A stored `"NaN"` there could be text or a
number. Today the readers write a non-finite number in these slots as the string
(`libs/tz_ps_pypsa/src/tz_ps_pypsa/statics.py:54-66`). A float `inf` in `unmapped` saves as
`null` today, and the next read of that version raises `CorruptRecordError` (probe on the JSON
warehouse).

- **Option A: the three strings load as floats in these slots too.** Decision 4 holds for
  every number, and a saved network equals itself after a load. A real text value `"NaN"`,
  `"Infinity"` or `"-Infinity"` in these slots becomes a number.
- **Option B: these slots keep text as text.** A text value is never changed. A float `inf`
  saved in these slots reads back as the string `"Infinity"`, so decision 4 does not hold for
  them, and such a network does not equal itself after a load.

**Recommendation:** A. No reader puts these three words in a slot as text, and B breaks
decision 4 for these slots.

**Decided:** A, the three strings load as floats in these slots too, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

### 17. Where do the memory and time tests run? **Decided**

The backend `test` job runs on `ubuntu-latest` and `windows-latest`
(`.github/workflows/backend.yml:57-91`). A test of 10 M values needs about 1 GB of RAM in its
child process, and an import test needs a synthetic `.nc` file of about 70 MB. A time limit on
a shared runner can fail at random.

- **Option A: the normal suite, on both platforms, memory only.** The tests carry the `slow`
  marker. The child process reads its peak RSS through `psutil`, which works on Linux and
  Windows. No time limit gates CI. Each PR records the time of a 10 M-value import against
  `main`.
- **Option B: a separate CI job, on Linux only, with memory and time limits.** The job needs
  the draft guard and a `paths:` filter, as the root `CLAUDE.md` says for every job.

**Recommendation:** A. It runs where every other test runs, and a memory limit does not fail
at random.

**Decided:** A, the normal suite on both platforms, memory only, with the import time recorded on each PR, by @thomaschristopherking (in a Claude Code session, 2026-10-21).

## Changes by package

- `tz_ps_models`: the `FloatArray` type; `Parameter`, `ComponentModel` and `NetworkModel`
  hold arrays; equality; the JSON-mode serializers; vector checks in place of the loops in
  `values.py`, `parameter.py` and `network.py`; the two warehouse calls of decision 10;
  `numpy` in its dependencies, and `tests/test_import_contracts.py:432-439` updated. About
  250 to 350 lines.
- `ci_scripts/generate_pydantic_models.py` and the 13 generated PyPSA modules: the series
  annotation. About 30 lines, and 88 regenerated lines.
- `tz_ps_pypsa`: the reader gives whole `float64` columns (`dynamics.py`, `statics.py`,
  `piecewise.py`, `invalid_values.py`). About 70 to 95 lines.
- `tz_ps_calliope`: the import and the export use arrays (`import_network.py`, `export.py`,
  `component_classes.py`). About 75 lines.
- `tz_ps_solver_pypsa`, `tz_ps_solver_support`, `tz_ps_solver_calliope`, `tz_ps_runner`: the
  result values become floats, and the output handover writes the strings. About 50 lines.
- `tz_ps_datawarehouse`: the codec takes `(SeriesIdentity, array)` pairs and writes them to
  DuckDB in parts of about one million values; the six write paths stop the JSON dump copy;
  the read path rebuilds arrays with `fetchnumpy`; `numpy` in its dependencies. About 350 to
  500 lines, and a new module of about 100.
- `tz_ps_http`: `results.py` and the component body use floats, and the JSON edge writes the
  strings. No change to `contracts/openapi/core-api.yaml`. About 60 to 100 lines.
- `tz_ps_composer`: `build_frame`, `objective`, `slice_timesteps`, `component_handle.py` and
  the unsaved-edit check of decision 15. About 45 to 75 lines.
- `docs/examples`: the two notebooks whose asserts break.

Total: about 1,000 to 1,400 lines of non-test code, and about 40 test files.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A warehouse write costs a stated number of bytes or fewer for each added series value | A child process writes networks of 1 M and 10 M values through `NetworkWarehouse.add`, and the test limits the RSS growth for each added value (decision 5) |
| An import of a PyPSA file costs a stated number of bytes or fewer for each added value | A child process imports synthetic `.nc` files of 1 M and 10 M values through `Project.import_network`, and the test limits the RSS growth for each added value (decision 17: no time limit in CI) |
| An import is not slower than on `main` | Each PR records the import time of 10 M values on its branch and on `main` |
| `elec_s` imports below 4 GB on the desktop app | A manual import of `elec_s` by the owner, with the peak RSS recorded on the PR |
| Every number in the model is a float, and `inf` and `nan` are real floats | `tz_ps_models` unit tests on `Parameter`, `find_value`, `objective` and `RunAttribute` |
| A non-finite scalar survives a save | A warehouse contract test saves `p_nom_max=inf` and `p_min_pu=nan` and reads them back |
| NaN and infinity in a series survive a save, a handover and a read | Warehouse contract tests on each backend |
| A version stored before the epic loads unchanged, in all three spellings | A fixture of stored documents with the strings, the bare tokens and `null` |
| The HTTP wire does not change | The existing `tests/steps/api_contract_conformance.py` and the `.feature` scenarios, unchanged |
| Two equal networks are equal, NaN included | `tz_ps_models` unit tests for decision 6 |
