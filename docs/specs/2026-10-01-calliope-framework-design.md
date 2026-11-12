# Calliope as Composer's second framework

Date: 2026-10-01

Owner: @jed72

Builds on #280, the fluent `Network` API, which is complete. Every example uses the API
#280 left behind: `add_component`, `get_component_handle`, `set_timesteps`, `validate()`,
`build_frame` and `objective`. Line references are to `main` at 1d368b3b, except where a
statement names `main` at acbf8d5b (2026-10-11), the tree the decisions were taken on.

The 18 epic decisions, and three more, are under "Decisions". They were taken on behalf
of @jed72 on 2026-10-11 and settled against the build on 2026-10-12. Where the build
differs from the first decision, the decision states what was built.

## Summary

Calliope 0.7.0 joins PyPSA through the three extension points PyPSA already uses: a
framework (`tz_ps_composer.frameworks`), a file loader (`tz_ps_composer.file_loaders`) and
a solver (`tz_ps_runner.solvers`), each discovered by entry point. A modeller can then:

- import a Calliope model from a NetCDF file or a `model.yaml`;
- build or edit a Calliope network from a notebook or over HTTP, with the same calls as a
  PyPSA network;
- check it with `validate()`, solve it with HiGHS, and read the results with
  `build_frame` and `objective`.

A Calliope network is four component types: `Global`, `Node`, `Tech` and `TechNode`. A
value indexed by a dimension that its component does not stand for becomes one attribute
per label, and the name says which dimension each label belongs to, such as
`cost_flow_cap[costs=monetary]`. The model's settings and custom maths live on the
optional `Global` component, so they are versioned with the network and survive an edit.
Every state a network passes through while it is built one component at a time is valid,
so a network can be built over HTTP, where each write saves.

Five changes reach outside the new packages:

1. The Python floor rises from 3.11 to 3.12, because Calliope requires 3.12 and uv locks
   a workspace at the intersection of its members' `requires-python`.
2. The framework-neutral part of `tz_ps_solver_pypsa` moves into a shared package, so a
   second solver does not copy about 290 lines of handover code. The PyPSA reader's
   NetCDF opener moves into a second shared package for the same reason (decision 19).
3. A framework adds its own whole-network checks to `Network.validate()` through
   `Framework.list_network_problems` (decision 11).
4. An attribute family is matched by a pattern the family declares, `PortFamily.pattern`,
   in the model and in the contract (decision 7), so a family member answers its family's
   facts for PyPSA's numbered ports and Calliope's brackets alike.
5. The release manifest leaves the Calliope packages out through a named set,
   `_NOT_RELEASED` (decision 8).

## Goal and scope

**Goal:** a modeller who has a Calliope model can bring it into Composer, change it,
solve it and read the results, without writing any Calliope code, and with the same API
and the same checks as a PyPSA network.

| In | Out, and where it goes |
| --- | --- |
| Framework, reader and solver packages for Calliope 0.7.0 | GenX, which follows and reuses what this epic settles |
| Import from a Calliope NetCDF file and from a `model.yaml` | An HTTP upload route: none exists for PyPSA either |
| `base` (planning) mode, solved with Calliope's HiGHS backend | `operate` and `spores` modes (Deferred work) |
| Model settings and custom maths carried with the network | Time clustering and resampling at import: refused with a clear reason |
| Calliope references and whole-network rules in `validate()` | Scenarios and overrides at import (Deferred work) |
| Two registries in one API contract | A frontend component grid: none exists yet |
| Raising the Python floor to 3.12 | Publishing Calliope in the `tz-ps-composer` wheel (decision 8) |
| Moving the shared solver handover code | PyPSA to Calliope conversion |
| One notebook example run end to end | Generated, typed Calliope component models (decision 13) |

## What exists

| Fact | Where |
| --- | --- |
| A framework registers through the `tz_ps_composer.frameworks` entry point and is discovered on the first registry read. | `libs/tz_ps_pypsa/pyproject.toml:14`; `tz_ps_models/framework.py:38` (`set_discovery`) |
| `Framework.get` raises `UnknownFrameworkError` for a name nothing registers. | `tz_ps_models/framework.py:73-82` |
| A framework supplies `component_types`, `build_component` and `import_network`. `import_network` takes `Any`, so a reader's result is duck-typed. | `tz_ps_models/framework.py:122-140` |
| A file loader is `Callable[[Path \| str], Any]`, found by framework name. `Network.load_network_file` passes its result to `Framework.import_network`. | `tz_ps_ports/file_loader.py:17`; `tz_ps_composer/network.py:128-136` |
| The PyPSA reader reads NetCDF through xarray and does not depend on `pypsa`. The `pypsa-import` extra exists so an upload-only host carries no solver stack. | `libs/tz_ps_reader_pypsa/pyproject.toml:5-7`; `backend/pyproject.toml:31-35` |
| The PyPSA reader returns its own `ReadNetwork` dataclass with a pandas index of snapshots. | `tz_ps_reader_pypsa/_projection.py:35-38` |
| A solver implements `Solver`: `framework`, `is_provisioned()` and `solve(SolveRequest)`. It writes the output handover and raises `SolveError(FailureReason, detail)` for a domain failure. | `tz_ps_ports/solver.py:45-100` |
| `FailureReason` holds `INFEASIBLE`, `TIMED_OUT`, `SOLVER_NOT_PROVISIONED`, `SOLVER_ERROR` and others. | `tz_ps_models/job.py:10-24` |
| The PyPSA solver ignores `params`. | `tz_ps_solver_pypsa/solver.py:86` (`TODO(#39)`) |
| `_duckdb.py`, `_wide_frames.py` and `_output_handover.py` hold 291 lines that never touch PyPSA (46, 134 and 111, at acbf8d5b). `_input_handover.py` (84) and `statics.py` (196) mix the two. | `libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/` |
| `NetworkModel.metadata` holds "network-level values the last solve produced". Every edit calls `clear_results`, which sets it to `{}`. `NOT_RUN` with empty metadata is the "never solved" signal. | `tz_ps_models/network.py:92-95`, `:487-503` |
| `NetworkModel` has no network-level field for inputs other than `timesteps`. | `tz_ps_models/network.py:58-140` |
| Timesteps are stored as strings. A value with `isoformat()` becomes its ISO form; a `numpy.datetime64` falls through to `str()` and gives a different string for the same instant. | `tz_ps_models/network.py:147-215` |
| `SeriesSupport` is `NONE`, `REQUIRED` or `OPTIONAL`. `ComponentType.series_fields` derives series capability from parameter types. | `tz_ps_models/parameter.py:65-74`; `tz_ps_models/component.py:812-820` |
| `ComponentModel.can_hold_series` and `ComponentType.expanded_output_pattern` let a type accept attributes no parameter type names. PyPSA's multi-port `Link` uses both. Decision 11 replaces `expanded_output_pattern` with `PortFamily.pattern`. | `tz_ps_models/component.py:165`, `:788-811`; `backend/CLAUDE.md`, "Multi-port components" |
| `unmapped` holds scalar values the framework declares nothing about. | `tz_ps_models/component.py:108` |
| No framework default is resolved or stored. | `backend/CLAUDE.md`, "Domain model" |
| Component types are matched by lowercased name. `list_component_type_spellings` refuses two spellings that pair up differently, but not two frameworks declaring the same pair. | `tz_ps_composer/component_type_spellings.py:50-68`, `:88-125` |
| The framework description routes are nested under one framework: `GET /frameworks`, `/frameworks/{framework}` and `/frameworks/{framework}/component-types`. Spellings are built per framework, so two frameworks may declare the same type name. | `tz_ps_http/routes.py:1740-1870` at acbf8d5b; `tz_ps_composer/component_type_spellings.py:25` |
| The OpenAPI contract carries no per-type component schemas, so no registry is projected into it. `PortFamily` there describes a family by `name`, `base` and `input`. | `contracts/openapi/core-api.yaml:1240-1263` at acbf8d5b; `docs/specs/2026-10-05-generic-component-bodies-design.md` (#520) |
| A framework declares what a string field names with `ParameterType.references`, a `FieldReference`, and `validate_values` refuses a `required` one that names nothing. | `tz_ps_models/parameter.py:123`; `backend/CLAUDE.md`, "HTTP resources" |
| The PyPSA registry version lives in the `registry` dependency group, with `make registry`, `registry-check` and `registry-narrowing-check`. | `backend/pyproject.toml:43`; `backend/Makefile:43-56` |
| The CI matrix is derived from `requires-python`. | `ci_scripts/python_versions.py`; `.github/workflows/backend.yml:46-75` |
| Import contracts that name only PyPSA packages: "the composer does not know about frameworks", "the runner does not know about frameworks", "tz_ps_http must not import the framework or solver packages", "tz_ps_durable_runner may only depend on …", "a solver must not import the warehouse". | `backend/pyproject.toml:259-310` |
| The objective and solve time go into the solved network's metadata under `OBJECTIVE` and `SOLVE_TIME`. | `tz_ps_models/run_result.py:17-18` |
| The warehouse builds a solved version from the parent version's document. It takes the solved document's metadata, status and timesteps, and only those output parameters whose component the parent holds. A component that only the solve wrote is not kept. | `tz_ps_datawarehouse/adapters/outbound/_solved_document.py:30-65` |
| `NetworkModel.metadata` holds "network-level values a solve produces, such as the objective", as `bool`, `int`, `float` or `str`. A non-finite float other than the objective is written as `null` and the version then fails to read. | `backend/CLAUDE.md`, "Domain model"; `tz_ps_models/network.py:97-107`; `docs/specs/2026-09-28-network-results-frame-design.md` |

After #280:

- `validate()` reports unresolved references, series-length errors and value-kind errors
  in one error, and `save` and `solve` call it (#437).
- The HTTP API answers an unresolved reference with 422 `invalid-network-values`.
- Building or importing a network on an unregistered framework raises
  `UnknownFrameworkError`; loading a saved one does not (#438).
- A pandas `Series` is accepted as a time series, and its length and index are checked
  against the network's timesteps where it is set (#436).
- The keyword form of `add_component` refuses a mapping. Curves go through
  `set_curve` (#435).

#437 finds a reference through `ParameterType.references` (a `FieldReference`), which
Calliope declares through the same field.

Over HTTP:

| Fact | Where |
| --- | --- |
| `POST /projects/{project}/networks` saves an empty network at version 1. | `tz_ps_http/routes.py:279` at acbf8d5b |
| `POST /projects/{project}/networks/{name}/components/{type}` adds one component and saves a new version per request. | `tz_ps_http/routes.py` |
| `PATCH …/components/{type}/{name}` changes or renames a component with a JSON Merge Patch, and `DELETE` removes one. | `tz_ps_http/routes.py:1223`, `:1281` at acbf8d5b; `backend/CLAUDE.md`, "HTTP resources" |
| `POST …/components:batch` applies several creates, updates and deletes as one version, checked once at the end. | `tz_ps_http/routes.py:1412` at acbf8d5b |

`save` calls `validate()`, so every state a network passes through while a client builds
it one request at a time must pass `validate()`. A batch is checked only at its end
state, but a design that needs a batch would refuse every client that writes one component
per request, so no Calliope rule relies on it.

## What the spike established

The spike ran on 29 September and was run again on 1 October, with Python 3.12.3,
`calliope==0.7.0`, `pypsa==1.3.0`, pandas 3.0.6, numpy 2.5.3 and xarray 2026.9.0. The
script is the epic's first comment.

| Question | Answer |
| --- | --- |
| Do Calliope and PyPSA install together? | Yes, with Composer's pandas 3 pin. Calliope adds Pyomo, `highspy`, `ipdb` and `ipykernel` as runtime dependencies. |
| Python | Calliope 0.7.0 requires 3.12 or later. It was released on 1 September 2026. |
| Where the registry comes from | `calliope/math/base.yaml`: 52 parameters, 17 lookups, 11 variables, 11 global expressions, 8 post-processed outputs, 29 constraints and 14 checks. No parameter declares its dimensions. |
| Which parameters vary over time | 26 parameters carry a `resample_method`, including `lifetime` and `distance`. Three lookups carry one too: `latitude`, `longitude` and `lookup_cluster_last_timestep`. |
| Lookups | Each declares a `dtype`. `base_tech` is a string, one of `demand`, `supply`, `conversion`, `storage` and `transmission`. `carrier_in` is a boolean with `pivot_values_to_dim: carriers`. |
| How inputs are stored | An xarray Dataset. A value sits at the index it was set at. Once one node overrides a tech-level value, Calliope stores the whole parameter over `(nodes, techs)`. |
| Transmission | One tech per link, with `link_from` and `link_to`. Calliope refuses node-indexed input data for it, but reports its outputs per node. |
| Construction | `calliope.read_dict(definition, data_table_dfs=...)` is public and takes in-memory DataFrames. |
| What a model is | Inputs, settings and maths. `urban_scale` rebuilt from its inputs alone solves to 985.94 instead of 842.34. |
| Round trip | Inputs to components to a definition to inputs: no differences on `national_scale` (5 nodes, 8 techs, 15 active tech-node pairs, 120 timesteps) or `urban_scale` (4, 12, 26, 48), once both sides are broadcast over active pairs. 8 and 10 of those pairs belong to transmission techs. |
| Solve | The HiGHS backend reports `optimal`, with objectives 277,048.48 and 842.34. Build and solve take about 4 s each on the re-run machine. |
| Settings | `mode`, `extra_math` and `math_paths` are `init` settings; `backend`, `ensure_feasibility` and `objective` are `build` settings. The default backend is Pyomo and the default solver is `cbc`. |

The spike also shows three things the implementation must handle:

- **Lifting turns booleans into floats.** Calliope stores `carrier_in` as `bool`, but the
  prototype writes `carrier_in[power]: 1.0`, because `.where(active)` converts it.
- **Import writes every value out.** Every tech gets `carrier_in[x]` and `carrier_out[x]`
  for every carrier, and values such as `storage_cap_max: inf` that Calliope filled in.
- **The prototype's timesteps are `numpy.datetime64` text,** which Composer would store
  differently from a pandas `DatetimeIndex`.
- **One parameter has different dimensions in different models.** `flow_cap_max` is
  indexed by `techs` in `national_scale` and by `(techs, carriers)` in `urban_scale`,
  where the prototype writes `flow_cap_max[heat]`. The registry cannot say which
  dimensions a value has.

Two checks run on 1 October with Calliope 0.7.0 bear on the design:

- **Custom maths can change a default.** Calliope's maths schema gives every parameter a
  `default` (`calliope/schemas/math_schema.py:78-82`), and `urban_scale`'s
  `additional_math.yaml` declares `heat_to_power_ratio` with a default of 1. A small model
  whose custom maths sets `flow_out_eff`'s default to 0.25 solves to 960.0 with an
  explicit `flow_out_eff: 1.0` on its generator, and to 3840.0 with that value removed.
  1.0 is the base default, so removing values equal to the base default changes the
  answer.
- **Custom maths is a set of named files applied in order.** Calliope registers each file
  by name in `math_paths`, applies `base`, then the mode's maths, then the names in
  `extra_math` in order, each overwriting the last, and a name equal to a built-in file
  replaces that file (`calliope/preprocess/model_math.py:29-99`). Two custom files that
  set `flow_out_eff`'s default to 0.25 and to 0.5 give objectives of 3840.0 and 1920.0
  depending on which is applied last.
- **A NetCDF file keeps the named maths.** `urban_scale` written with `to_netcdf` and read
  back with `read_netcdf` still has `extra_math: [additional_math]` and the named files
  `base`, `milp`, `operate`, `spores`, `storage_inter_cluster` and `additional_math`.
- **Calliope's only network-level outputs are the objective and
  `total_levelised_cost`,** which is indexed by `(carriers, costs)`, in `base.yaml` and in
  the results of both examples.
- **Calliope names solver statuses by backend.** The HiGHS backend lowercases
  `modelStatusToString` and the Gurobi backend lowercases the `GRB.Status` name
  (`calliope/backend/highs_backend_model.py`, `gurobi_backend_model.py`).

## Why this is not trivial

- **A parameter is indexed, not owned.** PyPSA gives each value to one component.
  Calliope indexes a value over any of nodes, techs, carriers, costs and timesteps, and
  the maths decides what applies. The component shape and attribute naming are therefore
  decisions, not translations.
- **The model is more than its inputs.** Settings and custom maths change what is solved.
  The obvious home, network metadata, is wiped by every edit
  (`tz_ps_models/network.py:487-503`).
- **#280's checks do not know Calliope's rules.** A reference is declared per field, but
  a rule over several components, such as one `TechNode` per tech and node pair, has no
  place in `validate()` until a framework can add its own problems.
- **A family member is matched by number only.** `ComponentType.find_reference` and
  `expanded_output_pattern` recognise PyPSA's `bus2` and `p2`, and nothing recognises
  `cost_flow_cap[costs=monetary]`, so its kind would never be checked.
- **A network built over HTTP is saved, and so validated, after every component.** A
  rule that needs two components to exist together, such as a transmission link and its
  two endpoint components that each refer to the other, can never be met one write at a
  time.
- **A label alone does not say which dimension it belongs to.** Custom maths can add
  parameters and dimensions the registry does not know, so a name such as
  `heat_to_power_ratio[x]` cannot be read back unless the name itself says what `x` is.
- **#436's index check depends on timestep spelling.** A reader that hands over
  `numpy.datetime64` values makes every pandas `Series` a notebook user passes fail the
  check.
- **One Calliope member raises the whole workspace to Python 3.12.**
- **Each new member costs about eight shared-file edits:** a layer, `root_packages`,
  coverage, `mypy_path`, a uv source, the import contracts that list every framework,
  the release manifest and `scripts/serve.sh`.

## Design

### Packages and layers

```mermaid
flowchart TB
  subgraph above["composer, http (unchanged; name no framework)"]
    C[tz_ps_composer<br/>discovers by entry point]
  end
  subgraph plugins["siblings: none imports another"]
    SP[tz_ps_solver_pypsa]
    RP[tz_ps_reader_pypsa]
    SC[tz_ps_solver_calliope<br/>runs calliope]
    RC[tz_ps_reader_calliope<br/>reads .nc; .yaml with calliope]
    RN[tz_ps_runner]
  end
  subgraph frameworks["siblings"]
    FP[tz_ps_pypsa]
    FC[tz_ps_calliope<br/>registry, 4 types, both mappings<br/>no calliope, no xarray]
    SS[tz_ps_solver_support<br/>handover read and write]
    RS[tz_ps_reader_support<br/>NetCDF opener]
    DW[tz_ps_datawarehouse]
  end
  C -. tz_ps_composer.frameworks .-> FC
  C -. tz_ps_composer.file_loaders .-> RC
  RN -. tz_ps_runner.solvers .-> SC
  SC --> FC
  SC --> SS
  SP --> SS
  SP --> FP
  RC --> FC
  RC --> RS
  RP --> RS
```

- **`tz_ps_calliope`** owns the registry artefact, the four component types, the rules
  of "Rules the framework enforces", the reference declarations, and both directions of
  the mapping:
  - `import_network(read)`: a `ReadModel` to a `NetworkModel`;
  - `build_model_definition(network)`: a `NetworkModel` to a Calliope definition dict and
    its DataFrames.

  It imports neither `calliope` nor `xarray`, as `tz_ps_pypsa` imports no `pypsa`. It
  defines `ReadModel`, so the reader depends on it and not the other way round.
- **`tz_ps_reader_calliope`** turns a file into a `ReadModel`. A NetCDF file is read with
  xarray and needs no Calliope (decision 6). A `model.yaml` is read with
  `calliope.read_yaml`, imported only on that path, because only Calliope resolves its
  templates, imports and data tables.
- **`tz_ps_solver_calliope`** reads the handover, calls `build_model_definition`, then
  `calliope.read_dict`, `build(backend=...)` and `solve()`, and writes the results.
- **`tz_ps_solver_support`** is the code both solvers share: reading the handover
  document and stripping its series entries, opening a DuckDB connection over a
  handover, reading wide frames, writing solved frames, assembling the output
  document from values the solver has already read out of its own solution, and
  discarding the output handover when its write fails.
- **`tz_ps_reader_support`** holds the NetCDF opener both readers share: it refuses a URL
  or a directory, opens the file with xarray and maps errors to `LoadFailureReason`. It
  is `tz_ps_reader_pypsa/_opening.py`, moved (decision 19), with a keyword-only `group`
  for Calliope's NetCDF groups. Its public names are `open_dataset`,
  `validate_path_is_openable` and `as_load_failure`; the URL test is private.

Registry loading, vocabularies, generators, narrowing checks, the multi-port class
behaviour and solver status mapping stay in each framework's own packages, because the
two frameworks share no vocabulary there (decision 19).

Each new package needs:

- a slot in the "packages are layered" contract, as the diagram shows;
- entries in `root_packages`, `[tool.coverage.run] source` and `mypy_path`.
  `tests/test_import_contracts.py` reads the members from `libs/*/pyproject.toml` and
  fails when one is missing from these lists or from the two storage adapter contracts;
- a line in each contract that names the PyPSA packages today ("the composer does not
  know about frameworks", "the runner does not know about frameworks", "tz_ps_http must
  not import the framework or solver packages", and the `tz_ps_durable_runner` contract).
  A test in `tests/test_import_contracts.py` checks that every package declaring a
  framework, file loader or solver entry point is in each of these lists;
- for a framework package, an extra in `scripts/serve.sh`, because
  `test_every_framework_package_is_installed_by_the_deployment` fails otherwise.

`tz_ps_solver_calliope` and `tz_ps_solver_support` join "a solver must not import the
warehouse". A new contract forbids `calliope` and `xarray` in `tz_ps_calliope`, and a
second keeps every framework package out of the two support packages.

The three Calliope packages are left out of the published wheel: the release manifest
generator's `_DEV_ONLY` set becomes `_NOT_RELEASED` and names them beside
`tz-ps-testing`, and `tests/test_release_manifest.py` reads that set rather than naming
`tz_ps_testing` (decision 8). The two support packages are released, because the PyPSA
packages depend on them.

New extras in `backend/pyproject.toml`, mirroring PyPSA's:

- `calliope = ["tz-ps-calliope", "tz-ps-reader-calliope", "tz-ps-solver-calliope"]`;
- `calliope-import = ["tz-ps-calliope", "tz-ps-reader-calliope"]`, which carries no
  Calliope and reads NetCDF only;
- `tz-ps-reader-calliope[yaml]`, which adds `calliope` for `model.yaml`.

### Import

```text
model.yaml or .nc
  -> tz_ps_reader_calliope.load_calliope_model(path)
       .nc    xarray.open_dataset              no calliope
       .yaml  calliope.read_yaml(path).inputs  calliope imported here only
  -> ReadModel(name, timesteps: pandas.DatetimeIndex,
               inputs: {name: pandas.Series over its dims},
               settings: {key: scalar}, maths: str | None)
  -> CalliopeFramework.import_network(read)    placement, lifting, naming, settings
  -> NetworkModel                              Global, Node, Tech, TechNode
```

`Network.load_network_file("calliope", path)` works unchanged: it finds the loader by
entry point and hands its result to the framework. On a host without the Calliope
extras it raises `ImportError` naming the extra, as it does for PyPSA, because the
reader is looked up before the framework.

A loader refuses with `NetworkLoadError`, naming the cause, and warns about two cases
it can carry over:

- a path that is neither `.nc` nor `.yaml`/`.yml`;
- a `model.yaml` on a host without the `yaml` extra, naming the extra;
- a model with `resample` or `time_cluster` set, or a `mode` other than `base`;
- a time-varying parameter declared only by custom maths (decision 9);
- a label that contains `[`, `]`, `,`, `=` or whitespace ("Indexed attributes");
- a transmission tech's value, or a Tech-only input such as `carrier_in`, that differs
  between the tech's active nodes, because Composer stores it once, on the `Tech`.

The two warnings are logged as network file warnings (`NetworkFileWarning`):

- a `calliope_version` other than the pinned one imports, with a warning at
  `Global.global.calliope_version` naming both versions;
- an input that neither Calliope nor the model's custom maths declares goes into
  `unmapped` as a custom input does, with a warning at the component and attribute that
  hold it. One that varies over timesteps cannot go there, so it is left out with a
  `value_left_out` warning.

The reader checks the last rule through
`tz_ps_calliope.import_network.list_tech_level_conflicts`, which places values with the
same code as `import_network`, so the two cannot disagree. The reader raises
`NetworkLoadError(UNREADABLE_CONTENT)` naming each tech and attribute. `import_network`
raises `ValueError` for the same case, which only a `ReadModel` built by hand can reach.

### Solve

```text
input handover (JSON document + parquet series)
  -> tz_ps_solver_support: read the document, read wide frames
  -> tz_ps_calliope.build_model_definition(network) -> (definition, data_table_dfs)
  -> calliope.read_dict(definition, data_table_dfs=...)
  -> model.build(backend=params.backend or "highs") -> model.solve()
  -> model.runtime.termination_condition, normalised across backends
       optimal                          -> outputs placed on components (Placement)
       infeasible, or infeasible
         or unbounded                   -> SolveError(INFEASIBLE)
       a time limit                     -> SolveError(TIMED_OUT)
       anything else                    -> SolveError(SOLVER_ERROR, Calliope's message)
  -> tz_ps_solver_support: write the output document and the solved frames
```

`build_model_definition` returns a definition and its tables in the shape
`calliope.read_dict` takes, so the framework and the solver agree on one contract:

- **Definition.** A dict with `config.init` (the `Global` settings that are `init`
  settings, and `calliope_version`), `config.build` (`ensure_feasibility`, `objective`),
  `techs` (each tech's `base_tech`, carrier lists, `link_from` and `link_to`), `nodes`
  (each node's non-transmission techs), and `data_tables`, one entry per DataFrame below.
  The maths follows "Custom maths": one file per entry that has content, registered in
  `config.init.math_paths` by a relative path, and the applied names in
  `config.init.extra_math`, in order. `build_model_definition` writes no file: it returns
  each file's content, and the solver writes them into a temporary directory and passes
  that directory itself as `read_dict`'s `definition_path`. Calliope takes the parent of a
  definition path only when the path names an existing file, so a `<dir>/model.yaml` that
  was never written would resolve `math_paths` beneath `model.yaml` and fail.
- **Inheritance.** Resolved before any table is built, as "Lifting values back to the
  tech" sets out, so no two tables set the same value.
- **Constant tables.** One per set of dimensions. The index levels are those dimensions
  followed by `inputs`, which holds the parameter name, and the one column is `value`.
  Calliope requires the `inputs` level by name; a table without it is refused ("The
  `inputs` dimension must exist", checked on 1 October).
- **Series tables.** One per set of dimensions. The index is a `DatetimeIndex` parsed from
  `network.timesteps`, and the columns are a `MultiIndex` over those dimensions followed
  by `inputs`.

A network with no `Global` gives Calliope's default for every setting.

An output with no node or tech index goes into the solved network's `metadata`, beside
the objective, under its bracketed name, such as
`total_levelised_cost[carriers=power,costs=monetary]` (decision 17). That is what
`metadata` is for, the warehouse already carries it into the solved version
(`_solved_document.py:43`), and an edit clears it with the other results. No component is
added by a solve, so the warehouse keeps every output it is given. A non-finite value is
written as its `ExtendedFloat` sentinel, because a float `inf` or `nan` in `metadata`
would be stored as `null` and the version would fail to read.

The runner, the durable adapter, the warehouse and the results endpoint do not change. A
retried attempt is given the same output handover and rewrites it, as for PyPSA.

`save` and `solve` call `validate()` before a run is submitted (#437), so a network that
breaks a Calliope rule never reaches the solver. The solver checks the same rules again
before `read_dict`, by calling `tz_ps_calliope.rules.list_network_problems`, because a
handover written by another client has not been through `Network.validate()`.

### Component types

| Type | `url_token` | One per | Holds |
| --- | --- | --- | --- |
| `Global` | `globals` | network, at most one, named `global` | Values with no node or tech index (`bigM`, `objective_cost_weights[costs=monetary]`), series over timesteps alone (`timestep_weights`), the model settings and the custom maths. A network without one takes Calliope's default for every setting (decision 16) |
| `Node` | `nodes` | Calliope node | `latitude`, `longitude`, node-level values and node outputs (`unmet_demand[carriers=power]`) |
| `Tech` | `techs` | Calliope tech, transmission links included | `base_tech`, `carrier_in[carriers=..]`, `carrier_out[carriers=..]`, `carrier_export[carriers=..]`, `link_from`, `link_to`, every value set at tech level, and a transmission link's per-node outputs |
| `TechNode` | `tech_nodes` | non-transmission tech active at a node | `tech`, `node`, values set for that node, series, and per-node outputs. Named `{tech}@{node}`, such as `ccgt@region1` |

A transmission tech has no `TechNode` (decision 15). Its endpoints are its `link_from` and
`link_to`, and Calliope refuses node-indexed inputs for it, so a `TechNode` would hold
nothing but outputs. Its per-node outputs go on the `Tech`, with the node in the name
("Placement").

The type is not split by `base_tech` (decision 2). Calliope's schema does not partition
parameters by base tech; the maths decides what applies through `where` clauses.

None of these names collides with a PyPSA type or URL token, compared lowercased. PyPSA's
nearest are `GlobalConstraint` (`global_constraints`) and `Line` (`lines`).

### Placement

Each input goes to a type by which of `nodes` and `techs` index it:

| Index includes | Type |
| --- | --- |
| neither | `Global` |
| `nodes` only | `Node` |
| `techs` only | `Tech` |
| both, for a non-transmission tech | `TechNode` |
| both, for a transmission tech | `Tech`, with `nodes` in the name (outputs only) |

`timesteps` makes the value a series on that component. Every other dimension the
component does not stand for becomes part of the attribute name ("Indexed attributes").
Outputs follow the same table:

- `flow_cap` over `(nodes, techs, carriers)` becomes `flow_cap[carriers=power]` on each
  `TechNode`, and `flow_cap[carriers=power,nodes=region1]` on a transmission `Tech`;
- `systemwide_levelised_cost` over `(techs, carriers, costs)` becomes
  `systemwide_levelised_cost[carriers=power,costs=monetary]` on each `Tech`;
- an output with no node or tech index goes into the network's `metadata`, as the
  objective does, under its bracketed name ("Solve"). It never goes on `Global`, which
  may not exist.

### Lifting values back to the tech

Calliope copies a tech-level value to every node once any node overrides it. Import puts
a `(nodes, techs)` value back on the `Tech` when it is present and equal at every node
where the tech is active. Otherwise the value stays on each `TechNode`. A value that is
unset at an active node is not agreement, because that node kept the default.

Equal means exactly equal, with no tolerance: two finite numbers compare with `==`, and
two non-finite values agree when they are the same `ExtendedFloat` sentinel. A tolerance
would merge values a modeller set differently on purpose. A tech active at two nodes with
`100.0` at one and nothing at the other is not lifted, and `100.0` stays on that one
`TechNode`.

Lifting matters for two reasons:

- Transmission cannot be rebuilt without it, because Calliope refuses node-indexed input
  data for a transmission tech.
- A modeller who edits a tech's value expects every node to follow. Without lifting, the
  nodes hold copies and the edit reaches none of them.

Export resolves inheritance itself and never relies on Calliope to do it. Calliope
loads data tables one after another, and a later table overwrites an earlier one where
both set a value (`calliope/preprocess/model_data.py:134-185`). Checked on 1 October with
a tech-level table setting `flow_cap_max` to 100 and a node-level table setting it to 50
at one of two nodes:

| What is exported | `region1` | `region2` |
| --- | --- | --- |
| Tech table, then node table | 50 | 100 |
| Node table, then tech table | 100 | 100 |
| Tech value in the definition, node value in a table | 100 | 100 |

So table order, and the split between definition and tables, can silently undo a node
override.

Two attributes of one family can also address the same Calliope value. With
`flow_cap_max = 100` on a `Tech` and `flow_cap_max[carriers=power] = 50` on one of its
`TechNode`s, Calliope broadcasts the unindexed value over carriers, and the result
depends on order again (checked on 1 October):

| What is exported | `region1`, `power` | `region2`, `power` |
| --- | --- | --- |
| Tech table, then node table | 50 | 100 |
| Node table, then tech table | 100 | 100 |

Two attributes that name the same dimensions with different labels do not collide:
`flow_cap_max[carriers=power] = 100` on the `Tech` and `flow_cap_max[carriers=heat] = 50`
on a `TechNode` give the same inputs in either order.

So rule R9 makes each tech use one set of named dimensions per family, across its
`Tech` and all its `TechNode`s (decision 18). The mixed case above is refused by
`validate()`, naming both attributes. Calliope stores each parameter over one set of
dimensions, so an import never produces a mixed tech; only an edit can. Different techs
may use different sets, because their values never share a coordinate.

The same happens between placement levels. Calliope broadcasts a `Global` value over
every tech and node, and a `Node` value over every tech at that node. Checked on 1
October, with `flow_cap_max` placed at two levels:

| Placement | First table, then second | Second table, then first |
| --- | --- | --- |
| `Global` 100, `Tech` 50 | 50 | 100 |
| `Node` 70 at `region1`, `Tech` 50 | 50, 50 | 70, 50 |

So rule R10 places each family at one level across the network: on `Global`, on
`Node`s, or on `Tech`s and their `TechNode`s (decision 18). The only inheritance the
export resolves is from a `Tech` to its `TechNode`s. A placement table drawn from
Calliope's dimensions puts each imported family at exactly one level, so an import never
breaks R10; only an edit can.

With R9 and R10 in place, an attribute name is one family at one set of labels on one
level, and the export rule works attribute by attribute. For each tech and each
attribute:

- **No `TechNode` of the tech holds the attribute:** export the `Tech` value once, at
  tech level.
- **Any `TechNode` of the tech holds it:** export one node-level value for every node
  where the tech is active, taking the `TechNode`'s value where it has one and the
  `Tech`'s value otherwise. Export no tech-level value for that attribute of that tech.
  A node where neither holds a value is left out, so it keeps the default.

Every exported value then sits at exactly one level, no two tables set the same
Calliope coordinate, and the result does not depend on table order. A transmission
tech has no `TechNode`s, so its values are always tech-level, which is all Calliope
accepts for it. Settings that are not data (`base_tech`, carrier flags, `link_from`,
`link_to`) go in the definition, and no table sets them.

The round trip is equal in meaning, not in layout: `national_scale`'s `flow_cap_max`
comes back over `(techs)` rather than `(nodes, techs)`. The acceptance test compares
values after broadcasting both sides over active pairs.

Lifting must keep each value's kind. A boolean lookup comes back as a boolean, not as
`1.0` or `0.0`.

### Indexed attributes

An input or output indexed by a dimension its component does not stand for becomes one
attribute per combination of labels. The name says which dimension each label belongs
to (decision 3):

```text
<family>[<dimension>=<label>,<dimension>=<label>]

cost_flow_cap[costs=monetary]
flow_out[carriers=power]
cost_investment_flow_cap[carriers=power,costs=monetary]
flow_cap[carriers=power,nodes=region1]        a transmission Tech's per-node output
```

The name carries everything export needs. Nothing is looked up in the registry, in a
catalogue of carriers or cost classes, or in what the reader saw, so a network exported
after a save and a load gives the same Calliope definition as one exported straight
after import. It also works for a parameter or a dimension that only custom maths
declares, and a carrier may share a name with a cost class.

- **Order.** Dimensions are written in the order of Calliope's `dimensions` table in
  `base.yaml` (`carriers`, `costs`, `nodes`, `techs`, `timesteps`, `clusters`,
  `datesteps`), then any other dimension, in alphabetical order. A write that names the
  same dimensions in another order is refused, naming the canonical spelling, so one
  value has one name. A component cannot reach `Global` or its network, so the order is
  checked on the name alone: every dimension that is not a base dimension counts as
  custom. Whether a custom dimension is declared by the network's custom maths is a
  whole-network question, checked by `validate()` (rule R8).
- **Grammar.** `tz_ps_calliope` parses every bracketed name with one function, to this
  grammar, and refuses anything else, naming the attribute:

  ```text
  attribute := family "[" pair ( "," pair )* "]"
  pair      := dimension "=" label
  dimension := Calliope's AttrStr: ^[^_^\d][\w]*$
  label     := one or more characters, none of them "[", "]", ",", "=" or whitespace
  ```

  - Each dimension appears at most once in a name, so
    `cost_flow_cap[costs=monetary,costs=carbon]` is refused rather than read as one label.
  - Empty brackets, an empty dimension and an empty label are refused: `flow_out[]`,
    `flow_out[=power]`, `flow_out[carriers=]`.
  - There is no escaping.
- **Labels Calliope accepts and Composer refuses.** Calliope 0.7.0 accepts a carrier named
  `power-hv`, `power.hv`, `2power` or `power,hv` (checked on 1 October). Composer accepts
  the first three and refuses the last at import, naming the label. Tech and node names
  are Calliope `AttrStr`s (`calliope/schemas/dimension_data_schema.py`), so they contain no
  `@` and `{tech}@{node}` is unambiguous.
- **Which dimensions may be named.** Any dimension except `timesteps`, which makes a
  series, and the dimensions the component stands for (`nodes` on `Node` and `TechNode`,
  `techs` on `Tech` and `TechNode`). `nodes` is named on a `Tech` only for a transmission
  tech's outputs (rule R7).
- **Brackets, not dots,** because the frontend's data grid reads a dot in a field name as
  a nested path.
- **Carrier flags.** `carrier_in`, `carrier_out` and `carrier_export` follow the same rule
  as booleans, so `carrier_out[carriers=power] = true`. No list-valued attribute is
  needed, which matters because a component attribute holds scalars.
- **Families.** The registry declares the family (`cost_flow_cap`), not each member, as
  PyPSA's registry declares `efficiency` for `efficiency2`. Each bracket-capable
  parameter or output is a `PortFamily` whose `base` is the unbracketed name and whose
  `pattern` matches its members (decision 7). Each type follows the multi-port pattern in
  `backend/CLAUDE.md`: `extra="allow"`, a validator that refuses a bracketed name outside
  a declared family, and `can_hold_series` folding a bracketed name onto its family. What
  a member is (its kind, whether it is an output, what it references) is answered by
  `ComponentType.find_parameter_type`, the family lookup in `tz_ps_models`
  (decision 11), so no Calliope code repeats it.

A bracketed name is not a Python identifier. From Python it is written through mapping
unpacking, which needs no suppression under mypy strict:

```python
net.add_component("Tech", "ccgt", base_tech="supply", **{"cost_flow_cap[costs=monetary]": 750.0})
net.get_component_handle("Tech", "ccgt").set(**{"cost_flow_cap[costs=monetary]": 800.0})
net.get_component_handle("Tech", "ccgt").find_value("cost_flow_cap[costs=monetary]")
```

### Series capability

A parameter is `SeriesSupport.OPTIONAL` when it has a `resample_method` and its name
appears as a whole word in at least one entry of a built-in maths file whose `foreach`
holds `timesteps`. The scan reads variables, constraints, global expressions, objectives
and postprocessed entries, and skips their `title`, `description` and `unit`, so prose
that names a parameter does not make it a series. Every other parameter and every lookup
is `SeriesSupport.NONE`, including the three lookups that carry a `resample_method`.
Outputs over `timesteps` are output series.

Of the 26 parameters in Calliope 0.7.0 with a `resample_method`, 22 are series. The
other four (`available_area`, `lifetime`, `source_cap_max` and `source_cap_min`) appear
only in expressions with no `timesteps`. The registry generator applies the rule, so a
version bump that reads a parameter over time for the first time widens it, which the
narrowing check allows.

### Values at import

- **Kinds.** A parameter is a number. A lookup has its declared `dtype`: a string, a
  boolean, a number or a datetime. A non-finite number is stored as its `ExtendedFloat`
  sentinel, as for PyPSA.
- **Explicit values are kept.** Import stores every value Calliope's inputs hold, after
  lifting, including one equal to the base registry default (decision 12). Custom maths
  can change a parameter's default, so a value equal to the base default can still
  matter: removing an explicit `flow_out_eff: 1.0` under custom maths that sets the
  default to 0.25 changes the objective from 960.0 to 3840.0 ("What the spike
  established"). This stores values, not defaults, so it keeps to "No framework default
  is resolved or stored" (`backend/CLAUDE.md`, "Domain model"). The cost is wide records,
  such as `carrier_in[carriers=gas] = false` on every tech that does not take gas.
- **Time zones.** Calliope stores timesteps as `datetime64`, which carries no time zone,
  so a Calliope file gives a naive index. If a hand-made file decodes to an aware index,
  the reader converts it to UTC and drops the zone, so stored timesteps never carry an
  offset.
- **Timesteps.** The reader hands over a pandas `DatetimeIndex`, so Composer stores each
  timestep as `Timestamp.isoformat()`, as for PyPSA. A pandas `Series` a notebook user
  builds on the same dates then passes #436's index check. `timestep_resolution` is
  derived by Calliope and not stored. `timestep_weights` is stored on `Global` only when
  some weight is not 1.

### What is not a parameter

- `name` and `color` on a tech are free text that Calliope carries but its maths never
  reads, and `name` would collide with the component's own name. They go into
  `unmapped` and are written back on export.
- A parameter declared only by a model's custom maths (`heat_to_power_ratio` in
  `urban_scale`) goes into `unmapped` on the component its index places it on.
  `unmapped` holds scalars, so a custom parameter that varies over time is refused at
  import (decision 9). An input that nothing declares is placed the same way and imports
  with a warning.

### Model settings and maths

A run must not be able to change the model, so every Calliope 0.7.0 setting goes one of
four ways:

| Where | Keys | Why |
| --- | --- | --- |
| Declared attributes on `Global` | `mode`, `ensure_feasibility`, `objective`, and `math`, which replaces Calliope's `extra_math` and `math_paths` ("Custom maths") | Each changes what is solved, so it is versioned with the network and survives an edit |
| Run `params` | `backend`, `solver`, `solver_io`, `solver_options`, `zero_threshold`, `shadow_prices`, `postprocessing_active` | How to solve, or what to report, not what is solved. `solver_options` names only options on an allow list of HiGHS options, because several HiGHS options write files on the solving host |
| Applied at import, then dropped | `name` (becomes the network name), `subset`, `retain_inactive`, `broadcast_input_data`, `date_format`, `datetime_format`, `distance_unit`, `pre_validate_math_strings`, `calliope_version` (checked against the pin) | The inputs already hold their effect. `distance_unit`, for example, has already turned coordinates into the stored `distance` values |
| Refused or ignored | `resample`, `time_cluster`, and a `mode` other than `base`, are refused at import. `operate` and `spores` settings wait for those modes. `save_logs` is ignored, because it names a path on the host | |

The four `Global` settings are declared in the registry artefact as Composer-owned
entries, marked as settings rather than Calliope parameters, so the framework description
routes and `build_frame` show them. The solver reads them from `Global`.

`NetworkModel.metadata` is not used (decision 4). It holds what a solve produced, and
`clear_results` empties it on every edit (`tz_ps_models/network.py:487-503`), so custom
maths kept there would be lost on the first component change.

### Custom maths

`Global.math` is one YAML document: an ordered mapping from a maths name to that file's
content. It is the only place custom maths is held, and the same shape is stored,
validated, imported and exported.

Each entry's content is stored as it is given. Content imported from a file is already
nested, because both readers take the maths Calliope loaded, and Calliope's `AttrDict`
expands a dotted key (`postprocessed.total_levelised_cost.foreach: [...]`) into the
nested path when it loads a file. A write stores dotted keys as written. Expanding them
on write, and refusing an entry that sets one path both dotted and nested, are not built;
they belong with R8's effective-maths merge (decision 20).

```yaml
additional_math:          # a custom file, applied after base and the mode
  parameters:
    heat_to_power_ratio: {default: 1}
  constraints: {...}
milp: null                # a built-in file, applied by name
base:                     # a replacement for the built-in base maths
  ...
```

Each entry's name is a Calliope `AttrStr`. Its value is either a mapping, the file's
content, or `null`. The built-in names are those of the pinned version's
`calliope/math/*.yaml`: `base`, `operate`, `milp`, `spores` and
`storage_inter_cluster`.

| Entry | Meaning | Export |
| --- | --- | --- |
| A new name with content | A custom file | A temporary file, in `math_paths`, and its name in `extra_math` |
| A built-in name with `null` | Apply that built-in file | Its name in `extra_math` |
| A built-in name with content | Replace that built-in file | A temporary file, in `math_paths` under the built-in name. Its name is also in `extra_math` unless it is `base` or the network's mode, which Calliope applies first anyway |
| A new name with `null` | Refused by R8 | |

`extra_math` lists the names in the mapping's order, so the last entry wins where two
set the same thing, as in Calliope. The registry artefact records a hash of each
built-in file's parsed content, so `tz_ps_calliope` can tell a replacement from a copy
without Calliope.

`tz_ps_calliope.math_yaml` holds the one YAML loader and the hash. `load_calliope_yaml`
replaces PyYAML's YAML 1.1 bool, int and float resolvers with YAML 1.2 ones, as Calliope
reads its maths with ruamel.yaml: `1e6` is a float, `on` is a string and `012` is 12.
`hash_math_content` hashes the canonical JSON of the content after expanding dotted keys
as `AttrDict.set_key` does, with a non-finite float as its sentinel. The built-in
`operate.yaml` holds dotted keys (`flow_cap.active: false`) and a NetCDF file holds them
expanded, so a file that applies `operate` unchanged is stored as `operate: null`.

Import builds the mapping from what the file holds:

- **`model.yaml`:** the names in `config.init.extra_math`, in order, each with the
  content of its `math_paths` file, or `null` for a built-in it does not replace; then a
  replacement for `base` or the mode, if `math_paths` names one. A `math_paths` entry
  that is neither applied nor a replacement for `base` or the mode changes nothing, and
  is dropped.
- **NetCDF:** the same, from the named files and the `extra_math` order the file keeps
  ("What the spike established"). A built-in file whose content matches the pinned one
  is not a replacement, so it is stored as `null` if applied and not stored otherwise.

### Run parameters

The solver accepts only the `params` keys above. An unknown key fails the run with
`SolveError(SOLVER_ERROR)` naming the key, so a typo is not silently ignored (decision 10).
`backend` defaults to `highs`. `pyomo` and `gurobi` are accepted; Gurobi needs a licence
the host provides.

`solver_options` must be a mapping, and each of its keys must be in
`tz_ps_solver_calliope.parameters.ACCEPTED_SOLVER_OPTIONS`, 14 HiGHS option names: the
time limit and MIP gaps, the algorithm choices, the tolerances, threads and the random
seed. Any other option fails the run in the same way. It is an allow list because twelve
HiGHS options read or write files on the solving host, such as `log_file` and
`write_model_file`, and a deny list would admit any such option a later HiGHS adds. The
list applies whichever backend is chosen, so another solver's option names are refused
until run parameters can choose the solver (#39).

### References and whole-network checks

`tz_ps_calliope` declares these references, which `validate()` checks through #437's
reference check (decision 11):

| Component | Attribute | Refers to |
| --- | --- | --- |
| `TechNode` | `tech` | `Tech` |
| `TechNode` | `node` | `Node` |
| `Tech` | `link_from` | `Node` |
| `Tech` | `link_to` | `Node` |

As in #280, a reference that does not resolve yet is legal while a network is built. Over
HTTP, where each write saves, a client creates components in this order:

1. the network, which is valid empty, because `Global` is optional;
2. `Global`, if any setting differs from Calliope's default;
3. each `Node`;
4. each `Tech`, including transmission links, whose `link_from` and `link_to` name
   existing `Node`s;
5. each `TechNode`, whose `tech` and `node` name an existing `Tech` and `Node`.

Every version saved along the way passes `validate()`. No rule needs two components to be
written together, so no batch write is needed, although `components:batch` works too.

A `Global` setting, like any attribute, can be changed after creation with
`PATCH …/components/globals/global` (see "What exists").

Renaming a `Tech` or a `Node` that has `TechNode`s does not rename them (decision 21).
The rename rewrites every reference to it, so each `TechNode`'s `tech` or `node` follows,
but its name stays `{old}@{node}`, and R6 refuses the save with 422
`invalid-network-values` naming each `TechNode`. A client renames the `TechNode`s in the
same `components:batch` request as the `Tech` or `Node`.

### Rules the framework enforces

Checked when a component is written:

- **R1** A value's kind is allowed by the registry: a number for a parameter; the declared
  `dtype` and `one_of` for a lookup.
- **R2** A series only on a `SeriesSupport.OPTIONAL` family, of the network's length, and
  with a matching index for a pandas `Series` (#436).
- **R3** A bracketed attribute follows the grammar of "Indexed attributes", names a
  declared family, names only dimensions it may name, and lists them in the canonical
  order. An attribute in `unmapped` follows the same grammar and order. R3 needs nothing
  but the attribute's name.
- **R4** `unmapped` holds scalars only.

Checked by `validate()`, and therefore by `save` and `solve`, through
`Framework.list_network_problems(model) -> list[Inconsistency]` (decision 11). Its default
answers `[]`; `NetworkModel.validate_values` adds its answer to the one error, before the
sort, when the network's framework is registered. The hook must answer every problem
and must not raise for a network the framework can describe; nothing wraps it, so a raise
is a bug. A problem about a component as a whole, such as a second `Global` or a
`TechNode` with the wrong name, is located at that component's `name` attribute, which a
batch then moves to `operations[n].name`.

- **R5** At most one `Global`, and it is named `global`.
- **R6** Every `TechNode` is named `{tech}@{node}`, there is at most one per pair, and its
  `Tech` is not a transmission tech. That its `tech` and `node` exist is the reference
  check.
- **R7** A transmission `Tech` (`base_tech` is `transmission`) sets both `link_from` and
  `link_to`, to two different `Node`s. Any other `Tech` sets neither. No input attribute
  on any `Tech` names `nodes`.
- **R8** `Global.math`, when set, has the shape "Custom maths" gives: a YAML mapping
  whose names are `AttrStr`s and whose values are mappings or `null`, with `null` only
  for a built-in name. Every dimension that a bracketed attribute names, on any
  component and in `unmapped`, is declared either in a built-in file's `dimensions` or
  under `dimensions` in an entry of `Global.math`. When `Global.math` cannot be read, the
  dimension check is skipped and only the shape problem is reported, because unreadable
  maths could declare any dimension.
- **R9** For each tech, every attribute of one family on its `Tech` and its `TechNode`s
  names the same set of dimensions. `flow_cap_max` on the `Tech` and
  `flow_cap_max[carriers=power]` on a `TechNode` are refused together, naming both.
- **R10** Each family is held at one level across the network: on `Global`, on `Node`s,
  or on `Tech`s and `TechNode`s. `flow_cap_max` on `Global` and on a `Tech`, or on a
  `Node` and on a `TechNode`, is refused, naming the family and one component at each
  level.

R7, R9 and R10 read a custom maths input in `unmapped` as they read a built-in one,
because the export writes both to the same data tables. Free text (`name`, `color`) is
not an input and is left out.

**Not built: R8's effective-maths merge** (cut under decision 20). The effective maths
is what Calliope builds: `base` (or its replacement), then the mode's maths, then each
entry `Global.math` applies, in order, each merged over the last key by key, with later
values winning (`calliope/preprocess/model_math.py:66-99`). A check of the merged result
would refuse any variable, global expression or postprocessed expression whose `foreach`
holds `timesteps` but neither `nodes` nor `techs`, because such an output could only be
a network-level series, which `metadata` cannot hold. Without it, a custom file that
redefines `total_levelised_cost` with a `foreach` of `(carriers, costs, timesteps)` is
not refused before a solve.

A later change that builds the merge needs:

- a recursive mapping update in which a list replaces a list whole, as Calliope's
  `CalliopeListModel.update` does (`calliope/schemas/general.py:133-144`). The registry
  artefact already records the built-in files' `dimensions` and each output's `foreach`,
  so the merge needs no Calliope;
- every entry in nested form. Calliope wraps every update in `AttrDict`, which reads a
  dotted key such as `postprocessed.total_levelised_cost.foreach` as the nested path
  (`calliope/schemas/general.py:84-92`). Checked on 1 October: a custom file holding that
  dotted key and one holding the nested form give the same effective `foreach`,
  `[carriers, costs, timesteps]`. So a write must expand dotted keys, and refuse an
  entry that sets one path both ways, before the merge reads it ("Custom maths").

An output that names `nodes` on a transmission `Tech` must name `link_from` or
`link_to`. Only a solve writes an output, so this is a property of the solver's output,
which sub-issue 8 tests, not a rule `validate()` checks.

Each rule holds for every state a network passes through while it is built in the order
"References and whole-network checks" gives, including the empty network. Each problem
is reported in `validate()`'s one error, naming the component and the attribute.

### Registry

`ci_scripts/generate_calliope_registry.py` reads `src/calliope/math/*.yaml` from GitHub at
the tag pinned in the `calliope-registry` dependency group (`calliope==0.7.0`). It writes
`libs/tz_ps_calliope/src/tz_ps_calliope/registry/calliope.gen.json`, content-hashed, as
`generate_registry.py` does for PyPSA. Calliope is never installed or imported to
generate it.

Per entry, the artefact records:

- kind: parameter, lookup, variable, global expression, post-processed, or setting;
- default, title, description and unit;
- `resample_method`, lookup `dtype`, `one_of` and `pivot_values_to_dim`;
- the `foreach` of each variable, global expression and postprocessed expression;
- the `dimensions` table of each built-in maths file;
- the maths file that declared it: `base`, `operate`, `milp`, `spores` or
  `storage_inter_cluster`.

Parameters from the non-base files are accepted as inputs, so a network can later switch
mode without being imported again.

`make calliope-registry`, `make calliope-registry-check` and
`make calliope-registry-narrowing-check` mirror the PyPSA targets. The check also fails
when the artefact's version and the solver's runtime pin differ. The narrowing check
refuses a bump that removes a parameter, lookup or setting, changes its kind, changes a
lookup's or setting's `dtype`, or takes away a parameter's `resample_method` or series
capability. Settings count because Composer stores them as attributes of the `Global`.

### Solver details

- **Termination conditions differ by backend.** HiGHS reports `infeasible`,
  `primal infeasible or unbounded` and `time limit reached`; Pyomo reports `infeasible`
  and `maxTimeLimit`; Gurobi reports `infeasible`, `inf_or_unbd` and `time_limit`. One
  function maps them. An infeasible-or-unbounded result counts as infeasible, as
  `tz_ps_solver_pypsa/solver.py:30-34` does, because HiGHS presolve cannot always tell
  the two apart. Sub-issue 8 checks each string against Calliope 0.7.0.
- **Memory.** `SolveLimits` bounds DuckDB while the handover is read and written. It
  cannot bound Calliope's model build. Sub-issue 8 records peak memory and time for
  `national_scale` at 8,760 timesteps in the PR description.
- **Objective and time.** The objective comes from `results["min_cost_optimisation"]`, or
  the objective `Global.objective` names. The time covers `build()` and `solve()`. Both
  go into the output document under `OBJECTIVE` and `SOLVE_TIME`, so `objective` and
  `build_frame` read them as for PyPSA.
- **Outputs.** Everything in `model.results` that the registry marks as an output, placed
  by "Placement".
- **Telemetry.** The Calliope solver opens no spans. No package below the composer
  opens a span yet, no scenario asks for one, and spans would add `opentelemetry-api`
  to the solver package. Solve time is recorded in `SOLVE_TIME`, and a failed run's
  detail names the cause. Spans around `read_dict`, `build` and `solve` can be added
  when the packages below the composer gain tracing.
- **Provisioning.** `is_provisioned` checks that `calliope` imports. A missing Calliope
  fails the run with `SOLVER_NOT_PROVISIONED`, as today.

### API contract and HTTP

- **No Calliope schemas in the contract.** Since #520 the contract carries no per-type
  component schemas, so no Calliope type joins it
  (`docs/specs/2026-10-05-generic-component-bodies-design.md`).
- **`PortFamily` gains a required `pattern`** (decision 7): a regular expression the whole
  attribute name must match, valid in Python `re` and ECMAScript, ending in `(?![\s\S])`.
  PyPSA's families publish `^<name>(?:[2-9]|[1-9]\d+)(?![\s\S])`, which the prose at
  `core-api.yaml:844-848` already states. The name stays `PortFamily`, a published schema
  name, although a Calliope family is not a port.
- **No name clash to refuse.** Every framework description route is nested under one
  framework, and components are listed and written through
  `ComponentTypeSpellings.build_for_framework(network.framework_name)`, so two frameworks
  may declare the same type name. `GET /frameworks` already lists the frameworks.
- **No other route changes.**
- **Frontend.** The generated client is regenerated, and the component-type page shows
  each family's pattern.

### Notebook use

This is the example sub-issue 9 runs as written:

```python
import pandas as pd

from tz_ps_composer import Network

index = pd.date_range("2005-01-01", periods=48, freq="h")
demand = pd.Series(1000.0, index=index)

net = Network(name="two-region", framework="calliope")

(net.set_timesteps(index)
    .add_component("Global", "global", mode="base", ensure_feasibility=False)
    .add_component("Node", "region1", latitude=40.0, longitude=-2.0)
    .add_component("Node", "region2", latitude=40.5, longitude=-1.0)
    .add_component("Tech", "ccgt", base_tech="supply", flow_out_eff=0.5, flow_cap_max=3000.0,
                   **{"carrier_out[carriers=power]": True,
                      "cost_flow_cap[costs=monetary]": 750.0,
                      "cost_source_use[costs=monetary]": 0.02})
    .add_component("Tech", "demand_power", base_tech="demand",
                   **{"carrier_in[carriers=power]": True})
    .add_component("Tech", "ac", base_tech="transmission", link_from="region1",
                   link_to="region2", flow_cap_max=2000.0,
                   **{"carrier_in[carriers=power]": True, "carrier_out[carriers=power]": True})
    .add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1")
    .add_component("TechNode", "demand_power@region2", tech="demand_power", node="region2",
                   sink_use_equals=demand))

net.validate()
await net.solve()

results = net.get_results()
capacities = results.build_frame("TechNode")["flow_cap[carriers=power]"]
link_flows = results.build_frame("Tech").loc["ac", "flow_out[carriers=power,nodes=region2]"]
objective = results.objective
```

The same model written directly as a Calliope 0.7.0 definition builds with the HiGHS
backend and solves to `optimal`. Sub-issue 9 compares the two solves.

Sub-issue 5 builds the same network over HTTP, one request per component in the order
"References and whole-network checks" gives, and checks that every request succeeds.

## Decisions

### Decided

Recorded in the 29 September proposal and the conversation that followed it:

- Calliope is the second framework, before GenX.
- It solves in process.
- It uses three packages on the existing entry-point groups.
- Its registry is generated from Calliope's own sources at a pinned version.
- #280 is complete before this epic's Calliope code is written.

### 1. Python floor - **Decided**

Option A: `requires-python = ">=3.12,<3.14"` for the root and every member. The image
already runs 3.13 (`Dockerfile:18`, `:34`), so it does not change. Overturn if a known
user must keep receiving releases on 3.11 before October 2027.

Superseded by #1015: the backend now requires and tests 3.13 only, the version the
desktop app bundles.

- **Option A: raise the floor to 3.12 for the whole workspace.** One lock, one CI
  matrix. Users on 3.11 stay on the last release before the change. Python 3.11 reaches
  end of life in October 2027.
- **Option B: keep Calliope outside the uv workspace,** as a separate project with its own
  lock. 3.11 stays supported, but Composer and Calliope are no longer tested in one
  resolution, and the import contracts cannot see the Calliope packages.
- **Option C: wait for 3.11's end of life.** No Calliope until October 2027.

**Recommendation:** A, as sub-issue 1 and before any Calliope code, so the floor change
has its own review.

### 2. Component shape - **Decided**

Option A: four types, `Global`, `Node`, `Tech` and `TechNode`.

- **Option A: four types, `Global`, `Node`, `Tech` and `TechNode`.** Follows Calliope's
  schema and the generated registry. Records are wide: every Calliope parameter is a
  possible attribute on `Tech` and `TechNode`.
- **Option B: one type per `base_tech`** (`Supply`, `Demand`, `Storage`, `Conversion`,
  `Transmission`). Narrower records, but it needs a hand-maintained split of parameters
  by base tech, which Calliope's schema does not give, and every registry bump needs that
  split checked again.

**Recommendation:** A. Revisit when a component grid exists and modellers ask for typed
columns.

### 3. Indexed attribute naming - **Decided**

Option A: `family[dimension=label,...]`, dimensions in canonical order. A component
refuses two attributes that differ only by case (`AttributeCollisionError`), so labels
that differ only by case, such as carriers `Power` and `power`, are refused at import,
naming both.

- **Option A: `name[dimension=label,...]`, dimensions in a fixed order.** The name holds
  everything export needs, so it survives a save and a load, works for parameters and
  dimensions only custom maths declares, and lets a carrier share a name with a cost
  class. Names are longer: `cost_flow_cap[costs=monetary]`. Labels may not contain
  `[`, `]`, `,`, `=` or whitespace, so a Calliope model with a carrier named `power,hv`,
  which Calliope accepts, is refused at import.
- **Option B: `name[label,...]`, with a catalogue of each dimension's labels kept on
  `Global`.** Shorter names, but every write must keep the catalogue in step, a label
  shared by two dimensions is ambiguous and must be refused, and a network without a
  `Global` has no catalogue.
- **Option C: `name[label,...]`, resolved from labels the network uses elsewhere.** This
  is what the prototype does. A label used only in a custom parameter cannot be resolved
  (`heat_to_power_ratio[x]`), so it is ruled out.
- **Option D: `name.dimension.label`.** The frontend data grid reads a dot as a nested
  path.
- **Option E: a dimensioned parameter in `tz_ps_models`.** The most faithful, but #188
  retired dimensioned data, and it changes the storage format for every framework.

**Recommendation:** A. Revisit E when a third framework (GenX cost classes, OSeMOSYS
years) needs the same thing.

### 4. Where the model settings and maths live - **Decided**

Option A: declared attributes on `Global` (`mode`, `ensure_feasibility`, `objective`,
`math`). They can change after creation through `PATCH`.

- **Option A: declared attributes on `Global`.** No change to `tz_ps_models`. Settings are
  versioned with the network, survive an edit, and are read and written through
  `get_component_handle("Global", "global")` and the component routes. The cost is a
  long YAML string on one component.
- **Option B: a new framework-neutral input field on `NetworkModel`,** such as
  `settings`, which `clear_results` leaves alone. GenX can reuse it, but it changes the
  stored document, both warehouse adapters and the contract.
- **Option C: network metadata.** It is wiped by every edit, and a `NOT_RUN` network with
  metadata reads as solved (`tz_ps_models/network.py:487-503`). Ruled out.

**Recommendation:** A. Move to B if GenX needs network-level inputs too.

### 5. Shared solver code - **Decided**

Option A. `tz_ps_solver_support` lands in its own commit with no behaviour change,
immediately before the Calliope solver, so its boundary is drawn while its second user is
written. It also takes the discard-on-failure wrapper
around the output write. `list_output_attributes` stays in `tz_ps_solver_pypsa`, because
the Calliope solver places results by their dimensions from the registry and never calls
it; it moves only if a second solver does.

- **Option A: move it into `tz_ps_solver_support` before the Calliope solver exists.** One
  refactor PR with no behaviour change.
- **Option B: copy it into `tz_ps_solver_calliope`.** Faster to start, but about 290 lines
  then drift in two copies.

**Recommendation:** A.

### 6. Reader dependencies - **Decided**

Option A: NetCDF through xarray with no Calliope; `model.yaml` through
`calliope.read_yaml`, imported only on that path, behind a `yaml` extra.

- **Option A: NetCDF through xarray with no Calliope; `model.yaml` behind a `yaml` extra
  that adds Calliope.** Matches the PyPSA reader, which avoids `pypsa`. An upload-only
  host reading NetCDF carries no Pyomo, `ipdb` or `ipykernel`. Costs a second code path
  for the NetCDF read.
- **Option B: the reader always depends on Calliope.** One code path, but every
  import-only host carries Calliope's whole runtime.

**Recommendation:** A.

### 7. Contract shape - **Decided**

Neither option below, because #520 removed per-type component schemas from the contract.
`PortFamily` gains a required `pattern`, in
the model and the contract, as `docs/specs/2026-10-05-generic-component-bodies-design.md`
planned. The same field drives the family lookup of decision 11, so the contract and the
server read one declaration. A Calliope family is one per bracket-capable name, with
`base` the unbracketed name; the pattern says only "member of this family", and R3 stays
Calliope's own check. Overturn if `PortFamily` must be renamed to `AttributeFamily`, with
`IncomingReference.port_family`, in this epic.

- **Option A: one `components.gen.yaml` over both registries,** type names and URL tokens
  unique across frameworks ignoring case, and `framework` on `/component-types`. A third
  framework joins the same way.
  *Superseded by #520:* the contract carries no per-type component schemas and `components.gen.yaml` is gone, so no Calliope types join it (`docs/specs/2026-10-05-generic-component-bodies-design.md`).
- **Option B: a route family per framework.** No name clash is possible, but every client
  call names the framework twice.

**Recommendation:** A.

### 8. Release wheel - **Decided**

Option A: the three Calliope packages stay out of the published wheel. The generator's
`_DEV_ONLY` becomes `_NOT_RELEASED`, naming them beside `tz-ps-testing`, and
`tests/test_release_manifest.py` reads that set.

- **Option A: leave Calliope out of the published distribution in this epic.** The release
  manifest in `docs/specs/2026-09-28-install-and-deploy-design.md` skips the three
  Calliope packages until the owner accepts their dependency weight. Modellers get
  Calliope from a checkout until then.
- **Option B: publish it now.** Every install carries Pyomo, `ipdb` and `ipykernel` at
  runtime.

**Recommendation:** A.

### 9. Parameters declared by custom maths - **Decided**

Option A: scalars in `unmapped`; a time-varying one is refused at import.

- **Option A: scalars in `unmapped`; a time-varying one refused at import.** Covers both
  shipped examples.
- **Option B: per-network series capability.** Supports every custom model, but needs a
  model change so that a network, not only a framework, can declare capability.

**Recommendation:** A. B is a later model change.

### 10. Run parameters - **Decided**

Option A: the keys under "Model settings and maths"; any other key fails the run with
`SolveError(SOLVER_ERROR)` naming it. `solver_options` takes only option names on an allow
list of HiGHS options ("Run parameters"). Both rules are in `backend/CLAUDE.md`, so #39
applies them to PyPSA when it passes run parameters through.

- **Option A: accept a fixed set of keys and fail the run on an unknown one.** A typo is
  reported. PyPSA has no rule today (`tz_ps_solver_pypsa/solver.py:86`), so this sets
  the first one.
- **Option B: pass every key to Calliope.** Matches PyPSA's lack of a rule, but a typo
  is ignored.

**Recommendation:** A, and record the rule in `backend/CLAUDE.md` so #39 applies it to
PyPSA.

### 11. How a framework declares references and whole-network checks - **Decided**

Option A. References need nothing new: #437 shipped `ParameterType.references`. The hook
is `Framework.list_network_problems(model) -> list[Inconsistency]`, named with `list_`, the
vocabulary's verb for every known member as a list. Its default answers `[]`. A
whole-component problem is located at `name` ("Rules the framework enforces"). The family lookup is generalised in
`tz_ps_models`: `ComponentType.find_parameter_type(attribute)` answers a declared field,
or for a name a family's `pattern` fully matches, that family's base field.
`_find_parameter_type`, `find_reference` and `is_output_attribute` all read it, and
`expanded_output_pattern` is removed. For PyPSA this makes `bus2` a declared constant and
`p2` an output, closing two gaps `backend/CLAUDE.md` records.

- **Option A: `ParameterType` gains a `references` field naming the target type, and
  `Framework` gains a `validate_network(model)` hook that returns problems.** `validate()`
  checks references for every framework and adds each framework's own problems to its
  one error. Calliope's R5 to R10 go through the hook.
- **Option B: Calliope checks R5 to R10 in its solver only.** No change to
  `tz_ps_models`, but a Calliope network can be saved in a state a PyPSA network cannot,
  and an HTTP client learns of the problem only from a failed run.

If #437 already ships a declaration, Calliope uses it and only the hook is new.

**Recommendation:** A, as sub-issue 4.

### 12. Values equal to the default at import - **Decided**

Option A: keep every explicit value, after lifting.

- **Option A: keep every explicit value Calliope's inputs hold,** after lifting. Always
  rebuilds the same model. Records are wide: every tech carries a flag for every carrier.
- **Option B: drop values equal to the effective default,** worked out from the base
  maths, the mode's maths and the network's custom maths, merged in Calliope's priority
  order. Narrower records, but `tz_ps_calliope` must reproduce Calliope's merge rules
  without importing Calliope, and keep reproducing them across versions.
- **Option C: drop values equal to the base registry default.** Changes the model when
  custom maths changes a default: one check moved an objective from 960.0 to 3840.0
  ("What the spike established"). Ruled out.

**Recommendation:** A. Revisit B if wide records become a problem.

### 13. Typed Calliope models - **Decided**

Option A: build the four classes at runtime from the registry.

- **Option A: build the four classes at runtime from the registry.** No generator
  changes. `find_component(Tech, ...)` is typed `Tech`, but its fields are not.
- **Option B: generate them, as `generate_pydantic_models.py` does for PyPSA.** IDE
  completion and mypy checking for family names, but a second generator, and bracketed
  members still have no field.

**Recommendation:** A in this epic. B in Deferred work.

### 14. Modes - **Decided**

Option A: `base` only; a file with another mode is refused at import.

- **Option A: `base` only; `operate` as the next issue; `spores` once a run can write
  several versions.**
- **Option B: `base` and `operate` in this epic.** `operate` needs a planned network's
  capacities as inputs and its own window and horizon settings.

**Recommendation:** A. The earlier proposal said operate and spores would be accepted
from day one; this reverses that.

### 15. Where a transmission link's per-node values live - **Decided**

Option A: no `TechNode` for a transmission tech.

- **Option A: no `TechNode` for a transmission tech.** Its per-node outputs go on the
  `Tech` as `flow_out[carriers=power,nodes=region1]`. Every intermediate state of a
  network built over HTTP is valid, and Calliope's refusal of node-indexed transmission
  inputs becomes a write-time rule (R7). The cost is that a transmission tech's outputs
  sit in a different place from other techs' outputs.
- **Option B: derive the two endpoint `TechNode`s when a transmission `Tech` is
  written.** Outputs sit where other techs' do, but a write must create three components
  together. The HTTP route writes one component per request, and no framework hook runs
  on an add.
- **Option C: a batch write route that creates several components in one version.**
  Solves this and other ordering problems, and `POST …/components:batch` makes it
  buildable; but a client building a link must send the link and both endpoints
  in one request, and a client writing one component per request cannot build one.

**Recommendation:** A.

### 16. Whether a network must have a `Global` - **Decided**

Option A: `Global` is optional.

- **Option A: `Global` is optional.** A network without one takes Calliope's default for
  every setting. The empty network that `POST /projects/{project}/networks` saves is
  valid. Network-level outputs go into `metadata`, so a solve never needs a `Global`
  (decision 17).
- **Option B: create `Global` automatically when a Calliope network is built.** Every
  network has one, but it needs a framework hook in `Network` construction and in the
  create-network route, and neither exists.
- **Option C: require `Global`, checked at solve only.** `validate()` would have to know
  whether it is called for a save or a solve, which #437 does not provide.

**Recommendation:** A.

### 17. Where network-level outputs go - **Decided**

Option A: the solved network's `metadata`, under the bracketed name; a non-finite value as
its `ExtendedFloat` sentinel.

- **Option A: the solved network's `metadata`,** under each output's bracketed name,
  beside the objective. `metadata` is defined as network-level solve values, the
  warehouse already carries it, and an edit already clears it. Only scalars fit. Custom
  maths that declares a network-level series output is not refused, because R8's
  effective-maths merge is not built (decision 20), and the solver leaves such an output
  out. The values are read through `results.model.metadata`, not `build_frame`.
- **Option B: let the warehouse keep a component that only the solve wrote,** under a
  framework-neutral rule such as "a component holding outputs only". Outputs sit on
  `Global` and show in `build_frame("Global")`, but the warehouse must judge components
  in a document it never builds a model from, and an edit must then remove such a
  component as well as its values.
- **Option C: require a `Global` before a run is submitted.** No warehouse change, but it
  brings back a rule that an empty network breaks (decision 16), and a modeller must add
  a component whose only purpose is to hold outputs.

**Recommendation:** A.

### 18. A family addressed at two levels or two sets of dimensions - **Decided**

Option A: refuse both, by R9 and R10.

- **Option A: refuse both (R9 and R10).** One set of named dimensions per family across
  a tech's `Tech` and `TechNode`s, and one level per family across the network, with
  `Tech` to `TechNode` the only inheritance. Export stays attribute by attribute and
  needs no label catalogue. Import is never affected, because Calliope stores one set of
  dimensions per parameter. A modeller adding a carrier-specific node override to an
  unindexed tech value must index the tech value too, and a modeller who wants a
  network-wide value with one tech's exception must set it on every `Tech`.
- **Option B: resolve it at export by broadcasting.** Choose a precedence (`TechNode`
  over `Tech` over `Node` over `Global`), expand every value over the coordinates it
  covers, then apply that order. Accepts every edit, but export needs the full set of
  labels for each dimension, which a network does not hold anywhere (decision 3), and
  `Node` against `Tech` has no precedence Calliope itself defines.
- **Option C: refuse it per network.** Mirrors Calliope's one set of dimensions per
  parameter exactly, but refuses edits that cannot collide, such as an unindexed value
  on one tech and an indexed one on another.

**Recommendation:** A.

### 19. Shared code beyond the solver - **Decided**

A shared module needs two real users in this epic, and must cost less than the
duplication it removes; a new member costs about eight shared-file edits.

- **Shared:** the solver handover code in `tz_ps_solver_support` (decision 5); the NetCDF
  opener in a new member, `tz_ps_reader_support`, as the first commit of the Calliope
  reader (its errno rule is the kind of detail a copy loses); the family lookup and the
  network-problems hook in `tz_ps_models` (decision 11); one `_NOT_RELEASED` set
  (decision 8).
- **Already shared:** timestep normalisation in `tz_ps_models`. The Calliope reader hands
  over a pandas `DatetimeIndex`.
- **Kept framework-local:** registry loading and vocabulary, generator plumbing (about 40
  lines copied, because no `ci_scripts` module imports another), the narrowing check,
  building component types and the multi-port class behaviour, and solver status
  mapping. The two registries share no vocabulary.
- **Edited by hand:** the import-linter lists that name every framework, with the test
  under "Packages and layers" that fails when one is missed.

**Overturn if:** a third framework arrives; then the generator plumbing and the
multi-port class behaviour are worth a shared design.

### 20. Build order and what to cut - **Decided**

- **Order:** sub-issues 1, 4, 3, 5, 7a, 2, 8, 9, 6, then 7b. 7a is NetCDF import with
  `build_model_definition`, whose first commit moves the NetCDF opener; 7b is
  `model.yaml`. Sub-issue 4 comes before 3 because it is the riskiest change to shared
  code and fixes the contract shape 3, 5 and 6 read. Sub-issue 2 comes just before 8
  (decision 5).
- **Cut first to last:** 6; 7b; the adversarial solve fixtures of 8; R8's effective-maths
  merge, keeping R8's shape check; 9 last, because the notebook is a success signal.
- **Minimum:** 1, 4, 3 and 5 for the framework side; 2 and 8 for the solver side.
- **Fixtures in scope:** `national_scale`, `urban_scale`, `bad_label`, `custom_default`,
  `shared_label`, `varying_dimensions` and `transmission_only_outputs` as files. The
  `node_override` and overlap cases are built through Composer as unit tests of R9 and
  R10. `custom_dimension`, `custom_dimension_label`, `maths_order`, `replaced_builtin`,
  `network_level_series` and `dotted_and_nested` are deferred for time.
- **What was built:** sub-issues 1, 4, 3, 5, 7a, 2, 8, 9, 6 and 7b, in that order. Of the
  cut list, only R8's effective-maths merge was cut ("Rules the framework enforces"); R8's
  shape and dimension checks are built. The six fixtures above stay deferred, so the
  sub-issue acceptance criteria that name them are not met.
- **Solve time:** `national_scale` at 120 timesteps imports, solves and writes its
  results in a median 2.74 s over 5 runs on an Apple M3 Max under macOS. The 15 s target
  is for a CI Linux runner, where it has not been measured.

### 21. Renaming a `Tech` or `Node` that has `TechNode`s - **Decided**

No new hook: the rename does not cascade to `TechNode` names, R6 refuses the save naming
each `TechNode`, and a client renames them in the same `components:batch` request
("References and whole-network checks").

**Overturn if:** the owner wants the rename to cascade; that needs a framework hook in the
rename path.

## Changes by package

- `backend/pyproject.toml`: `requires-python = ">=3.12,<3.14"`; new members; `calliope`,
  `calliope-import` extras; a `calliope-registry` dependency group; `root_packages`,
  coverage, `mypy_path`; the import contracts listed in "Packages and layers".
- every member's `pyproject.toml`: `requires-python`.
- `uv.lock`: regenerated.
- `libs/tz_ps_solver_support` (new): the shared handover code and its tests.
- `libs/tz_ps_solver_pypsa`: imports the shared code; keeps only what touches PyPSA,
  and `list_output_attributes` (decision 5).
- `libs/tz_ps_testing`: `write_input_handover`, which writes an input handover from a
  `NetworkModel` for both solvers' test suites. Each solver member declares
  `tz-ps-testing` in a `dev` group.
- `libs/tz_ps_reader_support` (new): the NetCDF opener, moved from `tz_ps_reader_pypsa`.
- `libs/tz_ps_models`: `PortFamily.pattern`, `ComponentType.find_parameter_type`, the
  `list_network_problems` hook and `validate_values` calling it (decisions 7 and 11);
  `expanded_output_pattern` removed. `ComponentType` indexes its declared names and
  compiles its family patterns once, and rebuilds each index when `parameter_types` or
  `port_families` holds a different tuple, so an assignment or a `model_copy` with an
  update cannot leave the lookup answering from the old fields.
- `libs/tz_ps_pypsa` and `ci_scripts/generate_pydantic_models.py`: each `PortFamily`
  carries its pattern; the generated models are regenerated.
- `libs/tz_ps_calliope` (new): registry artefact and parser, `CalliopeFramework`, the four
  types, the attribute-name parser, `ReadModel`, `import_network`,
  `build_model_definition`, R1 to R10, and the "Custom maths" import and export. Depends on
  `pyyaml` to parse `Global.math`.
- `libs/tz_ps_reader_calliope` (new): `load_calliope_model`, NetCDF and `model.yaml`.
- `libs/tz_ps_solver_calliope` (new): `CalliopeSolver`.
- `libs/tz_ps_http`, `contracts/openapi/core-api.yaml`: `pattern` on `PortFamily`.
- `ci_scripts/generate_release_manifest.py`, `tests/test_release_manifest.py`:
  `_NOT_RELEASED` (decision 8).
- `scripts/serve.sh`: `--extra calliope`; `tests/test_import_contracts.py`: every
  entry-point package is in each list that names the frameworks.
- `ci_scripts/generate_calliope_registry.py`, `check_calliope_registry_narrowing.py` (new);
  `generate_openapi_components.py`: both registries; `build_calliope_fixtures.py` (new):
  writes the example NetCDF fixtures from a pinned Calliope, as `build_example_3_fixture.py`
  does for PyPSA.
  *Superseded by #520:* `generate_openapi_components.py` is deleted, so nothing projects either registry into the contract.
- `backend/Makefile`: the three `calliope-registry` targets.
- `.github/workflows/backend.yml`: a Calliope registry drift job beside the PyPSA one.
- `contracts/openapi/`, `frontend/`: regenerated.
- `backend/CLAUDE.md`: the bracket naming rule, the run parameter rule and the reference
  declaration rule.
- `README.md`: Python 3.12 to 3.13 (`README.md:107`).
- `backend/CLAUDE.md`: "Requires Python >=3.12,<3.14" (`backend/CLAUDE.md:4`) and ruff's
  target py312.
- The image needs no change: there is no `backend/Dockerfile`, and the repository-root
  `Dockerfile` already builds and runs on Python 3.13 (`Dockerfile:18`, `:34`).

## Test plan

Library behaviour is plain pytest under `libs/*/tests/`. Behaviour that crosses
components, and the HTTP surface, is BDD in `backend/tests/features/`. The Calliope
fixtures are NetCDF files committed under `backend/tests/fixtures/calliope/` and written
by `ci_scripts/build_calliope_fixtures.py`, so tests outside the solver need no Calliope.

The two shipped examples do not exercise every rule, so the fixtures also include small
adversarial models, each built to break one assumption. `custom_dimension`,
`custom_dimension_label`, `maths_order`, `replaced_builtin`, `network_level_series` and
`dotted_and_nested` are deferred (decision 20); the table keeps their intended behaviour
for the change that builds them.

| Fixture | What it breaks | Expected |
| --- | --- | --- |
| `custom_default` | Custom maths sets `flow_out_eff`'s default to 0.25, and one tech sets `flow_out_eff: 1.0`, the base default | The value survives import, and the objective matches the direct Calliope solve |
| `custom_dimension_label` | A custom parameter indexed by a carrier, and another by a cost class, each label used nowhere else | Both export to the same definition after a save and a load as straight after import |
| `shared_label` | A carrier and a cost class with the same name | Imports, round-trips and solves |
| `transmission_only_outputs` | A transmission link whose per-node outputs differ at each end | Each end's output reads back under its own `nodes=` name |
| `varying_dimensions` | `flow_cap_max` over `techs` on one tech and over `(techs, carriers)` on another | Both round-trip |
| `bad_label` | A NetCDF file, edited by hand, with a carrier label containing `,` | Refused at import, naming the label |
| `custom_dimension` | Custom maths declaring a new dimension, with a parameter indexed by it on a `Tech` | Imports with the dimension in the name, passes R8, and round-trips after a save and a load |
| `maths_order` | Two custom files that set `flow_out_eff`'s default to 0.25 and to 0.5 | Both orders import and solve to the direct Calliope objective, 3840.0 and 1920.0 for the two-region model; reversing the mapping's order changes the objective |
| `replaced_builtin` | A `model.yaml` whose `math_paths` replaces `base` with an edited copy | Stored as a `base` entry with content, left out of `extra_math`, and solves to the direct Calliope objective |
| `node_override` | Built through Composer, not imported: `Tech.flow_cap_max = 100`, one `TechNode` with `flow_cap_max = 50`, and a second `TechNode` that inherits | Exports so that Calliope's inputs hold 50 and 100 at the two nodes, whatever order the tables are passed in, and solves to the direct Calliope objective |
| `node_override_mixed` | `Tech.flow_cap_max = 100` and one `TechNode` with `flow_cap_max[carriers=power] = 50` | Reported by `validate()` under R9, naming both attributes |
| `node_override_labels` | `Tech.flow_cap_max[carriers=power] = 100` and one `TechNode` with `flow_cap_max[carriers=heat] = 50` | Passes R9, and exports to the same inputs whatever the table order |
| `global_tech_overlap` | `Global.flow_cap_max = 100` and `Tech.flow_cap_max = 50` | Reported by `validate()` under R10, naming the family, `global` and the tech |
| `node_tech_overlap` | `Node.flow_cap_max = 70` and `Tech.flow_cap_max = 50` | Reported under R10 |
| `node_technode_overlap` | `Node.flow_cap_max = 70` at `region1` and a `TechNode` at `region1` with `flow_cap_max = 30` | Reported under R10 |
| `network_level_series` | A custom file that redefines `total_levelised_cost` with `foreach: [carriers, costs, timesteps]`, in one variant nested and in another as the dotted key `postprocessed.total_levelised_cost.foreach` | Both variants are stored with nested keys and reported by `validate()` naming the output; `save` and `solve` refuse them, and no run is submitted |
| `dotted_and_nested` | A custom file that sets one path both dotted and nested | Refused at import and at write, naming the path |

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| CI runs 3.12 and 3.13 on Linux and the latest on Windows, and is green | the existing matrix |
| The shared solver package changes no behaviour | every existing solver test passes with only import paths changed |
| The registry regenerates byte for byte; a hand edit and version skew fail the check | `libs/tz_ps_calliope/tests/test_registry.py`; `make calliope-registry-check` in CI |
| A narrowing bump is refused | `tests/test_check_calliope_registry_narrowing.py` |
| A Calliope network is built over HTTP; R1 to R4 are refused with 422 naming the attribute | `features/calliope_components.feature` |
| The notebook example's network is built over HTTP one component per request, starting from an empty network, and every request succeeds | `features/calliope_components.feature` |
| A `TechNode` naming a missing `Tech` is reported by `validate()` and refused by `save` and `solve` | `features/calliope_validation.feature` |
| R5 to R10 are reported in one error | `features/calliope_validation.feature` |
| A bracketed name in non-canonical order is refused, naming the canonical spelling | `libs/tz_ps_calliope/tests/test_attribute_names.py` |
| A repeated dimension, empty brackets, an empty dimension or label, and a label with `,`, `=` or whitespace are each refused; `power-hv` and `power.hv` are accepted | `libs/tz_ps_calliope/tests/test_attribute_names.py` |
| A custom dimension in non-canonical order is refused at write with no `Global` present; one that the network's custom maths does not declare is reported by `validate()` | `libs/tz_ps_calliope/tests/test_attribute_names.py`; `features/calliope_validation.feature` |
| A supply `Tech` with `link_from`, a transmission `Tech` with one endpoint, malformed or non-mapping `Global.math`, and a `null` entry with a new name are each reported by `validate()` | `features/calliope_validation.feature` |
| `Global.math` exports one file per entry with content, `math_paths` for each, and `extra_math` in mapping order, leaving out `base` and the mode | `libs/tz_ps_calliope/tests/test_build_model_definition.py` |
| No two exported tables set the same Calliope coordinate, and shuffling table order leaves Calliope's inputs unchanged, for every fixture | `libs/tz_ps_solver_calliope/tests/test_round_trip.py` |
| Lifting uses exact equality; a value present at one of two active nodes stays on its `TechNode` | `libs/tz_ps_calliope/tests/test_import_network.py` |
| An aware timestep index is stored as naive UTC | `libs/tz_ps_reader_calliope/tests/test_timesteps.py` |
| A network with no `Global` solves, and `total_levelised_cost[carriers=power,costs=monetary]` reads back from the solved version's metadata through the warehouse and the results endpoint | `features/calliope_solve.feature` |
| Every `nodes=` output on a transmission `Tech` names its `link_from` or `link_to` | `features/calliope_solve.feature` |
| Export after a save and a load gives the same definition as export straight after import, for every fixture | `libs/tz_ps_solver_calliope/tests/test_round_trip.py` |
| A component type's description lists each family with its `pattern`, and the contract requires it | `features/framework_description.feature`; `features/api_contract_conformance.feature` |
| `national_scale` imports as 1 `Global`, 5 `Node`, 8 `Tech` and 7 `TechNode` over 120 timesteps; `urban_scale` as 1, 4, 12 and 16 over 48 | `features/calliope_file_import.feature` |
| Both round-trip to equal inputs after broadcasting | `libs/tz_ps_solver_calliope/tests/test_round_trip.py` |
| NetCDF import works with no Calliope installed; `model.yaml` without the extra names it | `features/calliope_file_import.feature` |
| A time-clustered model and a time-varying custom parameter are refused by name | `features/calliope_file_import.feature` |
| An imported network's timesteps accept a pandas `Series` on the same dates | `features/calliope_file_import.feature` |
| Boolean lookups import as booleans; explicit values equal to the base default are kept | `libs/tz_ps_calliope/tests/test_import_network.py` |
| Each adversarial fixture behaves as its table row says | `libs/tz_ps_solver_calliope/tests/test_adversarial_fixtures.py` |
| `tz_ps_calliope` imports neither `calliope` nor `xarray` | import-linter contract |
| A run is submitted, polled and read over HTTP; objectives equal a direct Calliope solve to 1e-6 relative, for both examples | `features/calliope_solve.feature` |
| More demand than capacity fails as `infeasible` with `ensure_feasibility` false, and solves with unmet demand when true | `features/calliope_solve.feature` |
| An unknown `params` key fails the run naming it | `features/calliope_solve.feature` |
| A process killed mid-solve resumes and rewrites the same handover | `features/calliope_solve.feature` |
| The notebook example runs as written | `tests/test_calliope_notebook_example.py` |
| The notebook example needs no `calliope` import and no `# type: ignore` | the same test, type-checked by `make lint` |

## Measurable requirements

| Requirement | Target | How it is checked |
| --- | --- | --- |
| Round trip | Inputs equal after broadcasting; objectives equal to 1e-6 relative | CI |
| Solve time | `national_scale`, 120 timesteps, imports, solves and writes results in under 15 s on a CI Linux runner (build and solve took about 4 s in the spike) | Recorded, not gated. Median 2.74 s over 5 runs on an Apple M3 Max under macOS; not yet measured on a CI Linux runner |
| Memory | Peak memory and time for `national_scale` at 8,760 timesteps | Recorded: 127.5 s and 1.61 GB peak RSS on the same machine, almost all of it Calliope's build and HiGHS |
| Platforms | Python 3.12 and 3.13 on Linux, and the latest on Windows | The existing matrix |
| Isolation | `tz_ps_calliope` imports neither `calliope` nor `xarray` | import-linter |
| Drift | Registry matches the pinned tag; artefact and solver pins agree | `make calliope-registry-check` in CI |

## Rejected alternatives

- **Network metadata for settings and maths.** Every edit clears it (decision 4).
- **Building the model with `calliope.Model(inputs, attrs)`.** It takes a Dataset
  directly, but needs Calliope's internal attributes. `read_dict` is public.
- **Calliope's default Pyomo backend.** Slower to build, and the solve goes through
  Pyomo's solver interface. HiGHS is a direct backend and already a PyPSA dependency.
- **Checking R5 to R10 only at run start.** A broken network could be saved, unlike a
  PyPSA one (decision 11).
- **Requiring both transmission endpoint `TechNode`s.** A network could not be built over
  HTTP: the link needs its endpoints and each endpoint needs the link (decision 15).
- **Resolving a label's dimension from labels used elsewhere.** A label used only in a
  custom parameter cannot be resolved (decision 3).
- **Dropping values equal to the base registry default.** Changes the model under custom
  maths (decision 12).
- **A per-`base_tech` component type** (decision 2), **dotted names** (decision 3), and
  **a reader that always needs Calliope** (decision 6).

## Deferred work

- **`operate` mode**, as the next issue after this epic.
- **`spores` mode**, once a run can write several versions.
- **Time clustering and resampling** as a Composer step before the model is built.
- **Scenarios and overrides at import.** Choosing a scenario needs a second argument that
  the `FileLoader` port does not have.
- **Generated Calliope models** (decision 13).
- **Per-network series capability** for custom maths parameters (decision 9).
- **Dropping values equal to the effective default** (decision 12, option B).
- **Calliope's own `checks`** from `base.yaml` as `validate()` problems.
- **R8's effective-maths merge**, with dotted-key expansion on write and the refusal of a
  path set both dotted and nested ("Rules the framework enforces").
- **The six deferred fixtures** of decision 20.
- **A CI Linux measurement** of the 120-timestep solve.
- **Publishing Calliope in the wheel** (decision 8).
- **PyPSA to Calliope conversion.**

## Sub-issues (draft)

### 1. Raise the Python floor to 3.12

- **Goal:** let a Calliope member join the uv workspace, in its own reviewed change.
- **Scope:** `requires-python = ">=3.12,<3.14"` on the backend root and every member;
  regenerate `uv.lock`; `ruff` `target-version = "py312"`, ignoring UP040, UP046 and
  UP047, which would rewrite `TypeAlias` aliases such as `ExtendedFloat` into `type`
  statements that pydantic reads differently; `make release-manifest`. Every other place
  that names 3.11:
  - `backend/CLAUDE.md:4` and its ruff target;
  - `README.md:107`;
  - the mypy comment at `backend/pyproject.toml:126-128`;
  - the `requires-python` header of `ci_scripts/python_versions.py`.

  The image needs no change: it already runs 3.13. The CI matrix follows through
  `ci_scripts/python_versions.py`. `tests/test_python_versions.py` keeps its 3.11 parser
  cases and gains tests that every member requires `>=3.12,<3.14`, that the matrix is
  3.12 and 3.13 with the latest on Windows, and that no tracked file names 3.11 outside
  the lock, dated specs and that file. Commits this design to
  `docs/specs/2026-10-01-calliope-framework-design.md`.
- **Acceptance criteria:**
  - CI runs 3.12 and 3.13 on Linux and 3.13 on Windows, and is green.
  - No tracked file names Python 3.11 outside `uv.lock`, dated specs and the parser
    tests.
  - Nothing else in the lock moves beyond what the floor change forces.
- **Depends on:** none
- **Size:** S

### 2. Move the solver handover code into `tz_ps_solver_support`

- **Goal:** give a second solver the handover code without a copy.
- **When:** immediately before sub-issue 8, not second (decision 5).
- **Scope:** new member `libs/tz_ps_solver_support`, depending on `tz_ps_models`,
  `tz_ps_ports` and `tz_ps_duckdb_filesystem`. Move `_duckdb.py`, `_wide_frames.py`,
  `_output_handover.py`, `SolvedFrame` and `SolvedNetwork`, and `_read_topology` and
  `_build_document_without_series`, with their tests. `list_output_attributes` stays in
  `tz_ps_solver_pypsa` (decision 5). Split
  `_build_output_document` and `_build_static_parameters`: the document's shape moves,
  built from plain values, and reading those values from a `pypsa.Network` stays. Layers
  slot, `root_packages`, coverage, `mypy_path`, and "a solver must not import the
  warehouse". The discard of the output handover on a failed write moves into
  `write_output_handover`, so neither solver repeats it.
- **Acceptance criteria:**
  - Every existing test passes with only import paths changed.
  - `tz_ps_solver_pypsa` holds only code that touches PyPSA.
- **Depends on:** 1
- **Size:** M

### 3. Generate the Calliope registry

- **Goal:** a registry artefact that every later part reads.
- **Scope:** `ci_scripts/generate_calliope_registry.py`, `calliope.gen.json` and its parser
  as "Registry" describes, including the four `Global` settings; the
  `calliope-registry` dependency group; the three `make` targets; the narrowing check; a
  CI drift job. New member `libs/tz_ps_calliope` holding the artefact and a `registry`
  module, with an exhaustive vocabulary so an unknown kind or `dtype` fails. Series
  capability follows "Series capability": 22 of the 26 `resample_method` parameters are
  read over timesteps in 0.7.0.
- **Acceptance criteria:**
  - The artefact regenerates byte for byte from the tag.
  - The check fails on a hand edit and on version skew.
  - Unit tests parse every entry kind in 0.7.0.
  - The artefact holds the `foreach` of every variable, global expression and
    postprocessed expression, and each built-in file's `dimensions`.
- **Depends on:** 1
- **Size:** M

### 4. Let a framework declare references and whole-network checks

- **Goal:** `validate()` checks every framework's references and rules, not only PyPSA's.
- **Scope:** as decisions 7 and 11 settle it: `PortFamily.pattern`;
  `ComponentType.find_parameter_type`, read by `_find_parameter_type`, `find_reference`
  and `is_output_attribute`; `expanded_output_pattern` removed; PyPSA's families carry
  their pattern from the registry; a `list_network_problems` hook on `Framework`, and
  `validate_values` adding its answer to the one error. References need nothing new:
  #437 shipped `ParameterType.references`.
- **Acceptance criteria:**
  - A stub framework's family member answers its family's kind, reference and output
    facts; a name the pattern does not fully match answers none.
  - A stub framework's hook problems appear in `validate()`'s one error, located as each
    problem says.
  - PyPSA's existing `validate()` scenarios pass unchanged.
- **Depends on:** none
- **Size:** M

### 5. Register Calliope as a framework

- **Goal:** a network can be created with `framework: "calliope"` and its components
  written over HTTP and from Python.
- **Scope:** `CalliopeFramework`, registered through `tz_ps_composer.frameworks`. The four
  types as runtime `ComponentModel` subclasses whose series capability and output pattern
  come from the registry, with the bracket families and R1 to R4. Reference declarations
  and R5 to R10 through sub-issue 4. The import contracts in "Packages and layers",
  including "no calliope, no xarray".
- **Acceptance criteria:**
  - Over HTTP: create an empty Calliope network, then build the notebook example's
    network one component per request, in the order "References and whole-network
    checks" gives. Every request succeeds, and the network holds a transmission `Tech`
    and no `TechNode` for it.
  - Over HTTP: write a `Tech` with `base_tech: supply` and
    `cost_flow_cap[costs=monetary]`, then a `TechNode` with a series on `source_use_max`.
  - Each of R1 to R4 is refused with a 422 naming the attribute, and so is a bracketed
    name in non-canonical order or with a `,` in a label.
  - A `TechNode` naming a missing `Tech`, and a `TechNode` for a transmission tech, are
    refused with 422 `invalid-network-values`.
  - `validate()` reports R5 to R10 in one error.
- **Depends on:** 3, 4
- **Size:** L

### 6. Publish family patterns in the contract

- **Goal:** the contract and the generated client describe Calliope's families as well
  as PyPSA's.
- **Scope:** `PortFamily` in `contracts/openapi/core-api.yaml` requires `pattern`, and
  the "Port families" prose says a member is a name the pattern fully matches;
  `tz_ps_http` serves it. Regenerate the frontend client; the component-type page shows
  each family's pattern. Since #520 the contract has no per-type component schemas, and
  every framework description route is nested under one framework, so there is no
  registry projection and no name clash to refuse.
- **Acceptance criteria:**
  - A component type's description lists each family with its pattern.
  - Contract conformance scenarios cover a Calliope body with a bracketed attribute.
  - The frontend type-checks and its tests pass with the regenerated client.
- **Depends on:** 5
- **Size:** M

### 7. Import a Calliope model from a file

- **Goal:** a modeller can start from a Calliope NetCDF file or `model.yaml`.
- **Scope:** `tz_ps_reader_calliope`, registered through `tz_ps_composer.file_loaders`,
  returning a `ReadModel` with a `DatetimeIndex`. NetCDF through xarray; `model.yaml`
  behind the `yaml` extra. `CalliopeFramework.import_network`: placement, lifting with
  kinds kept, bracket naming with dimensions, no `TechNode` for a transmission tech,
  `unmapped`, explicit values kept (decision 12), the settings table, and `Global.math`
  as "Custom maths" builds it from `model.yaml` and from NetCDF.
  `build_model_definition`, the inverse, in `tz_ps_calliope`, with the table contract of
  "Solve" and the export rule of "Lifting values back to the tech". The refusals listed under "Import". `ci_scripts/build_calliope_fixtures.py`,
  the committed example fixtures and the adversarial fixtures decision 20 keeps in scope.
  Lands as 7a, NetCDF and `build_model_definition`, whose first commit moves the NetCDF
  opener into `tz_ps_reader_support` (decision 19); then 7b, `model.yaml`.
- **Acceptance criteria:**
  - `national_scale` imports as 1 `Global`, 5 `Node`, 8 `Tech` (4 of them transmission)
    and 7 `TechNode` over 120 timesteps; `urban_scale` as 1, 4, 12 (5 transmission) and
    16 over 48.
  - Both, and every adversarial fixture, round-trip through `build_model_definition` and
    `calliope.read_dict` to equal inputs after broadcasting, both straight after import
    and after a save and a load.
  - `custom_default` keeps its explicit `flow_out_eff: 1.0`.
  - `custom_dimension`, `maths_order` and `replaced_builtin` import as their table rows
    say. Calliope 0.7.0 accepts a dimension declared only in custom maths (checked on
    2026-10-11: `seasons`, with `season_scale` indexed over it, added to
    `national_scale` through `read_yaml(override_dict=...)`, builds and solves to
    `optimal`), so R8 and "Indexed attributes" keep custom dimensions.
  - `urban_scale` imports with `Global.math` holding one entry, `additional_math`.
  - `node_override`, built through Composer, exports to inputs of 50 and 100 at its two
    nodes, with the tables passed in either order.
  - `node_override_labels` exports to the same inputs in either table order, and
    `node_override_mixed` is refused under R9.
  - `global_tech_overlap`, `node_tech_overlap` and `node_technode_overlap` are refused
    under R10, and `national_scale` and `urban_scale` pass R10 as imported.
  - `network_level_series` imports with its dotted key stored nested, and
    `dotted_and_nested` is refused, naming the path.
  - No two exported tables set the same Calliope coordinate, for every fixture.
  - NetCDF import works with no Calliope installed.
  - A `model.yaml` without the extra, a time-clustered model and a time-varying custom
    parameter are each refused by name.
  - A pandas `Series` on the imported dates passes the index check.
- **Depends on:** 5
- **Size:** L

### 8. Solve a Calliope network

- **Goal:** a Calliope network solves through the existing run endpoints.
- **Scope:** `tz_ps_solver_calliope`, registered through `tz_ps_runner.solvers`, as
  "Solve" and "Solver details" describe, with R5 to R10 checked again before `read_dict`
  and the run parameter rule of decision 10. Records peak memory and time for
  `national_scale` at 8,760 timesteps in the PR description.
- **Acceptance criteria:**
  - Over HTTP: import `national_scale`, submit a run, poll it, and read
    `flow_cap[carriers=power]` and `flow_out[carriers=power]` on each `TechNode`, and
    `flow_out[carriers=power,nodes=<node>]` on each transmission `Tech`; the objective
    equals a direct Calliope solve to 1e-6 relative.
  - `custom_default`, `maths_order` (in both orders), `replaced_builtin` and
    `node_override` solve to the same objectives as the direct Calliope models.
  - `network_level_series` is refused before submission, naming `total_levelised_cost`,
    and no run is recorded.
  - `total_levelised_cost` reads back from the solved version's metadata through the
    warehouse and the results endpoint, for a network with and without a `Global`.
  - `urban_scale` with its custom maths likewise.
  - With `ensure_feasibility` false and more demand than capacity, the run fails as
    `infeasible`; with it true, it solves and reports unmet demand.
  - An unknown `params` key fails the run naming it.
  - A process killed mid-solve resumes and rewrites the same handover.
  - The run endpoints need no change.
- **Depends on:** 2, 7a
- **Size:** L

### 9. Run the Calliope notebook example end to end

- **Goal:** prove a modeller can build, check, solve and read a Calliope network from
  Python alone.
- **Scope:** "Notebook use" as a test, with values settled against the same model built
  directly in Calliope, and a notebook in `docs/examples/`.
- **Acceptance criteria:**
  - The example runs as written, and its capacities and objective match the direct
    Calliope model to 1e-6 relative.
  - It imports no `calliope` and needs no `# type: ignore` under mypy strict.
- **Depends on:** 8
- **Size:** S
