# Sienna framework design

This document is the design for adding Sienna as Composer's third framework, epic #984.
The product requirements, with the Gherkin for F1 to F6, are in the PRD beside it,
`docs/specs/2026-10-20-sienna-framework-prd.md`.

It has five parts:

1. The epic's design, as the owner approved it, with the corrections the owner settled
   after the spike, after #901, after #902 and for the runtime image applied in place. Each
   correction is marked **Changed after the spike**, **Changed for #901**, **Changed for
   #902**, **Changed for the runtime image** or **Changed by decision 42**, says what the
   epic said, and names the finding or the change behind it.
2. The decisions settled at review after the epic body was written, those settled after
   the spike, those settled after #901, and those settled for the runtime image (decisions
   39 to 42).
3. The spike's findings, with the evidence and the pinned upstream versions.
4. The runtime protocol, as the spike found it. It replaces the sketch in part 1.
5. The rollback plan.

## Goal and scope

Sienna joins PyPSA and Calliope as Composer's third framework. A modeller who keeps a power
system in Sienna's OpenAPI document format can:

- import a Sienna system document and the HDF5 file that holds its series, from Python and
  over HTTP (F1);
- see its buses, branches, loads, generators and storage as Composer components, described
  over the existing framework endpoints and pages (F2);
- edit values and series with the same API and checks as a PyPSA network, with
  `validate()` reporting Sienna's own rules (F3);
- solve single-stage economic dispatch with PowerOperationsModels.jl and HiGHS, and be
  told before a run starts whether the network can be solved as it stands (F4);
- read the dispatch, branch flows and objective as a new version of the network (F5);
- write the network back as a Sienna document from Python, with every part Composer does
  not model, forecasts included, unchanged (F6).

**Changed after the spike:** the epic named PowerSimulations.jl for the solve. On the
Sienna line that reads this format, the dispatch formulations are in
PowerOperationsModels.jl (finding 1).

Sienna is the first framework whose solver runtime is not a Python package, so this epic
also settles how Composer runs a solver runtime outside its own process. GenX and any later
Julia framework reuse that.

Left out:

- unit commitment, multi-stage simulations, forecasts as solve inputs, reserves and market
  products;
- solving a system that uses component types outside the thirteen this epic models (it
  imports, edits and writes; its run is refused with the reason);
- converting between PyPSA, Calliope and Sienna networks;
- power flow, dynamics and investment planning;
- an HTTP route for writing a network file;
- removing or editing carried data (listing it is in scope);
- a Sienna-specific user interface;
- solving RTS-GMLC (it needs reserves, reservoir hydro and tap transformers; it is a
  round-trip fixture);
- publishing the Sienna packages in the `tz-ps-composer` wheel or the main image.

## Why this is not trivial

- **A framework is three packages found by entry point**
  (`Framework` in `backend/libs/tz_ps_models/src/tz_ps_models/framework.py`,
  `backend/libs/tz_ps_ports/src/tz_ps_ports/solver.py`,
  `backend/src/tz_ps_composer/dependencies.py`,
  `backend/libs/tz_ps_runner/src/tz_ps_runner/registry.py`). Each new framework costs about
  eight shared-file edits: an import-linter layer, `root_packages`, coverage, `mypy_path`, a
  uv source, the framework-blind contracts, the release manifest and `scripts/serve.sh`.
- **No solve runs outside the worker process.** Every solve runs on a thread in the worker;
  there is no subprocess, container or sidecar in the solve path. The durable runner is
  DBOS inside the Composer process. Composer deploys to Cloud Run, which gives a container
  no Docker socket.
- **Changed for #901:** each solve now runs in a solve process of its own. `tz_ps_runner`'s
  `LocalProcessSolver` starts it with `multiprocessing` and `spawn`, applies
  `compute.solve_memory_limit_bytes` in it, and removes the solve's own directory when the
  solve ends. A solver therefore solves in that process, and a runtime it starts is a
  child of the solve process.
- **Changed for #902:** a run can be cancelled. `POST /runs/{id}/cancel` and
  `SolveRun.cancel()` call `Runner.cancel`, which records the cancel with
  `RunStore.mark_cancelled` and then calls `Executor.cancel_solve`, which cancels the DBOS
  workflow. `SolveRequest.cancellation`, a `SolveCancellation`, answers whether the run is
  cancelled. `LocalProcessSolver` asks it every `durable.cancel_poll_seconds` and, when it
  answers true, kills the solve process at once. It does not end the processes that the
  solve process started.
- **A version has nowhere to keep bytes.** `MetadataValue` is `bool | int | float | str`
  (`MetadataValue` in `tz_ps_models/values.py`), and every edit clears metadata through
  `clear_results` (`tz_ps_models/network.py`).
- **No framework writes a network file.** `backend/src/tz_ps_composer/network.py` has
  `import_network` and `load_network_file` only.
- **Sienna's format is pre-1.0.** SiennaSchemas holds OpenAPI specs for 183 types in six
  groups; `power-openapi-models` (BSD-3-Clause) generates pydantic v2 from a pinned release
  and refuses an incompatible schema version. Components reference each other by integer
  `id`, and many attributes have a sibling `*_units` attribute (`NATURAL_UNITS` or
  `COMPONENT_BASE`).
- **Not yet checked, for the spike:** the HDF5 dataset layout PowerSystems.jl's importer
  expects; whether forecast datasets copy byte-for-byte beside rewritten `SingleTimeSeries`;
  the default formulations behind `template_economic_dispatch()` in the pinned
  PowerSimulations.jl.
- **Changed after the spike:** the spike answered each of these (findings 3 and 4). The
  "183 types in six groups" are 383 schemas in 187 files, of which 48 are component types
  of a `SystemDocument` (finding 11).
- **The Calliope epic is the worked example.** Its decision 19 says to overturn its
  shared-code choice if "a third framework arrives; then the generator plumbing and the
  multi-port class behaviour are worth a shared design"
  (the "Overturn if" of `docs/specs/2026-10-01-calliope-framework-design.md`).

## Decisions

Decisions 1 to 12 were settled by the owner on 20 October 2026, 14 to 38 over five review
rounds the same day, and 13 after them. The upstream claims (formulation names,
HDF5 layout, schema behaviour) stay provisional until the spike confirms them.

**Changed after the spike:** the spike checked the upstream claims, and the owner settled
the corrections on 20 October 2026. Decisions 2, 3, 4, 8, 10, 11, 13, 14, 16, 17, 18, 19,
20, 23 and 37 below carry them, each marked where it changed.

### 1. Where the solver runtime runs - **Reversed**

**Reversed for the runtime image:** the runtime is an OCI image that Composer runs as a
container on a laptop. "Decisions settled for the runtime image" holds the decision, and
decisions 39 to 42 settle what it left open. The text below is the decision as it was.

A `julia` subprocess, everywhere. On a laptop, `tz-ps-composer provision sienna` installs
Julia with `juliaup` into `~/tz-ps-composer/runtimes/sienna/`, instantiates the project and
builds a PackageCompiler sysimage. A `julia` already on PATH with the project instantiated
also counts as provisioned. A run never provisions. In the image the runtime is baked in
(decision 17).

Rejected: juliacall in-process (a Julia crash takes the worker down); an OCI launcher that
runs `docker run` (nothing to run it on Cloud Run); a Cloud Run sidecar or remote service
(two deployment shapes; deferred until managed compute needs it).

**Decided:** by @jed72, 2026-10-20.

### 2. The licence boundary - **Decided, pending counsel**

Composer is Apache-2.0; PowerSystems.jl, PowerSimulations.jl and power-openapi-models are
BSD-3-Clause; GenX.jl is GPL-2.0. A solver runtime is a separate program, started as a
subprocess, talking to Composer only through files and an exit status. Composer never
imports or links runtime code; the import-linter contracts enforce that. A runtime whose
licence allows it may live in `backend/runtimes/<framework>/`; one incompatible with
Apache-2.0 lives in its own repository and reaches the image as a built artefact. Whether a
baked-in GPL runtime is aggregation is the question for counsel, answered before GenX starts
and recorded under Decisions in root `CLAUDE.md`. The Sienna runtime raises no GPL question:
the named reviewer reviews its licence boundary before rung 8 merges (decision 13).

**Decided:** by @jed72, 2026-10-20, pending counsel.

**Changed after the spike:** the runtime uses PowerOperationsModels.jl and
InfrastructureOptimizationModels.jl (BSD-3-Clause) in place of PowerSimulations.jl, and
JuMP.jl, which is MPL-2.0 (finding 1).

### 3. Component types - **Decided**

Thirteen, fixed for this epic, named as Sienna names them: `ACBus`, `Arc`, `Line`,
`TwoWindingTransformer`, `TransformerCircuit`, `Area`, `LoadZone`, `PowerLoad`,
`ThermalStandard`, `RenewableDispatch`, `RenewableNonDispatch`, `HydroDispatch`,
`EnergyReservoirStorage`. Everything else is carried data.

**Changed after the spike:** the epic named twelve types, with `Transformer2W`. Schema
0.2.0 has no `Transformer2W`. Its `TwoWindingTransformer` holds only a reference to a
`TransformerCircuit`, which holds the arc, the impedance and the rating, so both are
modelled (finding 5).

Rejected: Composer-level roles with the Sienna type as an attribute (a hand-maintained
mapping); growing the list for RTS-GMLC (reserves and reservoir hydro are new
formulations).

**Decided:** by @jed72, 2026-10-20.

### 4. Carried data - **Decided**

Every part of the document the import does not model is kept opaque as two attachments of
the network (decision 23): `sienna/carried.json` (components of other types, supplemental
attributes, association tables, `ext`, the document's `name`, `description` and
`frequency`, and the association rows of every carried series) and `sienna/carried.h5` (the
datasets of every carried series, as bytes). It is merged back on write unchanged in value:
ids, instants and array bytes are kept; the JSON text is re-serialised by `write_document`,
so `…00.000Z` is written `…00Z`. A carried
series takes no part in the common-axis check. The import log names each carried component
type with its count, each carried association table and the number of carried forecasts;
carried data is not an import warning. `network.list_carried()` lists each carried item
with its type, Sienna id and the components it references; removing or editing one is
deferred.

**Changed after the spike:** a `DeterministicSingleTimeSeries` row is a view of a
`SingleTimeSeries` and shares its array. Its row is carried, but its array is not: on
write, the writer points the row at its series' new array, so the view stays in step with
an edited series. `sienna/carried.h5` holds the arrays of every other carried row, even
one whose array a modelled series shares (findings 3 and 12). The epic said every carried
series is merged back unchanged. A view whose series was removed has no array to point
at. The write is refused as `missing-series-array`, naming the row; restoring the series
clears it.

Rejected: a visible `SiennaCarried` component type; dropping with warnings (lossy);
metadata as the store; a `System` component type for the source properties.

**Decided:** by @jed72, 2026-10-20.

### 5. Component identity and Sienna ids - **Decided**

Composer identifies a component by name within its type. The Sienna `id` is a read-only
input attribute: an edit that sets, changes or clears it is refused by name, and
`validate()` reports two components, modelled or carried, sharing an id. A component created
in Composer gets its id when it is added: one above the highest id the network has ever
given, over modelled and carried components together and across every version, including
after a restore. An id is never given twice along one line of versions. A save of a model
older than the current version starts a sibling version, as it does for PyPSA, and two
siblings can each give the same id, as two siblings of a PyPSA network can each add a
component of the same name. A write copies the ids
it finds, so every write of one version gives the same ids. A document with two components
of one type and one name is refused at import with `duplicate-component-name`.

**Decided:** by @jed72, 2026-10-20.

### 6. Units - **Decided**

Values and their `*_units` attribute are stored as the document gives them and never
converted. `validate()` checks the schema's rules: `base_power` present and positive when
any attribute is `COMPONENT_BASE`; `active_power` within `active_power_limits`; each limits
pair ordered; `rating` is positive; `rating_b` and `rating_c` are not negative. Comparisons
across conventions are made in MW, multiplying a
`COMPONENT_BASE` value by `base_power` for the comparison only; the base-power rule fires
first. A `TwoWindingTransformer`'s base is its `TransformerCircuit`'s `base_power`. The
runtime receives the document as written.

Rejected: normalising to natural units at import (changes the document on round trip); a
"per-unit range" rule (no attribute-independent definition).

**Decided:** by @jed72, 2026-10-20.

### 7. Time axis - **Decided**

The time axis is regular, with an explicit resolution. At import it is the common axis of
the modelled components' `SingleTimeSeries`; series that disagree refuse import with
`mixed-time-axes`. An irregular axis is a solve preflight problem naming the first
irregular gap, and refuses to write with `irregular-time-axis`; nothing is resampled. A
calendar resolution, such as `P1M`, is refused at import with `unsupported-resolution`. Each
snapshot lasts the resolution, so a single-snapshot network solves. Forecast kinds are
carried data. A network with no series has no time axis; it imports, saves and writes, and
its run is refused as a solve preflight problem.

Rejected: resampling or trimming at import; a `validate()` rule for the missing axis.

**Decided:** by @jed72, 2026-10-20.

### 8. Framework version - **Decided**

`Framework.version` is the Sienna schema version the registry was generated from, without
the `v` that `__schema_version__` carries. The runtime writes the version and the git tree
hash of PowerSystems.jl, PowerOperationsModels.jl, InfrastructureOptimizationModels.jl
and HiGHS to the solver log and to the solved version's metadata.

**Changed after the spike:** the epic named the PowerSystems.jl and PowerSimulations.jl
versions. The runtime does not use PowerSimulations.jl, and a branch's version number does
not identify its code, so the tree hash is recorded too (findings 1 and 2).

**Decided:** by @jed72, 2026-10-20.

### 9. Schema version compatibility - **Decided**

Accept what `power-openapi-models`' `read_document` accepts; refuse otherwise with
`unsupported-schema-version` and the `SchemaVersionError` as the detail. Pin the exact
`power-openapi-models` version everywhere it appears, as `calliope==0.7.0` is.

**Decided:** by @jed72, 2026-10-20.

### 10. Solve options and slacks - **Decided**

`time_limit` (seconds, HiGHS's own limit), `use_slacks` (bool, default false), `solver`
allowed only `"highs"`, and `solver_options` as an allow-list of HiGHS keys with
file-writing keys refused. Anything else is refused by name. With `use_slacks`, both balance
slacks are added at the reference bus of each connected network, and each reference
`ACBus` reads back `unserved_power` and `excess_power`; no other bus has them. Without it, a
shortfall or oversupply fails as `infeasible` with HiGHS's status and message. With it, a
shortfall or oversupply that the line ratings cannot carry to the reference bus still fails
as `infeasible`. `horizon` and `resolution` are not options.

**Changed after the spike:** the epic said each `ACBus` reads back the two slacks. Under
`PTDFNetworkModel`, PowerOperationsModels.jl adds one slack pair per reference bus, not one
per bus (finding 7).

Rejected: curtailing fixed renewables implicitly.

**Decided:** by @jed72, 2026-10-20.

### 11. Registry generation - **Decided**

`ci_scripts/generate_sienna_registry.py` reads the SiennaSchemas release asset
`schemas-v0.2.0.tar.gz`, vendored into the repository with its SHA-256, at the tag
`power-openapi-models` names. It resolves the six `openapi-*.json` index files to their
per-type schema files, into `registry/sienna.gen.json`: full descriptions for the
thirteen, and the reference attributes and groups of every other type.

**Changed after the spike:** the epic said the generator reads "the SiennaSchemas bundled
OpenAPI JSON". No single bundled file holds the `x-unit` annotations: the bundles in
`power-openapi-models` are strict validation schemas without them, and the annotations are
in the release asset's per-type files (finding 11).
`make sienna-registry-check` fails on drift and on a schema-version mismatch with the
installed package; a narrowing check refuses a bump that narrows an attribute.

Rejected: introspecting the pydantic models. They keep descriptions but drop `x-unit`,
which they carry only as prose in a description.

**Decided:** by @jed72, 2026-10-20.

### 12. Writing and the release wheel - **Decided**

Writing is a Python API only (`Network.write_network_file(path)`), through a new
`tz_ps_composer.file_writers` entry point and `FileWriter` port, in `tz_ps_writer_sienna`.
The four Sienna packages are left out of the wheel through `_NOT_RELEASED`, as Calliope's
are; `make serve SIENNA=1` adds them locally.

**Decided:** by @jed72, 2026-10-20.

### 13. Licence reviewer - **Decided**

Who reviews the licence boundary (decision 2) before rung 8 merges. Rung 1 also needs the
user-validation owner (decision 21) named.

- **Option A: counsel through the usual company route.** Needs lead time before rung 8.
- **Option B: a named engineer reviews, and counsel is asked only about GPL aggregation.**
  Faster, but the Sienna case raises no GPL question; the answer matters for GenX.

**Recommendation:** B for Sienna, with the GPL aggregation question sent to counsel now so
it is answered before GenX starts.

Option B. A named engineer reviews the licence boundary before rung 8 merges, and the GPL
aggregation question goes to counsel now. Rung 1 names the reviewer, as it names the
user-validation owner.

**Decided:** by @jed72, 2026-10-20.

**Changed after the spike:** rung 1 names @jed72 as the licence reviewer and as the
user-validation owner ("Named people").

### 14. The dispatch formulation - **Decided, names confirmed in the spike**

All in PowerOperationsModels.jl: network `PTDFNetworkModel`; `Line` and
`TwoWindingTransformer` as `StaticBranch`; `ThermalStandard` as `ThermalBasicDispatch`;
`RenewableDispatch` as `RenewableFullDispatch`; `RenewableNonDispatch` as `FixedOutput`;
`PowerLoad` as `StaticPowerLoad`; `HydroDispatch` as `HydroDispatchRunOfRiver`;
`EnergyReservoirStorage` as `StorageDispatchWithReserves` with `reservation`,
`cycling_limits`, `energy_target`, `complete_coverage` and `regularization` all false,
which gives initial energy, efficiency, power and energy limits and a free end state; the
balance slacks at `BALANCE_SLACK_COST` (1e6) with `use_slacks`. Costs come from each
component's `operation_cost`, linear or piecewise.

Rejected: `CopperPlateNetworkModel` for a first rung (no branch flows).

**Changed after the spike:** the epic named `PTDFPowerModel`, `Transformer2W`, the
StorageSystemsSimulations.jl formulation and PowerSimulations.jl's penalty, and rejected
`CopperPlatePowerModel`. On the Sienna line that reads this format, the formulations and
the network models are in PowerOperationsModels.jl under these names (finding 4).

**Decided:** by @jed72, 2026-10-20.

### 15. Carried data references - **Decided**

`validate()` knows every Sienna type's reference attributes from the registry and reports a
carried item that references a missing component. The save is refused until the component
is restored; `list_carried()` shows which carried item blocks the delete.

Rejected: checking only at write (too late); dropping the dangling item (lossy).

**Decided:** by @jed72, 2026-10-20.

### 16. What the runtime receives and when a run is refused - **Decided**

The runtime receives only the thirteen modelled types. The solver refuses a run with
`FailureReason.INVALID` before anything starts when carried data holds a component of any
injection, branch or service type, naming each type. Carried dynamics, investments,
forecasts, supplemental attributes and `ext` do not refuse a run.

Rejected: passing the full document and letting PowerSimulations.jl model what it can;
refusing any carried component.

**Changed after the spike:** "twelve" is "thirteen", as decision 3 now reads.

**Decided:** by @jed72, 2026-10-20.

### 17. The image - **Decided**

A second image, `tz-ps-composer:<version>-sienna`, built from a checkout with
`--extra sienna` and two Julia build stages (instantiate; build the sysimage). The main
image is unchanged while the Sienna packages are outside the wheel.

Rejected: the packages in the wheel and the runtime in the one image (adds about a gigabyte
to every deployment); no image support.

**Changed after the spike:** the runtime adds about 2 GB, not about a gigabyte: the Julia
install, a 1.14 GB sysimage and about 230 MB of packages and binary artefacts. This is an
estimate from this Mac; no Linux image was built (finding 8).

**Decided:** by @jed72, 2026-10-20.

**Changed for the runtime image:** the `-sienna` image copies the Julia install and the
depot from the runtime image, and the two Julia build stages go ("Decisions settled for the
runtime image"). There is no sysimage (decision 42). How it starts the runtime is decision
40.

### 18. Limits, phases and time - **Decided**

The launcher passes `SolveLimits.memory_limit_bytes` as `--heap-size-hint`, keeps the run
directory under `spill_directory`, and starts the runtime in its own process group. The
runtime prints `::phase <name>` at `started`, `built`, `solving`, `writing` and `done`.

| Stretch | Allowance | On overrun |
| --- | --- | --- |
| Start to `solving` | start-up allowance (config, default 120 s) | `solver_error`: did not reach "solving" within N s |
| `solving` to `writing` | `time_limit` plus grace (config, default 30 s); with no `time_limit`, the configured maximum, default none | kill, then `timed_out` |
| `writing` to exit | writing allowance (config, default 60 s) | `solver_error`: did not finish "writing" within N s |

The cold-start bound is measured in the spike on a CI runner and approved by the owner at
the rung 1 review.

**Changed after the spike:** the owner approved the bound on this Mac's figure, not a CI
runner's: with the sysimage, c_sys5 reaches `::phase solving` within 30 s of launch and
exits within 45 s. The start-up allowance's default of 120 s stays. The figures on
GitHub-hosted Linux, macOS and Windows runners are measured with the drafted workflow when
the rungs are pushed for review (finding 8).

**Changed for the runtime image:** there is no sysimage. The start-up allowance's default
is 300 s. The cold-start bound is 300 s from launch to `solving`, that allowance, and 360 s
from launch to exit, which leaves 60 s for the first `solve!`'s compilation and the writing
(decision 42).

**Changed for #901:** this decision said that the launcher starts the runtime in its own
process group. The launcher now starts the runtime in the process group that the solve
process leads, and the solve process ends that group (decision 24). The grace period is
`compute.solve_grace_seconds`, default 30 s, which the composition root gives to the solve
process and to the launcher, so both use one value. `--heap-size-hint` stays
`SolveLimits.memory_limit_bytes`, which in a solve process is `compute.memory_limit_bytes`,
at most 1 GiB by default. The runtime inherits the solve process's memory limit (see "Decisions
settled after #901"). The start-up allowance counts from the runtime's launch, so the time
the solve process takes to start is not part of it.

**Decided:** by @jed72, 2026-10-20.

### 19. Parity tolerances - **Decided**

Objective within 1e-6 relative; each output value within the larger of 1e-6 relative and
1e-6 MW absolute; outputs in natural units; flow positive from the arc's `from` bus to its
`to` bus. The direct reference solve is pinned to the same PowerOperationsModels.jl,
HiGHS and options, in the runtime's own test suite. A fixture with a non-unique optimum is
compared on objective and constraint satisfaction only.

**Changed after the spike:** the epic pinned the direct solve to PowerSimulations.jl; the
runtime uses PowerOperationsModels.jl (finding 1).

**Decided:** by @jed72, 2026-10-20.

### 20. Reference systems - **Decided**

`c_sys5` is the CI fixture and the tutorial; the spike checks its optimum is unique, or a
perturbed copy is used. RTS-GMLC is the nightly round-trip fixture and does not solve.

**Changed after the spike:** c_sys5's optimum is unique, so no perturbed copy is used. It
holds five of the thirteen types, so the other types need fixtures of their own
(findings 2 and 6).

**Decided:** by @jed72, 2026-10-20.

### 21. User validation - **Decided**

Two external Sienna users bring a document of their own: after rung 7 (import, edit,
write), so a document that does not round-trip changes scope before the runtime is built,
and after rung 9 (solve). Owned by product; the owner is named in rung 1 (decision 13).

**Decided:** by @jed72, 2026-10-20.

### 22. Infeasibility detail - **Decided**

HiGHS's status and message. Snapshots with unmet demand are available only with
`use_slacks`.

**Decided:** by @jed72, 2026-10-20.

### 23. Attachments - **Decided**

A new warehouse concept: an **attachment** is a named byte blob that belongs to one version
of a network and is saved, loaded, copied and versioned with it.
`NetworkModel.attachments: Mapping[str, bytes]`; the git warehouse stores each as a file
beside the version's document, the JSON warehouse as a sibling file. The handover does not
carry attachments, so a solver never sees them. A version published from a solve, whatever
its status, carries the attachments of the version the run was submitted from, unchanged. A
per-network cap is config (`storage.attachment_cap_bytes`); an import over it is refused
with `carried-data-too-large`. Its default is 256 MB (256,000,000 bytes).

**Changed after the spike:** the epic gave the cap no default. The owner set 256 MB against
RTS-GMLC's measured carried size of about 1.1 MB (finding 12).

Rejected: JSON or base64 strings in metadata; the object store (solve scratch, not
versioned).

**Decided:** by @jed72, 2026-10-20.

### 24. Cancellation and shutdown - **Decided**

`SolveRequest` gains `cancelled: threading.Event`, set by the runner on cancel and by the
executor on stop; `FailureReason` gains `CANCELLED`. A solver may ignore it. The Sienna
solver sends SIGTERM to the runtime's process group, SIGKILL after a grace period, and
discards the run directory. The launcher keeps a registry of live children with an
`atexit` hook and signal handlers, and records each child so an abrupt termination is swept
later (decision 33).

Rejected: no cancellation (a Julia process keeps a Cloud Run instance busy).

**Changed for #901:** this decision said that the Sienna solver signals the runtime's
process group and keeps a registry of live children with an `atexit` hook, and that the
executor sets the event on stop. A solver now solves in a solve process, which a
`threading.Event` cannot reach, and #901 ends that process with `os._exit`, which runs no
`atexit` hook. So:

- `LocalProcessSolver` watches the request's `cancelled` event while it waits for the
  response. On a cancel it ends the solve process and every process the solve process
  started, removes the solve's directory, which holds the run directory, and raises
  `SolveError(CANCELLED)`. This holds for every framework, so a cancel also ends a running
  PyPSA or Calliope solve.
- On POSIX the solve process leads a process group of its own. `LocalProcessSolver` sends
  SIGTERM to that group and SIGKILL after the grace period. On Windows the API process
  holds each solve process in a job object that ends every process in it when it is
  terminated or when the API process ends.
- When the API process ends, the solve process ends its whole process group, not only
  itself.
- A stop is not a cancel. The executor's stop sets no event. Stopping the runner stops
  DBOS first, then ends every running solve process, so no outcome is recorded and DBOS
  solves the run again when the service starts, as #901 states.
- The Sienna solver signals nothing and keeps no registry, `atexit` hook or process
  records (decision 33).

**Changed for #902:** the owner decided on 2026-11-04 that the run cancel of #902, "Cancel
a run from the HTTP API and from Python", is the contract. It replaces the `cancelled`
event, the `CANCELLED` failure reason and `SolveError(CANCELLED)` above. So:

- `SolveRequest` has no `cancelled` event, and `FailureReason` gains no member.
  `SolveRequest.cancellation`, a `SolveCancellation`, answers whether the run is
  cancelled. A solver may ask it and may ignore it.
- A cancelled run's job ends with `JobStatus.CANCELLED` and no failure reason.
  `Runner.cancel` records it with `RunStore.mark_cancelled` before it calls
  `Executor.cancel_solve`.
- `LocalProcessSolver` asks `SolveRequest.cancellation` every
  `durable.cancel_poll_seconds` while it waits for the response. When it answers true,
  `LocalProcessSolver` ends the solve process's group or job: SIGTERM, then SIGKILL after
  `compute.solve_grace_seconds`. It removes the solve's directory, which holds the run
  directory, and raises `SolveCancelledError`. This holds for every framework.
- The process group on POSIX, the job object on Windows, the end of the group when the API
  process ends, and the stop stay as above. A stop is not a cancel: it ends every solve
  process and records no outcome.
- A solve over its memory ceiling is killed with SIGKILL at once, with no grace period.

**Decided:** by @jed72, 2026-10-20.

### 25. Solve preflight problems - **Decided**

A **validation problem** blocks a save and a write. A **solve preflight problem** blocks
only a run, refused with `FailureReason.INVALID` before anything starts: no time axis, a
time axis without a resolution, an irregular time axis, and carried data of an injection,
branch or service type. An irregular time axis also refuses a write (decision 7). The framework declares its preflight checks through a new
`Framework.list_solve_problems(network)`, and the runner calls it before it submits.

**Decided:** by @jed72, 2026-10-20.

### 26. Output attributes - **Decided**

Outputs have their own names and fixed natural units: `active_power_dispatch`, `flow`,
`unserved_power`, `excess_power`, `charge_power` and `discharge_power` in MW;
`energy_stored` in MWh. Inputs keep their `*_units` attributes and a solve never changes
them. Writing a version writes inputs only. `active_power_dispatch` is on ThermalStandard,
RenewableDispatch and HydroDispatch; `flow` on Line and TransformerCircuit, the
transformer's name to be proven with a transformer fixture in the rung that reads flow
back; `unserved_power` and `excess_power` on ACBus, read back on the reference bus only;
`charge_power`, `discharge_power` and `energy_stored` on EnergyReservoirStorage; and none
on RenewableNonDispatch.

Rejected: writing the dispatch into the `active_power` input.

**Decided:** by @jed72, 2026-10-20.

### 27. Storage acceptance - **Decided**

Per snapshot `t`: `E_t = E_(t-1) + (eta_in * P_charge,t - P_discharge,t / eta_out) * dt`,
with `E_0` the initial energy, `eta_in` and `eta_out` the component's efficiencies, and `dt`
the resolution in hours. Fixtures: hourly and 30-minute snapshots, each two buses, six
snapshots, one `EnergyReservoirStorage` with 10 MWh initial energy; a single-snapshot case;
and a terminal-state fixture whose only feasible dispatch discharges 9.5 MW and leaves the
battery empty. Energy within the larger of 1e-6 relative and 1e-6 MWh.

**Decided:** by @jed72, 2026-10-20.

### 28. Source properties - **Decided**

The document's `name`, `description` and `frequency` are carried data, round-trip only,
because an edit clears metadata. None changes an economic dispatch. Anything a solve reads
must be a component attribute or a solve option. `build_document(include_carried=False)`
writes the network's name and a null `frequency`.

Rejected for now: an editable `System` component.

**Decided:** by @jed72, 2026-10-20.

### 29 to 38. Clarifications - **Decided**

- **29. Attachment inheritance on publish:** as decision 23. Rejected: carrying attachments
  through the handover.
- **30. Series on carried components:** carried with the component; no part in the
  common-axis check; copied unchanged in value on write: ids, instants and array bytes are
  kept; the JSON text is re-serialised by `write_document`, so `…00.000Z` is written `…00Z`.
- **31. Sienna id edits:** as decision 5.
- **32. Solver-required system settings:** none in this epic. A 50 Hz and a 60 Hz document
  solve the same, and the 50 Hz write states 50 Hz.
- **33. Orphan recovery:** the pid record holds the child's and the owner's pid and start
  time. A sweep, under an exclusive lock on the record directory, kills a recorded child
  only when its owner is dead and the child still has the recorded start time. Records
  live in `spill_directory/sienna-runtimes/`, or `<system temp>/tz-ps-composer/sienna-runtimes/`
  with no limits.
  **Changed for #901:** there are no process records. In a solve process the spill
  directory is the solve's own directory, which `discard_left_solve_directories` deletes
  at start-up before any solver is created, so a sweep could not read a record there. The
  solve process ends its process group when the API process ends (decision 24), so a
  runtime outlives Composer only when the API process and the solve process are both
  killed at once. That case is an accepted risk, recorded as a follow-up issue.
- **34. Comparing values across conventions:** as decision 6.
- **35. Regular time axis:** as decision 7. Rejected: per-snapshot durations.
- **36. Where the resolution lives:** a framework-neutral `NetworkModel.resolution: str |
  None`, an ISO 8601 duration such as `PT1H`, set with
  `network.set_time_axis(snapshots, resolution=...)` and the time-axis endpoint, stored in
  the version document and carried in the handover. It must be a positive fixed duration of
  days, hours, minutes and seconds; zero, negative and calendar durations are refused at the
  setter (422 over HTTP, `ValueError` in Python). A document whose modelled series have a
  calendar resolution is refused at import with `unsupported-resolution`. Unset with two or
  more snapshots it is inferred from the first gap; unset with one snapshot is a solve
  preflight problem. PyPSA and Calliope ignore it.
- **37. Series values and scaling:** Composer stores exactly the HDF5 numbers. Each
  association row's non-value fields other than the time-axis fields are input attributes
  in a family addressed by the series name, `series_info[name=<series>].<field>`, matched by
  `PortFamily.pattern`. The time axis is authoritative for `resolution`,
  `initial_timestamp` and length. The writer derives a row's identity and ownership fields
  from the component at write time; an imported series keeps its identifier. The runtime
  uses each series as PowerOperationsModels.jl does: the formulation multiplies it by a
  fixed component attribute, such as a load's `max_active_power`.
  **Changed after the spike:** the epic said the runtime applies
  `scaling_factor_multiplier`. Schema 0.2.0 has no such field; the multiplier is fixed by
  the formulation (finding 3).
- **38. Excess generation:** as decision 10, with an oversupply fixture run with and
  without slacks.

**Decided:** by @jed72, 2026-10-20.

## Design

### Packages

```mermaid
flowchart TB
  subgraph above["composer, http, runner (unchanged)"]
    C[tz_ps_composer]
    RN[tz_ps_runner]
  end
  subgraph plugins
    RSN[tz_ps_reader_sienna<br/>document + HDF5 -> ReadSystem]
    WSN[tz_ps_writer_sienna<br/>NetworkModel -> document + HDF5]
    SSN[tz_ps_solver_sienna<br/>handover -> run directory -> handover]
  end
  subgraph frameworks
    FSN[tz_ps_sienna<br/>registry, 13 types, rules, carried data,<br/>import_network, build_document]
    HDF[tz_ps_sienna_hdf5<br/>the HDF5 series file]
    SS[tz_ps_solver_support]
    RS[tz_ps_reader_support]
  end
  subgraph runtime["backend/runtimes/sienna, a separate process"]
    RT[Sienna solver runtime<br/>Julia project: PowerSystems.jl,<br/>PowerOperationsModels.jl, HiGHS.jl]
  end
  C -. tz_ps_composer.frameworks .-> FSN
  C -. tz_ps_composer.file_loaders .-> RSN
  C -. tz_ps_composer.file_writers .-> WSN
  RN -. tz_ps_runner.solvers .-> SSN
  SSN --> FSN
  SSN --> HDF
  SSN --> SS
  SSN -- run directory, exit status --> RT
  RSN --> FSN
  RSN --> RS
  WSN --> FSN
  WSN --> HDF
```

**Changed after the spike:** the epic's diagram showed 12 types and PowerSimulations.jl in
the runtime (findings 1 and 5). The reader and writer use `h5py` and write InfraStore's
HDF5 layout themselves (finding 3).

The HDF5 series file is written by `tz_ps_sienna_hdf5`, which the writer and the solver
share. `tz_ps_sienna` must not import it.

### The runtime protocol

**Changed after the spike:** "The runtime protocol, as the spike found it", below the
findings, replaces this sketch. The sketch is kept as the epic gave it.

```text
run directory (under SolveLimits.spill_directory when there is one)
  system.json          the SystemDocument of the twelve modelled types, without carried data
  <name>.h5            the HDF5 series file the document names (absent when no series)
  params.json          time_limit, use_slacks, solver_options
results
  result.json          status, objective, solve_time, package versions
  results.parquet      output attributes per component per snapshot, natural units
stdout
  ::phase started | built | solving | writing | done, one line each, in order; solver log otherwise
exit status
  0  optimal         3  HiGHS time limit
  2  infeasible      other  runtime error; stderr is the solver log's tail
process
  own process group; --heap-size-hint from memory_limit_bytes; SIGTERM then SIGKILL on cancel or exit
```

Exit 0 places outputs on components, with the objective, solve time and versions in
metadata. Exit 2 is `INFEASIBLE`; exit 3, or a kill while solving, is `TIMED_OUT`; a phase
overrun or any other exit is `SOLVER_ERROR` with the phase or the exit status and last log
lines; a cancel ends the run `cancelled`; `is_provisioned()` false before the run is
`SOLVER_NOT_PROVISIONED`.

### Risks

- **Schema churn:** exact pins, the drift check, refusal at import.
- **Cold start:** precompiled package images, a start-up allowance separate from
  `time_limit`, a measured bound (decision 42).
- **Image size:** the `-sienna` image adds about a gigabyte; the spike measures it.
- **Two kinds of solver in one worker:** the launcher owns the child's memory, scratch
  space, time and shutdown.
- **HDF5 layout and formulation names:** settled by the spike before rungs 6 and 8.
- **Unreleased upstream:** the runtime pins Sienna branches by tree hash. Upstream can
  change the format before a release; a bump that changes the schema version is refused
  at import with `unsupported-schema-version` until the pin of `power-openapi-models`
  moves with it.
- **Unreachable objects after a refused save (accepted):** the git warehouse writes a
  version's attachment blobs before it compares them with the cap, so a save refused over
  the cap can leave unreachable objects in the repository. `git gc` removes them.
- **Shared changes:** attachments, the ending of a solve's processes and preflight each
  land in their own rung, so a Sienna PR never carries a core change.

**Changed after the spike:** the image adds about 2 GB (finding 8); the HDF5 layout and
the formulation names are settled (findings 3 and 4); the unreleased-upstream risk is new
(finding 1).

**Changed for #901:** the solve process, not the launcher, owns the memory limit, the
scratch directory and the ending of every process a solve starts. The launcher owns the
runtime's phases and allowances. A Sienna solve holds two processes, the solve process and
the runtime, each under the solve memory limit.

**Changed for the runtime image:** without the sysimage (decision 42), the image adds
about 1 GB, not 2 GB; not checked on a built Linux image. On a laptop the runtime is a
container under its own memory limit, not a second process under the solve memory limit
(decision 41).

## Changes by package

- `tz_ps_models`, `tz_ps_ports`, `tz_ps_runner`: `NetworkModel.attachments`,
  `NetworkModel.resolution`, `Framework.list_solve_problems`, the runner's preflight
  refusal, the `FileWriter` port. **Changed for #901:** also `LocalProcessSolver` ending a
  cancelled solve process and every process it started, ending every running solve
  process on stop, and forwarding `ProvisioningGuide`; and `compute.solve_grace_seconds`.
  **Changed for #902:** the cancel itself, `SolveRequest.cancellation` and
  `JobStatus.CANCELLED` come from #902, so these packages gain no `SolveRequest.cancelled`
  and no `FailureReason.CANCELLED` (decision 24).
- Warehouse adapters: attachments in the git and JSON warehouses, with the size cap.
- `tz_ps_composer`, `tz_ps_http`: `Network.write_network_file`, the
  `tz_ps_composer.file_writers` entry point, `network.list_carried()`, the resolution
  setter, the import route's second file part.
- New `tz_ps_sienna`, `tz_ps_reader_sienna`, `tz_ps_writer_sienna`, `tz_ps_sienna_hdf5`,
  `tz_ps_solver_sienna`.
- New `backend/runtimes/sienna/` (Julia project) and `ci_scripts/generate_sienna_registry.py`.
- Shared files: import-linter layers and framework-blind contracts, `root_packages`,
  coverage, `mypy_path`, uv sources, the release manifest's `_NOT_RELEASED`,
  `scripts/serve.sh`, a second image build, and `GLOSSARY.md` (solver runtime, carried data,
  write, attachment, solve preflight problem, and a wider network file).
- `docs/`: the design and PRD, the methodology page, the how-to, the reference,
  known differences and `docs/examples/sienna/`.

## Test plan

The Gherkin for each scenario is in the PRD's F1 to F6.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| F1: a document and its series file import; carried data is kept and named; incompatible, missing-file, mixed-axis, duplicate-name and over-cap documents are refused; a static document imports | `sienna_file_import.feature` |
| F2: the framework lists with its schema version, units conventions and references; a carried type's references are checked | `sienna_components.feature`, framework description features |
| F3: edits save new versions; ids are read-only; limits and base power are checked across conventions; dangling references, including from carried data, block a save; `list_carried()` shows the blocker | `sienna_validation.feature` |
| F4: `c_sys5` matches the direct solve within the parity tolerances; preflight refusals; resolution rules; slacks; time limits and phase overruns; cancellation and shutdown end the runtime; unknown options are refused | `sienna_solve.feature`, the runtime's own suite, launcher tests |
| F5: outputs read back in MW with inputs unchanged; storage balances; an edit clears results; results frames join with PyPSA's | `sienna_solve.feature`, storage fixtures |
| F6: an imported document round-trips through PowerSystems.jl; carried data and forecasts survive edits, solves and restarts; fresh ids; irregular axes and validation problems refuse to write | `sienna_file_write.feature`, RTS-GMLC nightly |
| Attachments save, load, copy, version and survive a solve | `attachments.feature` |
| Preflight, resolution and the ending of a cancelled solve's processes are framework-neutral | runner and ports tests; PyPSA and Calliope suites unchanged |
| A cancel or a stop ends the solve process and every process it started; a cancelled run's job is `JobStatus.CANCELLED`; a stop records no outcome | `run_cancellation.feature` with the solve process stand-ins; `LocalProcessSolver` tests |

## Decisions settled at review

The owner settled these on 20 October 2026, after the epic body was written. They add to
the decisions above and do not reopen them, except where a paragraph says it replaces one.

### Cancellation

- **What cancels a run.** `POST /runs/{id}:cancel` over HTTP and `SolveRun.cancel()` in
  Python. Both call `Runner.cancel(run_id)`. The `Executor` port gains
  `cancel_solve(job_id)` and `stop()`, and neither raises for a job the executor does not
  hold. The route answers 202 with the run resource and a `Location`, because the cancel
  takes effect after the response, as `create_run` answers 202. It answers 404 for an
  unknown run, and 202 with the run unchanged for a run that has already finished. The
  colon action follows the existing `:copy` and `:restore` routes.
- **What a cancelled run shows.** The job fails with the failure reason `cancelled`. The
  HTTP run status maps that reason to `cancelled`, which `RunStatus` already has. The
  network shows `failed`. `JobStatus` and `NetworkStatus` gain no member. In Python,
  `SolveRun.get_status()` answers `JobStatus.FAILED` and `find_outcome().failure_reason`
  answers `CANCELLED`.
- **A cancel that meets the run's completion.** The first terminal outcome recorded wins.
  The run store's guarded write refuses a different second outcome. A runtime that exited
  0 before the signal is a success, and its results are published. A half-written handover
  is never published, because the worker publishes a handover only when `solve` returns.
- **A cancel before the solver starts.** The run ends `cancelled`, and no solve starts. For
  a job that is submitted but not running, the runner records the outcome through the
  guarded write and tells the executor. When the queued step runs, `mark_running` answers
  the terminal status, and the worker returns without calling the solver. No version is
  written, and the network's status does not change, the same as for a solve preflight
  refusal.
- **A cancel while the solver runs.** The executor sets the attempt's `cancelled` event.
  The Sienna solver checks it between log polls. It sends SIGTERM to the runtime's process
  group, SIGKILL after the grace period, removes the run directory and raises
  `SolveError(CANCELLED)`. The worker then publishes the parent with its outputs dropped, as
  it does for any failed attempt. The grace period is decision 18's grace, 30 s by default.
- **Where the events live.** The events are local to the process. The worker keeps one per
  running attempt, keyed by job id, from when it builds the `SolveRequest` until the
  attempt returns. A DBOS step cannot checkpoint an event, so nothing is added to the
  checkpointed `SolveAttempt`.
- **Retries and two runs of one network.** The Sienna solver never raises
  `TransientSolveError`, so there is no retry in the process; recovery after a crash rests
  on the sweep. Each attempt has its own run directory, keyed by solve id and attempt. Two
  runs of one network at once are allowed, as for PyPSA.
- **Windows.** The launcher starts the runtime with `CREATE_NEW_PROCESS_GROUP`, sends
  `CTRL_BREAK_EVENT`, then calls `TerminateProcess` after the grace period. If the runtime
  starts child processes, the owner revisits a Windows job object. The spike findings
  below record what the runtime starts.
- **Shutdown.** No package installs a SIGTERM or SIGINT handler, because uvicorn owns the
  signals under `serve`. This replaces the signal handlers of decision 24. A role
  interface `StoppableSolver.stop()` sits in `tz_ps_ports`, and `SolverRegistry.stop()`
  calls it on every solver that has it. `stop_runner()` calls `executor.stop()` first,
  which sets every running solve's event, then the registry's `stop()`, then
  `stop_durable_runner()`. The launcher keeps its `atexit` hook for an exit that skips the
  composition root. An abrupt kill relies on the sweep (decision 33).
- **The run directory.** It is `<spill directory>/sienna-runs/<solve id>-<attempt>/`, with
  mode 0700, and it is removed when the attempt ends, whatever the outcome. A directory
  left after a crash is swept when the solver is next constructed, under the spill
  directory only. A full disk or an unwritable spill directory is a `solver_error` that
  names the directory.
- **The solver log.** The run store's existing log cap applies. The log is not scrubbed of
  the run directory's path.

**Changed for #901:** a solve runs in a solve process (decision 24), so these replace the
bullets above where they differ:

- **What cancels a run.** The `Executor` port gains `cancel_solve(job_id)` only. It has no
  `stop()`, because a stop sets no event.
- **A cancel while the solver runs.** The executor sets the attempt's `cancelled` event in
  the API process. `LocalProcessSolver` sees it while it waits for the response, sends
  SIGTERM to the solve process's group, SIGKILL after the grace period, removes the solve's
  directory and raises `SolveError(CANCELLED)`. A response that arrives before the cancel
  is taken, so the first outcome still wins. The event does not travel in
  `SolveRequestRecord`.
- **Windows.** The API process holds each solve process in a job object, and a cancel
  terminates the job. Every process in the solve process ends with it, so whether the
  runtime starts children no longer changes the design.
- **Shutdown.** `LocalProcessSolver` is a `StoppableSolver`: its `stop()` ends every solve
  process it started that still runs, and returns when they have ended or the grace period
  has passed. `stop_runner()` stops DBOS first and then calls the registry's `stop()`, so
  no stopped attempt records an outcome and DBOS solves the run again at the next start.
  The Sienna launcher keeps no `atexit` hook.
- **The run directory.** It is `<spill directory>/sienna-runs/<uuid>/`, mode 0700. In a
  solve process the spill directory is the solve's own directory, which `LocalProcessSolver`
  removes when the solve ends and `discard_left_solve_directories` removes at start-up, so
  the Sienna solver sweeps nothing when it is created. `SolveRequest` holds no attempt
  number, and the solve's own directory is already unique to the attempt.
- **Retries and two runs of one network.** The Sienna solver never raises
  `TransientSolveError`, so there is no retry in the process. After a crash, DBOS solves
  the run again at the next start, and `discard_left_solve_directories` removes the solve
  directories the crash left. Two runs of one network at once are allowed, as for PyPSA.

**Changed for #902:** the owner decided on 2026-11-04 that the run cancel of #902 is the
contract (decision 24), so these replace the bullets above where they differ:

- **What cancels a run.** `POST /runs/{id}/cancel` (`cancel_run`) over HTTP and
  `SolveRun.cancel()` in Python. Both call `Runner.cancel(run_id)`, which records the
  cancel with `RunStore.mark_cancelled` and then calls `Executor.cancel_solve(job_id)`. The
  DBOS executor cancels the run's workflow with `DBOS.cancel_workflow`. The route answers
  202 with the run resource. It answers 404 for an unknown run, 409 `run-finished` for a
  run that succeeded or failed, and 409 `run-writing-results` for a run that began to
  write its results. A cancel of a cancelled run changes nothing. There is no
  `POST /runs/{id}:cancel` route.
- **What a cancelled run shows.** The job's status is `JobStatus.CANCELLED`, with no
  failure reason, and the HTTP run status is `cancelled`. `FailureReason` gains no member.
  A read of the run's results answers 409 `/problems/run-cancelled`. No version is
  written, and the network's status does not change.
- **A cancel that meets the run's completion.** A cancel is refused once the run began to
  write its results, so a cancelled run never has a result version. A solve that returns
  after the cancel was recorded does not change the outcome: the cancel stands.
- **A cancel before the solver starts.** `cancel_solve` takes the job off its queue, and
  no solve starts.
- **A cancel while the solver runs.** The solver sees the cancel through
  `SolveRequest.cancellation`. `LocalProcessSolver` asks it every
  `durable.cancel_poll_seconds`, default 1 s, in the API process while it waits for the
  response. When it answers true, `LocalProcessSolver` ends the solve process's group or
  job: SIGTERM, then SIGKILL after `compute.solve_grace_seconds`. It removes the solve's
  directory and raises `SolveCancelledError`. A solver that solves in the calling process
  may ignore the cancellation, and its solve then runs to its end with no effect on the
  outcome. The worker keeps no event for an attempt, and nothing about the cancel travels
  in `SolveRequestRecord`.
- **Shutdown.** A stop is not a cancel. `stop_runner()` stops DBOS first and then calls
  `SolverRegistry.stop()`, which calls `StoppableSolver.stop()` on `LocalProcessSolver`.
  That ends every running solve process's group with the same grace period and records no
  outcome.
- **The memory ceiling.** A solve over its memory ceiling is killed with SIGKILL at once,
  with no grace period.

### Solve preflight and the time axis

- **The preflight call.** `Framework.list_solve_problems(model) -> list[str]` has a default
  on the protocol class that answers `[]`, as `list_network_problems` has. The runner reads
  the submitted version's model and asks the framework before it dispatches, so a caller
  that submits a `NetworkRef` directly is checked too. Any problem records the outcome
  `INVALID` with the problems joined in the detail, and nothing is dispatched. A preflight
  refusal publishes no version, and the network's status does not change.
  **Changed at rung 3:** the runner reads the submitted version's whole model only for a
  framework whose class overrides `list_solve_problems`, because reading it for every run
  broke the solve memory bound. PyPSA and Calliope make no such read. Sienna overrides it,
  so every Sienna run pays one read of the model, attachments included, at submit.
- **The stored resolution.** `NetworkModel.resolution` is left out of the stored document
  when it is unset, so a PyPSA or Calliope document gains no key.
- **`Network.set_time_axis(snapshots, *, resolution=None)`.**
  - With no resolution, it behaves as the `timesteps` setter does now, including the
    refusal while an input series is held.
  - With a resolution, every label must be a timestamp, the labels must ascend, and the
    value must be a positive fixed duration of days, hours, minutes and seconds.
  - With a resolution and the same number of snapshots, every series is kept by position,
    on every framework. A change of the resolution alone is always allowed.
  - With a resolution and a different number of snapshots while a series is held, it
    refuses as the setter does now.
  - The existing setter and `PUT …/timesteps` without a resolution keep today's rules.
- **A refused resolution.** A `ComposerError` beside `TimestepsSliceRefusedError`, mapped
  to 422 `validation-failed` with an entry at the field. It is a `ValueError` subclass, so
  decision 36's "`ValueError` in Python" holds. A resolution given with labels that are not
  timestamps is refused with the same error.
- **The resolution in the handover.** The input handover carries the resolution when it is
  set, or infers it from the first gap when every label is a timestamp. Otherwise it
  carries none. A Sienna network whose resolution cannot be inferred has the "needs a
  resolution" solve preflight problem.

### Refusal and error types

- **Import refusals** use the existing `LoadFailureReason` members, with the slug and the
  names in the detail. `missing-series-file` is `FILE_NOT_FOUND`. Every other import slug,
  such as `unsupported-schema-version`, `mixed-time-axes`, `unsupported-resolution`,
  `duplicate-component-name` and `carried-data-too-large`, is `UNREADABLE_CONTENT`. A scenario's "refused with reason X"
  reads as the slug in the refusal's detail.
- **A series file name that is not a basename** is refused before anything is opened, as
  `UNREADABLE_CONTENT` naming the value.
- **An HDF5 external link or virtual dataset** refuses the import, naming the link.
- **A component of a modelled type that `power-openapi-models` cannot validate** refuses the
  import, with the validation error in the detail. It is not carried.
- **A write refusal** is a typed error beside the `FileWriter` port in `tz_ps_ports`. The
  write slugs are `irregular-time-axis`, `missing-time-axis` (a series on an axis with no
  timestamps or no resolution), `unwritable-target` (a directory, a read-only file, an
  unwritable directory, or a path that names its own series file), `missing-series-array`
  and `write-failed` (an `OSError` while writing). Each carries the path.
- **The attachment cap refusal** is a typed error in `tz_ps_datawarehouse` that names the
  total and the cap in bytes.
- **A Sienna id in a merge patch** is 422 `invalid-component-attributes` at that attribute.
- **A write for a framework with no writer installed** raises the `ImportError` that
  `get_file_loader` raises for a missing loader, naming the framework and its extra.
- **`solver_options`** has only its keys checked, as for PyPSA. HiGHS reports a bad value,
  which is a `solver_error`.

### Sienna ids

- A component gets its Sienna id when it is added to the network, not when the network is
  written. This replaces PRD F3's scenario "A component created in Composer has no Sienna
  id until it is written".
- The id is one above the larger of the network's counter and the highest id among
  modelled and carried components. Adding it raises the counter.
- A write copies the ids it finds, so every write of one version gives the same ids.
- A freed id is never reused. The counter is kept per network, across every version and
  after a restore, so a component added after a restore never gets an id that a discarded
  later version gave out. A model saved onto an older parent gives ids from that parent's
  counter, so its version and a sibling can give the same id; the next add on either
  line gets an id above both.
- The counter is `NetworkModel.id_counters: Mapping[str, int]` in the version document,
  left out when it is empty. On every write, the warehouse sets each counter to the larger
  of the incoming value and the current version's value. The write paths that copy the
  parent's document carry it with no extra code.
- The id is declared read-only with `ParameterType.is_read_only`.

### Attachments and their storage

- `NetworkModel.attachments` is left out of `model_dump` and of equality, so the stored
  document never holds the bytes.
- The git warehouse stores each attachment as a blob at `attachments/<name>` in the
  version's tree. The JSON warehouse stores each as a file at `<name>` in an
  `attachments-<hex>` directory beside `network.json`, and `network.json` has an
  `attachments` key that names the directory. A save writes a fresh directory, then the
  document that names it, then removes the previous directory, as it does for series
  partitions, so a failed save leaves the previous version whole.
- A write of a whole model writes the model's bytes, and git stores equal bytes as one
  blob. Every other write path (solve publish, series change, time-axis change, constraint
  change) copies the parent commit's `attachments/` entries by blob sha and reads no
  attachment byte.
- A version stored before attachments existed has no `attachments/` entry and loads with
  none.
- `Network.solve` saves before it solves when the model differs from the saved document.
  That check also compares a digest of the attachments, because `model_dump_json()` no
  longer sees them.
- An attachment name is segments separated by `/`. Each segment starts and ends with
  `a-z` or `0-9` and holds only `a-z`, `0-9`, `.`, `_` and `-`. An empty segment, `.`,
  `..`, a leading `/` and any other character are refused with an
  `InvalidAttachmentNameError`, a `ModelsError`, naming the name.
- The cap is `storage.attachment_cap_bytes`, read by the composition root and passed to each
  adapter as a constructor argument. It applies to the total bytes of a version's
  attachments. The warehouse checks it only when a save adds or changes an attachment, by
  name and blob sha, so a lowered cap never makes an existing network unsavable. An import
  is checked when its first version is written. A copy into another project is a first
  version and is checked as an import is. A MB in a scenario is 1,000,000 bytes.
- The cap's default is 256 MB (256,000,000 bytes), set after the spike measured
  RTS-GMLC's carried size.

### The parts of an HTTP import

- The parts are `file`, then an optional `series_file`. Each part counts against
  `max_import_bytes` on its own, and is staged as its own `<uuid>.nc`.
- A `series_file` part before `file` is a 422 that says the file part must come first. A
  series part with no document gets today's "no file part" refusal.
- Only a Sienna import refuses a part it does not expect: a 422 naming the part, before
  anything is staged. The route decides by the loader's capability, a `SeriesFileLoader`,
  not by the framework's name. PyPSA and Calliope imports keep skipping extra parts.
- The carried data cap applies after the upload, when the reader knows the carried bytes.
- A new revision in each run store, SQLite and PostgreSQL (the Sienna revisions), adds two
  nullable columns to `imports`, `staged_series_file` and `series_file_name`, with a
  `downgrade` that drops them. `ImportRequest` gains both as
  optional fields, so an import the previous build recorded still parses and runs.

### PostgreSQL

Attachments on the PostgreSQL warehouse are out of scope for this release. That warehouse
stores components but not a version's attachments, `resolution` or `id_counters`, and a save
there drops them. A Sienna network loses its carried data and its id counter, so a freed
Sienna id can be given again. A PyPSA or Calliope network loses a resolution a client gave
it. The how-to and the reference say that a Sienna network cannot be saved on a PostgreSQL
warehouse. #1190 stores all three there.

### Other decisions

- **Writing.** A network is written at the schema version it was read at, with
  `write_document(schema_version="source")`. `Network.write_network_file(path)` validates
  first. The writer writes both files to temporary names in the target directory, the HDF5
  file first and the document last, and moves each into place with `os.replace`, so a
  failure leaves neither. An existing file is replaced. A read-only target or a directory is
  refused, naming the path. A SingleTimeSeries on a modelled component that Composer does
  not model (not f64, or shaped) is carried, and the writer restores it to its component
  by Sienna id.
- **PowerSystems.jl reads in tests.** They run in a CI job with Julia. A pytest marker
  `julia`, declared beside `slow`, selects them; its description names the CI job. The
  Python job runs `-m "not julia"`, and the Julia job runs `-m julia`.
- **`provision sienna`.** It pulls the runtime image that `backend/runtimes/sienna/pins.toml`
  names by digest, and builds nothing ("Decisions settled for the runtime image"). The
  Julia packages in the image come from the committed `Manifest.toml`.
- **The runtime's version.** The image tag `<wheel version>-sienna` ties the runtime to the
  wheel. There is no check of the runtime's `Project.toml` version.
- **The release wheel.** The release manifest check also checks that the wheel depends on
  neither `power-openapi-models` nor `h5py`.
- **No capability for Sienna solves.** An unprovisioned run fails with
  `solver_not_provisioned` and the remedy, and the frontend shows a failed run.
- **`list_carried()` is Python only** in this release. It gets no HTTP route.
- **The carried-reference rule** has no cost bound in this release. Its time is measured on
  RTS-GMLC when the framework package lands, and recorded.
- **The contract additions are additive:** `resolution` and the second import part. Each
  lands with its rung, and the frontend client is regenerated in the same pull request.
  The cancel route and the `cancelled` run status come from #902.
- **Structured attributes.** An attribute whose schema is an object of scalar fields, such
  as a limits pair, is one scalar attribute per field, named `<attribute>_<field>`
  (`active_power_limits_min`). Any other object, array or choice of objects, which in
  schema 0.2.0 is `operation_cost` alone, is one text attribute holding its canonical JSON.
- **Nameless components.** The import names an `Arc` `arc-<id>` and a `TransformerCircuit`
  `transformer-circuit-<id>`, from the Sienna id, because the document gives them no name.
- **Series.** A Sienna series is held in the family `series[name=<series>]`, beside the
  constant the formulation multiplies it by. Decision 37's association fields are the
  family `series_info[name=<series>,field=<field>]`. Two series of one name on one
  component refuse the import.
- **Decision 6's ratings.** `rating` is positive; `rating_b` and `rating_c` are not
  negative, since zero means not set.
- **The framework page.** Sienna on the frameworks page is checked through the API it
  renders, because the frontend names no framework.
- **References.** Every Sienna reference to a modelled type is required, as PyPSA's
  references that a solve needs are. A modelled reference to an id the document does not
  model imports as it stands, as a dangling PyPSA reference does: it holds the placeholder
  `id-<the id>`, and `validate()` reports it, so a save, a write or a run is refused until
  it is put right.

### Conventions the owner chose

- **An optional capability is a method or a role interface, never a branch on a framework's
  name.** A capability that only some frameworks or solvers have is a method with a default
  on `Framework`, or an optional role interface beside `Solver` or `FileLoader`, checked
  with `isinstance`, as `SolveOptionsBuilder` is. This keeps the "composer does not know
  about frameworks" and "runner does not know about frameworks" contracts true.
- **The launcher's settings** (the start-up allowance, the grace period, the writing
  allowance and the maximum solve time) reach a solver as a typed, framework-neutral
  `RuntimeAllowances` group inside `SolverDependencies`. The composition root reads it from
  a group in the `compute` section. PyPSA and Calliope ignore it.
  **Changed for #901:** the grace period is `compute.solve_grace_seconds`, beside
  `compute.solve_memory_limit_bytes`, because the solve process uses it too. The
  composition root builds `SolverDependencies` with one function for the API process and
  for the solve process, so both solvers get the same allowances.
- **`Framework.version`** is the upstream version the framework's registry artefact was
  generated from. The contract's description of the field is reworded to say so.
- **A read-only input attribute** is declared with `ParameterType.is_read_only: bool =
  False`, beside `is_output_field`. The flag reaches the contract's parameter type.
- **The remedy for an unprovisioned runtime** comes from a role interface
  `ProvisioningGuide.find_provisioning_remedy() -> str` on the solver. The worker appends it to
  its fixed detail when the solver has it, so PyPSA and Calliope keep their detail.
  **Changed for #901:** the worker reaches each solver through `LocalProcessSolver`, so an
  `isinstance` check there never sees the solver inside. `LocalProcessSolver` forwards
  each role interface it knows, with a neutral answer when the solver inside lacks it, as
  it forwards `build_solve_options`. `find_provisioning_remedy()` answers `str | None`, and
  `None` adds nothing to the detail. The role interface, the worker's change and the
  forwarding land in rung 3 with a stub solver, so the Sienna rung carries no
  framework-neutral change.
- **Process launching in `tz_ps_sienna`** is forbidden by an import-linter contract that
  names `h5py`, `juliacall`, `subprocess` and `multiprocessing`, and by a scan in
  `tests/test_import_contracts.py` for the `os` process functions, with a test that the
  scan finds a planted call.
- **The series file reaches the reader** through a role interface
  `SeriesFileLoader.load_with_series_file(document, series_file, *, series_file_name)`.
  `FileLoader` does not change. The Python path, `load_network_file(path)`, finds the series
  file beside the document by the name the document gives.
- **`tz-ps-composer provision <framework>`** finds its installer through a role interface
  `Provisioner.provision()` on the framework's solver, built through the existing
  `tz_ps_runner.solvers` entry point. A framework whose solver has none is refused.
  **Changed for #901:** the command creates the solver from the entry point's factory
  itself, not through `build_solvers`, so the solver is not wrapped in a
  `LocalProcessSolver` and provisioning runs in the command's own process.
- **The registry generator's source** is the pinned `power-openapi-models` distribution if
  it ships the schema file, and otherwise the file vendored into the repository with its
  checksum. The distribution does not ship it, so the release asset is vendored (decision
  11).
- **The default of `storage.attachment_cap_bytes`** comes from RTS-GMLC's measured carried
  size, with a margin the owner states. It is 256 MB (decision 23).
- **Each new package joins the shared lists in the rung that adds it:** the import-linter
  layers and framework-blind contracts, `root_packages`, `_NOT_RELEASED` and
  `scripts/serve.sh`.
- **The `-sienna` image is a build target** in the root `Dockerfile`, added before the final
  stage, so a build with no target still builds the main image unchanged.

### Decisions settled after the spike

The owner settled these on 20 October 2026, from the spike findings below. Part 1 carries
each where it changes a decision.

- **Upstream pins.** The runtime pins PowerSystems.jl `psy6`, InfrastructureSystems.jl
  `IS4`, PowerOperationsModels.jl and InfrastructureOptimizationModels.jl by git tree hash
  in the committed `Manifest.toml`, and a person bumps them by hand in a reviewed commit.
  The pins are in "Pinned upstream versions" below. The risk is that upstream changes the
  format before a release. A bump that changes the schema version also moves the exact
  pin of `power-openapi-models`; until both move, a document at the new version is refused
  at import with `unsupported-schema-version` (decision 9), and the registry drift check
  fails on the mismatch (decision 11).
- **Transformers.** Thirteen modelled types: `TransformerCircuit` beside
  `TwoWindingTransformer` (decision 3).
- **Slacks.** Reference-bus slacks only, read back on each reference `ACBus` (decision 10).
- **Shared forecast arrays.** On write, the writer points each
  `DeterministicSingleTimeSeries` row at its series' new array (decision 4).
- **The HDF5 file.** The reader and writer use `h5py`, and Composer writes InfraStore's
  layout itself, data format 0.19.0 (finding 3). A change of InfraStore's
  `data_format_version` is a change Composer must follow. The tests that read a written
  file with PowerSystems.jl catch a bump that Composer has not followed.
- **The registry source.** The whole `schemas-v0.2.0.tar.gz` release asset, vendored with
  its SHA-256 `e2e85552a79ebad7ca1cf53917908ce6f01151acb2f8981ccaebd9694933767f`
  (decision 11).
- **The attachment cap.** 256 MB, 256,000,000 bytes (decision 23).
- **The cold-start bound.** Without a sysimage, in a container on this Mac, c_sys5 reaches
  `::phase solving` 145 s after launch on a cold file cache and 66 s on a warm one, and
  exits after 170 s and 89 s. The cold-start bound is 300 s from launch to `solving`, the
  start-up allowance's default, and 360 s from launch to exit, which leaves 60 s for the
  first `solve!`'s compilation and the writing (decision 42).
- **The corrections to decisions 3, 8, 14 and 37**, and to the other places the findings
  contradict, are applied in part 1 and in the PRD.

### Decisions settled after #901

#901, "Run each solve in its own process, with a memory limit", merged on 20 October 2026,
after the decisions above. It runs each solve in a solve process that `LocalProcessSolver`
starts and ends, under `compute.solve_memory_limit_bytes`, and adds the failure reason
`out_of_memory`. The owner settled these from it. Part 1 carries each where it changes a
decision.

- **Who ends a solve's processes.** `LocalProcessSolver`, for every framework. The solve
  process leads a process group of its own on POSIX and is held in a job object on
  Windows. A cancel, a stop and the end of the API process each end the whole group or
  job, and the Sienna launcher starts the runtime inside it (decisions 18 and 24). A
  cancel and a stop give the group the grace period. A solve over its memory ceiling is
  killed with SIGKILL at once.
- **A stop is not a cancel.** A stop ends every running solve process and records no
  outcome, and DBOS solves the run again at the next start. Only a cancel ends a run
  `cancelled`.
- **The grace period** is `compute.solve_grace_seconds`, default 30 s, read by the
  composition root into `SolveProcessSettings` and into the runtime allowances.
- **Role interfaces through `LocalProcessSolver`.** It forwards each one it knows, with a
  neutral answer when the solver inside lacks it, as it forwards `build_solve_options`.
- **The memory limit on the runtime.** The runtime inherits the solve process's limit:
  `RLIMIT_DATA` on POSIX, where a child keeps its parent's limits, and the job object's
  per-process limit on Windows, where a child joins its parent's job. #901 sets the hard
  limit equal to the soft limit, so the launcher cannot raise it. The limit is per process,
  so a Sienna solve can hold up to about twice `compute.solve_memory_limit_bytes`, and the
  sizing rule in `backend/README.md` counts two processes for a Sienna solve. Rung 8 checks
  on macOS, Linux and Windows that the runtime starts and solves c_sys5 under the inherited
  default limit. If it does not, the owner decides again before rung 9.
- **The heap size hint** stays `SolveLimits.memory_limit_bytes`.
- **No process records.** As decision 33 now reads. A runtime left by an API process and a
  solve process killed at once is an accepted risk, recorded as a follow-up issue.
- **The runtime's out-of-memory exit.** The runtime catches `OutOfMemoryError`, writes it to
  stderr and exits 4. The launcher maps exit 4 to `FailureReason.OUT_OF_MEMORY`, and a
  runtime ended by SIGKILL to `solver_error` with a detail that names the out-of-memory
  killer as the likely cause, in #901's words.
- **The solve runtime entry point.** `tz_ps_solver_sienna` declares
  `sienna = "tz_ps_solver_sienna.solve"` in the `tz_ps_composer.solve_runtimes` group in
  the rung that declares its `tz_ps_runner.solvers` entry point, rung 8, because a test
  fails when a solver has no solve runtime.
- **Changed for #902:** `FailureReason` gains no `cancelled` member, because a cancelled
  run's job is `JobStatus.CANCELLED` (decision 24).

### Decisions settled for the runtime image

The owner settled these on 29 October 2026, after rungs 1 to 10 were built and pushed for
review. They reverse decision 1 and change decisions 17, 18, 24 and 33. Decisions 39 to 42
below settle what the reversal left open. Rungs 8 and 9 are rebuilt to them.

- **Decision 1 is reversed.** The Sienna solver runtime is an OCI image, not a `julia`
  that each machine provisions. The `sienna-runtime` workflow builds it for `linux/amd64`
  and `linux/arm64` on GitHub-hosted Linux runners, pushes one multi-architecture manifest
  to GHCR, and `backend/runtimes/sienna/pins.toml` pins that manifest by digest.
- **On a laptop, Composer runs the runtime as a container through the Docker CLI,** which
  Podman also provides. The run directory is bind-mounted into the container.
- **`tz-ps-composer provision sienna` pulls the pinned image.** It builds nothing. A
  Sienna version bump is a new image and a new digest in `pins.toml`, in a reviewed commit.
- **The runtime protocol does not change:** the three input files in the run directory,
  `::phase` lines on stdout, `result.json` and `results.parquet`, and the exit status. Only
  the command that starts the runtime and the way it is ended change.
- **The `-sienna` image copies the Julia install and the depot from the runtime image**
  (`COPY --from`) and does not build them. There is no sysimage (decision 42). The
  Dockerfile's `sienna-instantiate` and `sienna-sysimage` stages go. How the hosted image
  starts the runtime is decision 40.
- **The licence boundary of decision 2 holds.** The runtime is still a separate program
  that talks to Composer only through files and an exit status. GenX (GPL-2.0) takes the
  same shape from its start: an image built and distributed from its own repository.

Reasons:

- One build of the runtime, on free hosted runners: the repository is about to become
  public, which gives 4 vCPU and 16 GB on both Linux architectures. There is no macOS or
  Windows build, so no self-hosted Mac runner for the runtime.
- No user builds the runtime. Today a provision takes 20 to 25 minutes (finding 8).
- GenX gets a separately distributed image from the start.
- The hosted image stops rebuilding what the runtime image already holds.

**What this replaces.** Decision 1's rejection of "an OCI launcher that runs `docker run`"
was for Cloud Run, which gives a container no Docker socket. That reason still holds for the
hosted service (decision 40), not for a laptop. The rebuild of rungs 8 and 9 changes
these parts of the design:

- decision 17, the image, and the Dockerfile stages it names;
- decision 18 and "Decisions settled after #901": on a laptop, the runtime no longer
  inherits the solve process's memory limit, because the container is a child of the
  container daemon, not of the solve process (decision 41); in the `-sienna` image it still
  does (decision 40);
- decision 24: a cancel ends the solve process's group or job, which ends the `docker`
  client but not the container (decision 41);
- decision 33: process records come back as container labels (decision 41);
- "The runtime protocol, as the spike found it": the `process` block.

### 39. The laptop prerequisite - **Decided**

A laptop needs a container runtime to solve a Sienna network. PyPSA and Calliope do not.
The question is which container CLIs Composer supports, how a missing one is reported, and
what the README says.

- **Option A: the Docker CLI only.** Composer runs `docker`. Docker Desktop, Colima,
  OrbStack, Rancher Desktop and Podman's `docker` alias all provide it. One command to
  test. A Podman user without the alias sees "no container runtime".
- **Option B: Docker, then Podman.** Composer looks for `docker` on `PATH`, then
  `podman`, and a config key `sienna.container_cli` overrides the search. The two take the
  same arguments for everything the launcher uses (`run`, `stop`, `ps`, `pull`,
  `image inspect`, `--label`, `--memory`, `-v`). The differences are in ownership of bind
  mounts (rootless Podman maps the container's root to the user) and in the daemon check.
- **Option C: B, and Apple's `container`.** Apple's CLI runs each container in its own
  light VM on macOS 26 and Apple silicon only. Its arguments differ, so it needs a second
  command builder and a second set of tests.

How a missing runtime is found and reported, for every option. `is_provisioned()` is false
when any of these fails, and the run fails `solver_not_provisioned` with a detail that names
the remedy:

| Check | Remedy in the detail |
|---|---|
| No container CLI on `PATH` | Install Docker Desktop or Podman. |
| The CLI is found but its daemon or VM does not answer (`docker version` fails) | Start Docker Desktop, or `podman machine start`. |
| The pinned image is not present (`docker image inspect <name>@<digest>` fails) | Run `tz-ps-composer provision sienna`. |

The checks start a process and can take a second when the daemon is slow, so the answer is
cached for a short time. There is no capability for Sienna solves ("Other decisions"):
the three cases are details of `solver_not_provisioned`, not capability `reason` slugs. A
capability that reports them would be a contract change. The desktop app has no Sienna
code today; it shows the failed run's detail as it shows any other.

**README wording.** "Run fully locally with no dependency" becomes: "Run fully locally. A
developer can install, run and complete a full workflow on their own machine without cloud
resources. PyPSA and Calliope need nothing else. Sienna needs a container runtime, such as
Docker Desktop or Podman, and one image pull."

**Recommendation:** B. It covers the two CLIs that people use, at the cost of one
`if`, and the config key is the override for a CLI that is in neither place. Apple's
`container` waits until someone asks for it.

Option B. Composer looks for `docker`, then `podman`, and `sienna.container_cli` overrides
the search.

**Decided:** by @jed72, 2026-10-29.

**Who can pull the image.** Decided by @jed72, 2026-11-02. The runtime image on GHCR is
private while `tz-ps-composer` is a private repository, so the image pull needs a login.
Before `tz-ps-composer provision sienna`, a modeller runs `docker login ghcr.io` or
`podman login ghcr.io` once, with a GitHub token that has the `read:packages` scope. A
refused pull names that remedy. The `sienna-runtime` workflow logs in with `GITHUB_TOKEN`
and `packages: read` before it builds the `-sienna` image. While the package is private, an
organisation owner gives each external user of decision 21 read access to the package
before the check after rung 9. Whether to make the package public is decided at Composer's
release. GitHub does not let a public package be made private again.

### 40. The hosted mode - **Decided**

Cloud Run gives a container no Docker socket, so the hosted service cannot start a
container per solve. Today, with the runtime baked in, c_sys5 reaches `solving` 3.6 s after
launch on a warm file cache and 14.2 s on a cold one (finding 8, on an M3 Max; not measured
on Linux or on Cloud Run).

- **Option A: the hosted image keeps the runtime baked in.** The `-sienna` image copies the
  runtime image's files and starts `julia` as a subprocess of the solve process, as now.
  Start time does not change. There are two launch paths: a container on a laptop and a
  subprocess in the image. Both build the same `julia` arguments; only the prefix and the
  way the runtime is ended differ. Each path needs its own tests, and the hosted path keeps
  today's inherited memory limit. There, `compute.solve_memory_limit_bytes` must be at least
  3 GiB: a Sienna run below it is refused before Julia starts.
- **Option B: a Kubernetes Job per solve.** Hosting moves from Cloud Run to GKE. Start time
  is pod scheduling, plus the image pull on a node that does not have it, plus the sysimage
  load. The pull is the largest part: the runtime image is about 2 GB before compression
  (finding 8's estimate). After the first pull on a node, the start is near today's warm
  figure plus scheduling. The run directory cannot be bind-mounted from the API's
  container, so it moves to a shared volume or the object store, and the protocol's "files
  in a run directory" needs a second transport. One launch path everywhere.
- **Option C: a long-lived runtime sidecar with a queue.** Cloud Run runs the runtime as a
  second container in the same instance, and it takes solves from a queue. There is no
  start time after the first solve: the sysimage stays loaded. But one Julia process serves
  many solves, so a crash or an out-of-memory error in one solve ends the others, and the
  protocol changes from one process per run to a request loop. That contradicts "the
  runtime protocol does not change".
- **Option D: a Cloud Run job execution per solve.** Hosting stays on Cloud Run. Each solve
  starts a job execution of the runtime image. Start time is the execution's start plus the
  image fetch. Neither is measured. The run directory moves to the object store, as in B.

**Recommendation:** A. It is the only option that keeps today's start time and the hosted
service as it is, and it is what decision 1 already decided for the image. B and D are
the path when managed compute arrives, and C changes the protocol. The cost of A is the
second launch path, and that cost is small because both paths build the same command.

Option A. The `-sienna` image copies the runtime image's files and starts `julia` as a
subprocess of the solve process. A laptop starts the runtime as a container.

**Decided:** by @jed72, 2026-10-29.

**Changed by decision 42:** the start times above are with the sysimage, and the options
were compared on them. Decision 42 removes the sysimage from the hosted image too, so a
hosted c_sys5 solve starts as decision 42 measures it in a container: 145 s to `solving`
on a cold file cache and 66 s on a warm one, on a Mac. Option A still keeps the hosted
service as it is and adds no start time of its own.

### 41. Ending a runtime, and its memory - **Decided**

A container belongs to the container daemon, not to the solve process's group or job.
When `LocalProcessSolver` ends the solve process's group, the `docker` client ends, and the
container keeps running. If Composer is killed outright, the container keeps running too.
Decision 33 removed process records because the solve process's group ended the runtime.
That is no longer true on a laptop.

**Ending one runtime.** Each container gets a name derived from the solve, such as
`tz-ps-sienna-<solve id>-<run directory name>`, and `--init`, so that Julia does not run as PID 1 and
ignore SIGTERM. A cancel then needs an explicit stop:

- **Option A: the solve process stops it.** The solve process handles SIGTERM, runs
  `docker stop --time <grace> <name>`, and then exits. A SIGKILL at the end of the grace
  period stops nothing, so a sweep (below) is still needed.
- **Option B: the API process stops it.** `LocalProcessSolver` ends the solve process's
  group as now, then asks the solver to end what the solve left outside the group, through
  a new role interface that it forwards as it forwards `build_solve_options`. For Sienna
  that is `docker stop --time <grace> <name>`. The API process outlives the solve process,
  so this works after a SIGKILL too.

**Sweeping what is left.** Each container carries labels in place of decision 33's
process records: `tz-ps-composer.runtime=sienna` and labels that name its owner. At
start-up, Composer lists the containers with this owner's labels
(`docker ps --filter label=...`) and stops each one. The daemon keeps the labels, so
`discard_left_solve_directories` cannot delete them, which was decision 33's objection to
process records. The details below say which labels name the owner.

**Memory.** The runtime no longer inherits `RLIMIT_DATA` or the job object's limit. The
container gets `--memory` and `--memory-swap` with the same value, which the kernel enforces
through the container's cgroup. The daemon then reports an out-of-memory kill as
`State.OOMKilled` in `docker inspect`, so a kill maps to `out_of_memory` with certainty,
not to `solver_error` with a guess, as now.

- **Option M1:** the container's limit is `compute.solve_memory_limit_bytes`, as now. The
  runtime's 3 GiB minimum then stays on a key that also sizes every framework's solve
  process.
- **Option M2:** a new key, `sienna.runtime_memory_limit_bytes`, default 4 GiB. A value
  below 3 GiB is refused when the Sienna solver is built at start-up, so the solver is not
  loaded and the log says why. The minimum is there because c_sys5 peaks at about 2.2 GiB
  (the spike's container runs). The solve process then needs only what a PyPSA solve needs.

The sizing rule in `backend/README.md` changes. On Linux, the container's memory still
comes from the same machine, so a Sienna solve still counts as two parts: the solve process
under its limit and the container under its own. On macOS and Windows, the container runs
inside the container runtime's VM, so its memory counts against the VM's size, not against
the host's limit for Composer; the README must say to size the VM.

**Recommendation:** B with the sweep, and M2. B ends the container even after a SIGKILL of
the solve process, and the sweep handles an API process that was killed too, which is the
follow-up issue's accepted risk today. M2 keeps a Julia-specific minimum off every solve.

Option B with the sweep, and M2. `LocalProcessSolver` stops a solve's container after it
ends the solve process, through a role interface it forwards. Containers carry the owner
labels, and Composer sweeps them at start-up. The container's limit is
`sienna.runtime_memory_limit_bytes`, default 4 GiB. A value below 3 GiB is refused when the
Sienna solver is built at start-up, so the solver is not loaded and the log says why.

**Decided:** by @jed72, 2026-10-29.

The owner settled the details on 30 October 2026, before rung 9 was rebuilt:

- **The role interface is `DetachedRuntimeSolver`,** with `discard_solve_runtimes(solve_id)`
  and `discard_left_runtimes()`. `LocalProcessSolver` calls the first after each solve
  process ends, whether the solve succeeded or failed.
- **The labels name the owner by its host and its storage root, not by PID and start
  time:** `tz-ps-composer.runtime=sienna`, `tz-ps-composer.host`,
  `tz-ps-composer.spill-directory` and `tz-ps-composer.solve-id`. The storage root lock
  lets one Composer at a time use a spill directory. So at start-up, after `discover()`,
  `build_solvers` ends every container with this host and spill directory: an earlier
  Composer left it. There is no timer and no `psutil`. A container on another host, or on
  another storage root, is never stopped.
- **A container runs without `--rm`.** With `--rm` the daemon deletes the container when it
  exits, and `State.OOMKilled` can no longer be read. After the container exits, the solve
  reads `State.OOMKilled` with `inspect`, then removes the container with `rm --force`.
- **A solver reads its own config section.** `SolverDependencies.config` holds the top-level
  config section named for the framework, as written, and the Sienna solver checks it with
  its own model: `sienna.container_cli` and `sienna.runtime_memory_limit_bytes`. The
  composer knows no framework's settings.
- **The container runs as the host user,** because the run directory is the host user's
  alone (0700): `--user <uid>:<gid>` for Docker, `--userns=keep-id` for Podman, and nothing
  on Windows.

**Measured before rung 9 is rebuilt,** with Docker Desktop 29.7.2 on this Mac
(`linux/arm64`), in a container from a runtime image without a sysimage:

- **Container start:** decision 42.
- **A 0700 run directory that the host user owns, bind-mounted:** the solve read its inputs
  and wrote its results as root, as uid 10001 and as the host user's uid. On the host, the
  results belong to the host user, and the host user can delete the directory each time.
- **RTS-GMLC read with PowerSystems.jl's `from_file`** (a 710 KB document and a 5.2 MB HDF5
  file): 0.17 to 0.23 s through the bind mount and 0.17 to 0.18 s from the image's own file
  system. The first read in a process takes about 20 s, which is compilation.
- **Not checked:** Podman rootless, Docker on Linux (where `--user <uid>:<gid>` is likely to
  be needed) and Windows. GitHub's Windows runners cannot run Linux containers.

### 42. No sysimage - **Decided**

The runtime image has no sysimage. Its build instantiates the runtime project and
precompiles the packages, so each package's compiled code is in its package image. The
runtime starts `julia` without `--sysimage`. `build_sysimage.jl` and the `sysimage/`
environment go.

**Why: a sysimage build does not fit a hosted runner,** which has 16 GB. Measured with
Docker Desktop 29.7.2 on this Mac (`linux/arm64`, 14 CPUs):

| Build | Docker VM memory | Result |
| --- | --- | --- |
| PackageCompiler's default CPU targets, other containers running | 16 GB | Killed out of memory after about 13 minutes |
| PackageCompiler's default CPU targets, other containers running | 28 GB | Used all the memory; stopped after 28 minutes |
| Two CPU targets (`generic;neoverse-n1`), nothing else running | 28 GB | 26 GB used after 13 minutes; killed out of memory after 32 minutes |

The process that runs out of memory is the single-threaded PackageCompiler process that
compiles the sysimage's object file. Fewer CPU targets do not reduce its memory. Finding 8
measured a peak of 12.2 GB on macOS with `/usr/bin/time`, which does not count compressed
memory; not checked.

**What it costs.** c_sys5, in a container from the image without a sysimage, on this Mac:

| | First run, cold file cache | Next two runs |
| --- | --- | --- |
| Launch to `::phase solving` | 145 s | 66 s |
| `solving` to `writing` | 17 s | 15 s |
| Launch to exit | 170 s | 89 s |

- **The start-up allowance's default is 300 s,** not 120 s, so a cold first run reaches
  `solving` within it.
- **The first `solve!` compiles, and that time counts against `time_limit`.** The grace
  period of 30 s covers c_sys5's 15 s. A larger system can compile more; not checked.
- **Every solve pays this,** because each solve starts a new process.
- **Memory stays within decision 41's limit.** c_sys5 solved in a container limited to
  3 GiB and to 4 GiB, with a peak of about 2.2 GiB, sampled every 2 s.
- **The cold-start bound is 300 s from launch to `::phase solving`, the start-up
  allowance's default, and 360 s from launch to exit,** in place of the 30 s to `solving`
  that decision 18 names. The 60 s after `solving` covers the first `solve!`'s compilation
  and the writing: c_sys5 took 25 s from `solving` to exit on a cold file cache. The figures
  above are its evidence. The nightly `Sienna runtime` workflow checks the
  bound in the `-sienna` image on a GitHub-hosted Linux runner.

**Follow-up:** a PrecompileTools `@compile_workload` in the runtime project that solves
c_sys5, so the package images hold the compiled code of the solve path. Sienna has
prototyped workloads in InfrastructureOptimizationModels.jl and PowerOperationsModels.jl;
none is merged.

Rejected:

- a larger hosted runner, which is paid;
- building on the self-hosted Mac, which brings back the runner that the reversal of
  decision 1 removes, on a Mac of 36 GB, where the build failed in a 28 GB VM;
- swap on the hosted runner (not measured);
- a sysimage of fewer packages, or without the precompile workload (not measured).

**Decided:** by @jed72, 2026-10-29.

### Named people

- **Licence reviewer:** @jed72. The review covers JuMP.jl's MPL-2.0 licence as well as the
  BSD-3-Clause packages of the runtime. The GPL aggregation question still goes to counsel
  before GenX starts.
- **User-validation owner:** @jed72.

## Left to a later part

- `TooManySeriesFilesError` has no HTTP mapping yet.

## Spike findings

The spike ran on 20 October 2026 on an Apple M3 Max (14 cores, 36 GiB) with macOS 27.0
and Julia 1.13.2. Its scripts, environments and downloads stayed outside the repository.
Each finding gives the answer first, then the evidence, then what the design must change.

### Pinned upstream versions

The Julia packages that read the Sienna document format are on development branches, not
in a release (finding 1). For each, the pin is the git tree hash that the scratch
environment's `Manifest.toml` resolved. The commit is the branch head when the spike cloned
it, for reference.

| Package | Version | Source | Pin |
|---|---|---|---|
| power-openapi-models (Python) | 0.2.0 | PyPI | wheel SHA-256 `57228392dee13800fe46e0b610861b9ea75c11d2197254a2744c3bde45dc5527` |
| SiennaSchemas | 0.2.0 | GitHub release `v0.2.0` | commit `faf0640728da1a9ea735e0a5dc2d399e9f9d2366`; asset `schemas-v0.2.0.tar.gz` SHA-256 `e2e85552a79ebad7ca1cf53917908ce6f01151acb2f8981ccaebd9694933767f` |
| PowerSystems.jl | 5.10.0 | branch `psy6` | tree `da253f1d92a0f6887fc37b412e5ea64da28a922e`; commit `16a5c43915f2a9016daad5bf33ab8ac3fb4913c3` |
| InfrastructureSystems.jl | 3.6.0 | branch `IS4` | tree `ce78b738c6e378d4eb3ebdb52d4de1aa49707692`; commit `bd87a33967b0a7b051ffd198a9ce54d5feb70ea9` |
| PowerNetworkMatrices.jl | 0.24.4 | branch `psy6` | tree `7b8d9e6ffc721f619cf50bc3259599577d28ac0f`; commit `738b070d9363b28b5644af48ace9235075a04bee` |
| InfrastructureOptimizationModels.jl | 0.1.0 | branch `main`, not registered | tree `49c9867c08edccf2024d7f8586de4d22f473e876`; commit `edce3e59b831a408c5e96e2dce40b8458d39ec0f` |
| PowerOperationsModels.jl | 0.1.0 | branch `main`, not registered | tree `b3218702cecbdb9e42c56d1d555448369ffbf5cc`; commit `cfbfa522295e5ba225d059757ad7ad5221a7e4da` |
| PowerSystemCaseBuilder.jl (fixtures only) | 2.4.0 | branch `psy6` | tree `93823c963f573257fc1bf2faa367f1af6ba2058c`; commit `3cf2c5cf8ebd0fe26ee1d34d323dc0015619a2ca` |
| InfraStore.jl | 0.15.0 | General registry | tree `352d0a1aa10bc7178e213f3cc155456921e42d2b` |
| PowerCoreOpenAPIModels.jl | 0.2.1 | General registry | tree `60487836bdbf7dc66ad652ab21789c5e97416597` |
| HiGHS.jl, HiGHS_jll | 1.26.0, 1.15.1+3 | General registry | trees `096cba93cdc8dd80451b7fa1cabfe3f34572f998`, `d4e63f395d10590fcece8d35005dd7b9a4862635` |
| JuMP.jl | 1.32.1 | General registry | tree `c21108220410d7b77d0385c487259abb7e5c97db` |
| Parquet2.jl | 0.2.37 | General registry | tree `aeae7be9cad591ca022544c0b6645f33c3a3e69f` |
| PackageCompiler.jl | 2.4.4 | General registry | build tool only |
| h5py (Python, checks only) | 3.12.1, HDF5 1.12.2 | PyPI | |
| infrastore (Python, not used by the spike's checks) | 0.15.0 | PyPI | |

The released versions the epic names were read but not used: PowerSystems.jl 5.12.4
(commit `03f9639648cc01c62df26836bdc620f2382521ff`), PowerSimulations.jl 0.38.4
(`ca697c8acafa0a478f86858ea691f0135bd88c81`), StorageSystemsSimulations.jl 0.20.0 and
HydroPowerSimulations.jl 0.19.1.

### 1. The document format is read only by unreleased Sienna branches

**Answer.** No released PowerSystems.jl reads a `SystemDocument`. The reader and writer are
on the `psy6` branch, which needs InfrastructureSystems.jl `IS4`. On that line the dispatch
formulations are no longer in PowerSimulations.jl: they are in PowerOperationsModels.jl, on
InfrastructureOptimizationModels.jl, and neither is registered.

**Evidence.**

- PowerSystems.jl 5.12.4, the latest release (17 October 2026), has no `src/openapi/`
  directory and no dependency on an OpenAPI model package (`Project.toml` at
  `03f96396`). The `psy6` branch has `src/openapi/` with `from_file` and `to_file`
  (`src/openapi/file_io.jl`) and depends on `PowerCoreOpenAPIModels` 0.2 and
  `InfrastructureSystems` at `rev = "IS4"` (`Project.toml` `[sources]`).
- The PR the epic cites, PowerSystems.jl #1793, merged into `psy6`, not `main`. So did
  PowerSystemCaseBuilder.jl #238.
- PowerSimulations.jl `psy6` depends on `PowerOperationsModels` and
  `InfrastructureOptimizationModels` from git (`Project.toml` `[sources]`), and has no
  `template_economic_dispatch` and no `EconomicDispatchProblem`. A single-stage dispatch is
  a `DecisionModel` built from a `PowerOperationsProblemTemplate` in
  PowerOperationsModels.jl, as its own tests build one
  (`test/test_model_decision.jl:1-43`).
- The JuliaRegistries General registry has no `InfrastructureOptimizationModels` and no
  `PowerOperationsModels` entry (HTTP 404 for each `Versions.toml`).
- A scratch environment that adds the branches by URL resolves in 49 s and precompiles in
  91 s. It solves c_sys5 (findings 6 and 7).

**What the design must change.**

- The runtime's `Project.toml` names PowerSystems.jl, PowerOperationsModels.jl,
  InfrastructureOptimizationModels.jl, InfrastructureSystems.jl, PowerNetworkMatrices.jl,
  HiGHS.jl and JuMP.jl, with `[sources]` entries for the branches. It does not need
  PowerSimulations.jl, StorageSystemsSimulations.jl or HydroPowerSimulations.jl.
- `provision` resolves the git packages from the committed `Manifest.toml`, so it needs
  network access to GitHub as well as to the package server.
- Decision 8 names the PowerSimulations.jl version. The runtime records the versions of
  PowerSystems.jl, PowerOperationsModels.jl, InfrastructureOptimizationModels.jl and HiGHS
  instead. A branch's version number does not identify its code: `psy6` says 5.10.0, which
  is older than the 5.12.4 release. So the runtime also records each package's git tree
  hash from its manifest.
- The owner chose to pin the branches by tree hash and bump them by hand ("Decisions
  settled after the spike"). The pins are the tree hashes in "Pinned upstream versions".
  Upstream can change the format before a release. Composer then refuses a document at a
  schema version its pinned `power-openapi-models` does not read, with
  `unsupported-schema-version` (decision 9), until a reviewed bump moves both pins.

**Changed for the runtime image:** `provision` no longer resolves packages. It pulls the
pinned image ("Decisions settled for the runtime image"), so it needs access to GHCR, not to
GitHub or the package server. The `sienna-runtime` workflow resolves the packages when it
builds the image.

### 2. Reading c_sys5 as a `SystemDocument`

**Answer.** Yes. `power-openapi-models` 0.2.0 reads the c_sys5 document that PowerSystems.jl
`psy6` writes, with no error.

**Evidence.** PowerSystemCaseBuilder.jl `psy6` builds c_sys5 with
`add_single_time_series = true`, and `PowerSystems.to_file(sys, "c_sys5_sts.json")` writes
the document and `c_sys5_sts.h5` beside it. Then:

```text
power-openapi-models 0.2.0 schema v0.2.0
document schema_version 0.2.0
type SystemDocument
components {'ACBus': 5, 'Arc': 6, 'Line': 6, 'PowerLoad': 3, 'ThermalStandard': 5}
time_series_storage_file c_sys5_sts.h5
associations 3 Counter({'SingleTimeSeries': 3})
```

Each load has one `SingleTimeSeries`, `max_active_power`: 48 hourly values from
2024-01-01T00:00, `time_reference` `zoneless`, `unit_system` `COMPONENT_BASE`. The
document's `frequency` is 60.0, and it has no `name` or `description`.

**What the design must change.**

- c_sys5 has five of the thirteen modelled types. Renewables, hydro, storage, transformers,
  areas and load zones need fixtures of their own, as decision 27 already gives storage.
- `__schema_version__` is `v0.2.0`, with a `v`, while a document's `schema_version` is
  `0.2.0`. `Framework.version` (decision 8) strips the `v`, as the package's own reader
  does (`_versioning.py`, `READER_VERSION`).
- `read_document` accepts the reader's version or an older one on the same compatibility
  line, and for a 0.x version the line is the major and minor pair
  (`_versioning.py`, `_line`). So a 0.2 document no newer than the reader reads, and any 0.3 document is refused.

### 3. The HDF5 layout, and forecasts copied byte for byte

**Answer.** The HDF5 file is an InfraStore store, data format 0.19.0. Its layout is fixed
and documented. A forecast dataset copies byte for byte beside rewritten
`SingleTimeSeries` datasets, and PowerSystems.jl reads the result: the forecast values are
unchanged and the rewritten series have their new values.

**Evidence: the layout.** The c_sys5 series file with one `Deterministic` forecast added:

```text
root attrs {'catalog_generation': '095a6891915a5262877a6da3136219ea', 'compression': 'none',
            'data_format_version': '0.19.0', 'storage_backend': 'hdf5'}
group time_series/single
dset  time_series/single/arr_fffad3e0…c764690   (12, 2)  float64
dset  time_series/single/sts_f64_s_48_PT1H      (48, 3)  float64  chunks (48, 3)
dset  time_series/single/sts_f64_s_48_PT1H_h    (3, 64)  uint8
group time_series/timestamps
link kinds Counter({'HardLink': 6})
```

- Every `SingleTimeSeries` with the same element type, element shape, length and resolution
  is one column of a packed dataset `sts_{dtype}_{shape}_{length}_{resolution}`, shaped
  `(length, columns)`. A companion dataset `{name}_h`, shaped `(columns, 64)` of `uint8`,
  holds each column's SHA-256 as 64 lowercase hex characters. An all-zero row is a free
  column.
- Each forecast is a standalone dataset `arr_{sha256}`. A `Deterministic` forecast is shaped
  `(horizon_count, window_count)`.
- An association row in the document finds its values by content hash: `uri` and
  `data_hash` are both the SHA-256 of the array. Nothing names a dataset path.
- The hash is SHA-256 over the dtype name and a NUL byte, the rank and each dimension as
  little-endian `u64`, and the elements in little-endian row-major order, with every NaN
  folded to one bit pattern (InfraStore `docs/src/explanation/content-addressing.md`). A
  Python version of that rule reproduced all four stored hashes (`HASH_CHECK … True`).
- The files PowerSystems.jl writes hold hard links only: no external link and no virtual
  dataset, in c_sys5 and in RTS-GMLC. The refusal of an external link or a virtual dataset
  therefore refuses only files that PowerSystems.jl did not write.
- The InfraStore reference is `docs/src/reference/file-format.md` at commit
  `4567d0e92299dea1b063cf9ddece2d9c3922c525` of `NatLabRockies/infrastore`.

**Evidence: the byte copy.** A Python script with `h5py` alone wrote a new series file:
every `SingleTimeSeries` scaled by 1.05 into a new packed dataset with its hash companion,
the forecast dataset copied unchanged, the root attributes copied, and the document's rows
given the new hashes. PowerSystems.jl then read both documents:

```text
COPY arr_fffad3e0…c764690 float64 (12, 2) bytes equal True
STS Bus2 scaled true first 0.792729978 -> 0.8323664769
FORECAST Bus2 equal true windows 2 horizon 43200000 milliseconds interval 43200000 milliseconds
STS Bus3 scaled true first 0.831093782 -> 0.8726484711
STS Bus4 scaled true first 0.871297342 -> 0.9148622091
```

The read succeeds with or without the `catalog_generation` root attribute. Without the
`storage_backend` root attribute it is refused:

```text
InfraStore.InvalidParameterError: invalid parameter: …_time_series.h5 is not an infrastore
hdf5 store: it is an HDF5 file without the `storage_backend` root attribute every store carries
```

**What the design must change.**

- The writer writes InfraStore's layout, not a free HDF5 file: the root attributes, the
  packed `sts_` pools with their hash companions, `arr_` datasets for carried forecasts, and
  rows whose `uri` and `data_hash` are the content hash. The reader finds a row's values by
  its hash, in a packed column or a standalone dataset.
- `sienna/carried.h5` keeps each carried array with its hash, so the writer can place it
  again. Copying the dataset keeps its bytes and so its hash.
- **A `DeterministicSingleTimeSeries` shares its array with a `SingleTimeSeries`.** In
  RTS-GMLC, each of the 183 `SingleTimeSeries` rows has a `DeterministicSingleTimeSeries`
  row with the same `uri`. Decision 4 makes the second a carried forecast. If the modeller
  edits the series, a byte copy keeps the forecast on the old values, so the two disagree.
  The owner chose that the writer points such a row at its series' new array (decision 4).
- Decision 37's last sentence does not apply to schema 0.2.0. No schema file, and no file in
  PowerSystems.jl `psy6` or PowerOperationsModels.jl, names `scaling_factor_multiplier`. A
  series row states its own `unit_system` and `quantity_kind`. The formulation fixes the
  multiplier: `StaticPowerLoad` multiplies a load's series by its `max_active_power`
  (PowerOperationsModels.jl `src/static_injector_models/electric_loads.jl:23`).
- A series row's `association_id` is "assigned by the store, never by a document author"
  (`TimeSeries/SingleTimeSeries.json`). InfrastructureSystems.jl keeps the id a document
  records (`src/openapi_associations.jl:119`). Not checked: what it does with a row that has
  none, which a series created in Composer would be.

### 4. The formulation, checked against decision 14

**Answer.** Each formulation decision 14 names exists, but in PowerOperationsModels.jl,
and the network formulation is `PTDFNetworkModel`, not `PTDFPowerModel`. The storage
formulation is `StorageDispatchWithReserves`. The transformer type is
`TwoWindingTransformer`, not `Transformer2W` (finding 5). The epic's "defaults behind
`template_economic_dispatch()`" are not the design: in the released PowerSimulations.jl
0.38.4 that template defaults to `CopperPlatePowerModel`, which decision 14 rejects, and it
has no hydro or storage model. On the `psy6` line it does not exist.

**Evidence.**

- PowerSimulations.jl 0.38.4, `src/operation/operation_problem_templates.jl:82-95`:
  `template_economic_dispatch` uses `get(kwargs, :network, CopperPlatePowerModel)`, and its
  device list (`:6-24`) is `ThermalStandard` as `ThermalBasicDispatch`, `RenewableDispatch`
  as `RenewableFullDispatch`, `RenewableNonDispatch` as `FixedOutput`, `PowerLoad` as
  `StaticPowerLoad`, `InterruptiblePowerLoad` as `PowerLoadInterruption`, `Line`,
  `Transformer2W` and `TapTransformer` as `StaticBranch`, and `TwoTerminalGenericHVDCLine`
  as `HVDCTwoTerminalDispatch`, with `RangeReserve` services.
- PowerOperationsModels.jl at `cfbfa522` defines `ThermalBasicDispatch`
  (`src/core/formulations.jl:32`), `StaticPowerLoad` (`:65`), `RenewableFullDispatch`
  (`:94`), `StaticBranch` (`:177`), `HydroDispatchRunOfRiver` (`:490`) and
  `StorageDispatchWithReserves` (`:613`), and exports `PTDFNetworkModel`,
  `SystemBalanceSlackUp` and `SystemBalanceSlackDown`. `FixedOutput` is
  `InfrastructureOptimizationModels.FixedOutput`. The balance slack penalty is
  `BALANCE_SLACK_COST = 1e6` (`src/core/definitions.jl:63`).
- `StorageDispatchWithReserves` takes the attributes `reservation`, `cycling_limits`,
  `energy_target`, `complete_coverage` and `regularization`. Decision 14's "free end state"
  is `energy_target = false`. The spike set all five to `false`.
- A `DecisionModel` needs forecasts. With only `SingleTimeSeries`, the runtime calls
  `transform_single_time_series!(sys, horizon, Millisecond(0))` with the horizon equal to
  the axis length times the resolution, and passes `horizon` to the model. An interval
  equal to the horizon is refused ("Interval 2 days is not available in the system data");
  a single window's interval is zero.

**What the design must change.** Decision 14 reads, in PowerOperationsModels.jl:
network `PTDFNetworkModel`; `Line` and `TwoWindingTransformer` as `StaticBranch`;
`ThermalStandard` as `ThermalBasicDispatch`; `RenewableDispatch` as `RenewableFullDispatch`;
`RenewableNonDispatch` as `FixedOutput`; `PowerLoad` as `StaticPowerLoad`; `HydroDispatch`
as `HydroDispatchRunOfRiver`; `EnergyReservoirStorage` as `StorageDispatchWithReserves`
with all five attributes `false`; the balance slacks at `BALANCE_SLACK_COST` with
`use_slacks`. With `reservation = false`, a battery can charge and discharge in the same
snapshot, so a storage fixture can have more than one optimum; decision 19's rule for a
non-unique optimum then applies.

### 5. The transformer is two components in schema 0.2.0

**Answer.** `Transformer2W` is not a type in schema 0.2.0. Its successor,
`TwoWindingTransformer`, holds only a reference to a `TransformerCircuit`, and the circuit
holds the arc, the impedance and the rating. Decision 3's twelve types cannot describe a
transformer's flow without the circuit.

**Evidence.** The 0.2.0 `SystemDocument` bundle lists 48 component types, with
`TwoWindingTransformer` and `TransformerCircuit` and no `Transformer2W`.
`Operations/Branch/TwoWindingTransformer.json` has the properties `admittance_units`,
`circuit`, `id`, `magnetizing_shunt`, `name` and `shunt_location`, and says "All series
electrical data … lives on the single `TransformerCircuit` referenced by `circuit`".
RTS-GMLC holds 15 of each.

**What the design must change.** The owner chose thirteen types, with `TransformerCircuit`
beside `TwoWindingTransformer` (decision 3). Not checked: which formulation
PowerOperationsModels.jl applies to a `TransformerCircuit`, and the name of its flow
expression; RTS-GMLC is the only fixture with transformers, and it does not solve.

### 6. c_sys5 has a unique optimum

**Answer.** Yes, under the formulation of finding 4 with HiGHS. No perturbed copy is
needed.

**Evidence.** The objective is 511169.50528032455, with 240 variables and 1584
constraints. The check fixed the objective at its optimum, within a band, and minimised and
maximised every variable. The widest range shrinks with the band, and reaches zero when the
band is zero:

```text
objective band 1e-9 relative   max spread 5.452476104395032e-6   (67 variables wider than 1e-6)
objective band 1e-11 relative  max spread 5.4526196446857966e-8  (none wider than 1e-6)
objective band 0               max spread 1.5025758415276869e-12 (none wider than 1e-6)
```

The variables are the thermal dispatch in per-unit on the system base of 100 MVA, so the
widest range at a zero band is about 1.5e-10 MW. The line flows are expressions of the
dispatch (`PTDFBranchFlow__Line`), not variables, so they are unique too.

**What the design must change.** Nothing. Decision 20 keeps c_sys5 as it is.

### 7. The runtime protocol

**Answer.** The protocol works as decision 18 and the design describe it, with the
corrections in "The runtime protocol, as the spike found it" below. A prototype runtime ran
c_sys5 from a run directory, printed the five phase markers in order, wrote `result.json`
and `results.parquet`, and exited 0.

**Evidence.** The prototype's phase markers and its `result.json`:

```text
::phase started ::phase built ::phase solving ::phase writing ::phase done
{"objective": 511169.50528032455, "raw_status": "kHighsModelStatusOptimal", "status": "OPTIMAL",
 "versions": {"HiGHS": "1.26.0", "InfrastructureOptimizationModels": "0.1.0",
              "PowerOperationsModels": "0.1.0", "PowerSystems": "5.10.0"}, …}
```

The corrections the spike found:

- PowerSystems.jl copies the series file to a working file and writes an SQLite
  catalogue beside it. By default it does this in the system temp directory
  (`InfrastructureSystems.jl` `src/infrastore.jl`, `open_deserialized_infrastore_store`).
  The runtime passes `time_series_directory = <run directory>`, so the copies stay in the run
  directory and go when it is removed.
- The model builds its own output directory; the runtime puts it in the run directory.
- The system base is not in the document: `SystemDocument` forbids a document-level
  `base_power`, and `from_openapi` builds the system at 100 MVA (`src/openapi/
  import_document.jl:581-596`). The model's power variables are per-unit on that base, so the
  runtime multiplies by the system's base power to write MW.
- Branch flows are the expression `PTDFBranchFlow__Line`, read with `read_expression`, not
  a variable. Not checked: the name for a transformer, which c_sys5 does not have.
- With a stale package cache, Julia starts child processes to precompile. The spike saw
  them while PackageCompiler ran: `julia … --output-ji …/compiled/v1.13/<package>/…`. The
  launcher starts the runtime with `--compiled-modules=existing --pkgimages=existing`, so a
  run never compiles a package and never starts one.
- The exit statuses map as designed. A shortfall without slacks ends HiGHS status
  `kHighsModelStatusInfeasible` and exit 2; `time_limit` 0 ends
  `kHighsModelStatusTimeLimit` and exit 3.
- **With `PTDFNetworkModel`, `use_slacks` adds one slack pair per reference bus, not one per
  `ACBus`.** The variables are `SystemBalanceSlackUp__System` and
  `SystemBalanceSlackDown__System` (PowerOperationsModels.jl
  `src/network_models/network_slack_variables.jl:12-30`, `:124-139`). Decision 10 says each
  `ACBus` reads back `unserved_power` and `excess_power`. With loads at 1.6 times c_sys5's,
  the run without slacks was infeasible (exit 2) and the run with slacks solved (exit 0). With
  loads at 5 times, both were infeasible, because the line limits still bind. The owner
  chose reference-bus slacks only, read back on each reference `ACBus` (decision 10).

### 8. Sysimage build time, image size and cold start on this Mac

**Answer.** With a sysimage, c_sys5 reaches `solving` 14.2 s after launch on a cold file
cache and 3.6 s on a warm one. Without one it takes 52 s. The sysimage takes 9.4 minutes to
build, needs 12 GB of memory to build, and is 1.14 GB. The image would add about 2 GB, not
about 1 GB.

**Evidence.** Each run started the prototype as the launcher would, in its own process
group, with `--compiled-modules=existing --pkgimages=existing --heap-size-hint=4G`, and
timed each phase marker from the launch. Seconds from launch:

| Run | `started` | `solving` | exit |
|---|---|---|---|
| sysimage, first run after the build | 13.61 | 14.23 | 15.11 |
| sysimage, next four runs | 2.99 to 3.13 | 3.55 to 3.70 | 4.37 to 4.68 |
| no sysimage, three runs | 22.74 to 23.69 | 51.37 to 52.32 | 67.75 to 68.51 |

| Step | Measurement |
|---|---|
| Resolve and install the environment (`Pkg.add` of the branches by URL) | 48.5 s in Pkg; 91.2 s for the whole command |
| Precompile | 91.3 s |
| Build the sysimage (PackageCompiler 2.4.4, the prototype as its precompile script) | 561.1 s; peak resident memory 12,195,954,688 bytes |
| Sysimage size | 1,137,421,776 bytes |
| Julia 1.13.2 install (macOS app bundle) | 820,568,064 bytes (801,336 KiB) |
| Depot `packages/` | 126,316,544 bytes, including the fixture-only packages |
| Depot `artifacts/` | 579,964,928 bytes, of which 480,870,400 are PowerSystemsTestData and RTS-GMLC fixture data |

Without the sysimage, the first `solve!` also compiles: `solving` to `writing` took 11.4 to
11.6 s, against 0.06 to 0.08 s with it. That time would count against `time_limit`.

**What the design must change.**

- The image size estimate is about 2 GB: the Julia install, the sysimage, and about 230 MB
  of packages and binary artefacts. Not checked: a built Linux image, which rung 8 gives.
- The sysimage is required, not an optimisation: without it, start-up and the first solve's
  compilation take most of the 120 s start-up allowance on this Mac, and compilation counts
  against `time_limit`.
- A sysimage build needs about 12 GB of memory. Not checked: whether the 7 GB macOS runners
  that GitHub hosts can build it.
- The image needs no fixture packages. Not checked: whether a depot holding only the
  sysimage's packages, with no compiled caches, starts under `--compiled-modules=existing`.

**The cold-start bound.** With the sysimage, c_sys5 reaches `::phase solving` within 30 s
of launch, and the run exits within 45 s. That is about twice this Mac's cold-cache figure.
The owner approved the bound on this Mac's figure. The start-up allowance's default of
120 s stays.

**The runner measurement.** The epic stays local until it has been tested and reviewed, so
no CI run happens now. The figures on GitHub-hosted runners, for Linux, macOS and Windows,
and the Windows child-process check, are measured when the rungs are pushed for review. A
`workflow_dispatch` workflow is drafted for that. It installs Julia 1.13.2 on
`ubuntu-24.04`, `macos-15` and `windows-2025`, instantiates and precompiles the spike
environment, builds the sysimage, and runs the cold-start timer three times without and
five times with the sysimage, recording child processes.

**Changed for the runtime image:** the sysimage is not required, and the cold-start bound
and the runner measurement above are replaced. Decision 42 removes the sysimage and sets
the bound without it, with a start-up allowance of 300 s. The nightly `Sienna runtime`
workflow measures it in the `-sienna` image on a GitHub-hosted Linux runner only.

### 9. Child processes of the runtime

**Answer.** On macOS, the runtime started no child process in eight runs, with or without
the sysimage. Not checked on Windows; the runner measurement records it there when the
rungs are pushed for review.

**Evidence.** The cold-start timer polled the runtime's descendants on every line of output:
`"children": []` in all eight runs. Julia starts children only to precompile (finding 7),
and `--compiled-modules=existing --pkgimages=existing` stops that.

**What the design must change.** Nothing yet. If Windows shows no children, the
process-group design for Windows holds and no job object is needed.

**Changed for #901:** on Windows the API process holds each solve process in a job object,
which ends every process in it, so this answer no longer changes the design.

### 10. Whether the runtime is instantiated, from files alone

**Answer.** Yes, without starting Julia. For each package in `Manifest.toml` with a
`git-tree-sha1`, Pkg installs it at `<depot>/packages/<name>/<slug>`, where the slug is
Julia's `Base.encode_version_slug(uuid, tree_hash)`: CRC-32C over the UUID's 16 bytes in
little-endian order, then over the tree hash's 20 bytes, written as five base-62
characters. A Python version of the rule found all 170 packages in the spike's depot, and
none in an empty one:

```text
julia_version 1.13.2 present 170 missing 0
julia_version 1.13.2 present 0 missing 170
```

**What the design must change.** `is_provisioned()` can answer from files: a `julia`
executable, the committed `Manifest.toml`, and every package directory it names. Not
checked: the binary artefacts that `_jll` packages download, which live under
`<depot>/artifacts/<tree hash>` and are named in each package's `Artifacts.toml`.

**Changed for the runtime image:** on a laptop, `is_provisioned()` checks the container CLI,
its daemon and the pinned image instead (decision 39). The depot is inside the image.

### 11. Where the SiennaSchemas bundled JSON lives

**Answer.** `power-openapi-models` 0.2.0 ships SiennaSchemas' strict validation bundles,
not schema files with units. The files with `x-unit` are only in the SiennaSchemas release
asset. By the owner's rule for the registry generator's source, the schema files are
vendored into the repository with their checksum.

**Evidence.**

- The wheel holds `power_openapi_models/bundles/0.2.0/SystemDocument.json` and
  `PortfolioDocument.json`. They are byte-identical to `bundles/0.2.0/` in the release asset
  (SystemDocument SHA-256 `0fd985a2583a29e732c1594ca0421d34a530d5a1ba9cecd05ccbe2f2f647d861`
  in both). The bundle is JSON Schema draft-07 ("Strict validation bundle for schema
  release 0.2.0"), with descriptions and 158 definitions. It holds `x-unit` once, in a
  description, and no unit annotation.
- The release asset `schemas-v0.2.0.tar.gz` holds six `openapi-*.json` index files, one per
  group. Each lists its types as `$ref`s to per-type files such as
  `Operations/StaticInjection/ThermalStandard.json`. The unit annotations are in those files
  (`x-unit`, `x-units`, `x-unit-discriminator`), as `docs/UNIT_ANNOTATIONS.md` specifies.
  The release has no `dist/openapi-*-bundled.json`, which the PRD's notes name.
- The six index files list 383 schemas over 187 files; 48 of the types are component types
  of a `SystemDocument`.

**What the design must change.** Decision 11's "bundled OpenAPI JSON" is the release asset's
per-type schema files, resolved through the six index files. The owner chose to vendor the
whole release asset with its SHA-256 (decision 11).

### 12. The carried size of RTS-GMLC

**Answer.** About 5.7 MB: `sienna/carried.json` 465,738 bytes and `sienna/carried.h5`
5,241,344 bytes, uncompressed. If a `DeterministicSingleTimeSeries` that shares a modelled
series' array is not carried as bytes (finding 3), `carried.h5` holds 9 arrays, 632,448
bytes of values, and the total is about 1.1 MB.

**Evidence.** RTS-GMLC from PowerSystemCaseBuilder.jl `psy6`, written with `to_file`: a
710,354-byte document and a 5,232,620-byte series file. Its carried types are
`FixedAdmittance` 3, `HydroReservoir` 19, `HydroTurbine` 19, `OnlineReserve` 7,
`SynchronousCondenser` 3, `TransformerCircuit` 15 and `TwoTerminalGenericHVDCLine` 1. Of
its 366 series rows, 250 are carried: the 183 `DeterministicSingleTimeSeries` and 67
`SingleTimeSeries` of carried components. The carried rows reference 74 arrays of 8,784
hourly values; 65 of them are also the arrays of modelled series. The carried JSON, as
compact JSON, splits as: components 40,651 bytes, series rows 146,662, supplemental
attributes 136,511, supplemental attribute associations 69,948, `ext` 53,901 and service
associations 17,851. With gzip and shuffle, `carried.h5` is 2,520,265 bytes.

**What the design must change.** The owner set the default of
`storage.attachment_cap_bytes` to 256 MB (decision 23). With the shared forecast arrays
re-pointed (decision 4), RTS-GMLC carries about 1.1 MB. Modelling `TransformerCircuit`
(decision 3) moves its 15 components out of the carried data.

### The options the owner did not take

"Decisions settled after the spike" records what the owner chose. These are the options
the owner did not take, with the reason each was weaker.

- **Upstream:** waiting for registered releases. No release date for `psy6` is published.
- **Transformers:** one Composer component holding the circuit's attributes, which is a
  hand-kept mapping of the kind decision 3 rejects; or carrying both types, which refuses a
  run for every network with a transformer.
- **Slacks:** branch flow slacks, which add outputs decision 26 does not name; or a network
  formulation with a slack per bus, which is no longer `PTDFNetworkModel`.
- **Shared forecast arrays:** copying the old array, which leaves the forecast out of step
  with an edited series; or dropping the row, which loses a view the document had.
- **The HDF5 file:** the `infrastore` Python package 0.15.0 (BSD-3-Clause), whose wheels
  cover macOS on ARM, Linux on x86-64 and Windows on x86-64 only.
- **The registry source:** the six index files and the per-type files, each with its own
  checksum.

JuMP.jl, which the runtime needs, is MPL-2.0; the other runtime packages are BSD-3-Clause
or MIT. The licence review covers this ("Named people").

## The runtime protocol, as the spike found it

This replaces the sketch under "Design" above. The prototype the spike ran follows it, but
wrote only the thermal dispatch, in per-unit, and only the package versions.

```text
run directory  <spill directory>/sienna-runs/<solve id>-<attempt>/, mode 0700,
               removed when the attempt ends, whatever the outcome
  system.json        the SystemDocument of the modelled types, without carried data
  <name>.h5          the InfraStore HDF5 file that the document's time_series_storage_file
                     names; absent when the document has no series
  params.json        time_limit, use_slacks, solver_options
  working files      the runtime's copy of the series file and its SQLite catalogue, and the
                     model's output directory; all inside the run directory
results
  result.json        status, HiGHS model status and message, objective, solve time, and the
                     version and git tree hash of PowerSystems.jl, PowerOperationsModels.jl,
                     InfrastructureOptimizationModels.jl and HiGHS
  results.parquet    output attributes per component per snapshot, in MW and MWh
stdout
  ::phase started | built | solving | writing | done, one line each, in order;
  the solver log otherwise
exit status
  0  optimal                      2  infeasible (kHighsModelStatusInfeasible)
  3  HiGHS time limit (kHighsModelStatusTimeLimit)
  other  runtime error; stderr is the solver log's tail
process
  julia --startup-file=no --project=<runtime project> --sysimage=<sysimage>
        --compiled-modules=existing --pkgimages=existing
        --heap-size-hint=<SolveLimits.memory_limit_bytes> <entry point> <run directory>
  own process group: start_new_session on POSIX, CREATE_NEW_PROCESS_GROUP on Windows;
  on cancel or exit, SIGTERM then SIGKILL after the grace period (CTRL_BREAK_EVENT then
  TerminateProcess on Windows)
```

The runtime does these steps in order:

1. Print `::phase started` once its packages are loaded.
2. Read the document with `PowerSystems.from_file(system.json; time_series_directory = <run
   directory>)`.
3. Make one forecast window over the whole axis:
   `transform_single_time_series!(sys, length × resolution, Millisecond(0))`.
4. Build a `PowerOperationsProblemTemplate` with the formulation of finding 4, and a
   `DecisionModel(template, sys; optimizer, horizon)`. HiGHS gets `time_limit` and the
   allowed `solver_options`.
5. Run `build!(model; output_dir = <run directory>/model)`, then print `::phase built`.
6. Print `::phase solving` and run `solve!(model)`.
7. Print `::phase writing`, then write `result.json` and, when the solve is optimal,
   `results.parquet`. Dispatch is `ActivePowerVariable` per device type, branch flows are
   the `PTDFBranchFlow` expressions, and slacks are `SystemBalanceSlackUp__System` and
   `SystemBalanceSlackDown__System`, one pair per reference bus, written as
   `unserved_power` and `excess_power` of that reference `ACBus`. Each is per-unit on the
   system base, so the runtime multiplies it by `get_base_power(sys)` to write MW.
8. Print `::phase done` and exit with the status above.

The launcher maps the outcomes as the sketch does: exit 0 places outputs on components, with
the objective, solve time and versions in metadata; exit 2 is `INFEASIBLE`; exit 3, or a
kill while solving, is `TIMED_OUT`; a phase overrun or any other exit is `SOLVER_ERROR` with
the phase or the exit status and the last log lines; a cancel ends the run `cancelled`; and
`is_provisioned()` false before the run is `SOLVER_NOT_PROVISIONED`.

Not checked by the spike: the storage and hydro outputs, a network with renewables or a
transformer, and a cancel or kill of a running runtime.

**Changed for #901:** the launcher runs in a solve process, so these replace the lines
above where they differ:

```text
run directory  <spill directory>/sienna-runs/<uuid>/, mode 0700; in a solve process the
               spill directory is the solve's own directory, which LocalProcessSolver
               removes when the solve ends, whatever the outcome
exit status
  4  out of memory (OutOfMemoryError); stderr holds the error
process
  started in the process group that the solve process leads on POSIX, and in the solve
  process's job object on Windows, under the solve process's memory limit;
  the solve process ends the group or the job on a cancel, a stop or the end of the API
  process: SIGTERM, then SIGKILL after compute.solve_grace_seconds (on Windows the job is
  terminated)
```

Exit 4 is `OUT_OF_MEMORY`. On a cancel, `LocalProcessSolver`, not the launcher, raises
`SolveCancelledError`, and the run ends `cancelled`. A runtime ended by SIGKILL is
`SOLVER_ERROR` with a detail that names the out-of-memory killer as the likely cause. Not
checked: that the runtime starts and solves under the inherited memory limit on each
platform; rung 8 checks it.

**Changed for the runtime image:** the run directory, the input and result files, the
phase markers and the exit statuses stay as above. The `process` block changes
(decisions 40 to 42):

```text
process
  julia --startup-file=no --project=<runtime project>
        --compiled-modules=existing --pkgimages=existing
        --heap-size-hint=<hint> <entry point> <run directory>
  no --sysimage (decision 42)
  <hint> is sienna.runtime_memory_limit_bytes in a container, and
    SolveLimits.memory_limit_bytes in a subprocess
  on a laptop: a container of the pinned image, through the container CLI, named
    tz-ps-sienna-<solve id>-<run directory name>, with --init, the owner labels,
    --memory and --memory-swap of sienna.runtime_memory_limit_bytes, and no --rm;
    the run directory is bind-mounted. The container daemon owns it, so ending the
    solve process's group does not end it: LocalProcessSolver ends it through
    DetachedRuntimeSolver after the solve process ends, and Composer ends left
    containers at start-up. State.OOMKilled maps to out_of_memory.
  in the hosted image: a subprocess of the solve process, as above (decision 40)
```

## Rollback plan

This plan says how a deployment goes back from the build that adds Sienna to the build
before it, and what that costs. It covers the changes that are hard to undo: attachments in
a version's tree, the stored `resolution` and `id_counters` keys, the Sienna revision of the
jobs database or of the PostgreSQL warehouse, and the `-sienna` image. **It has not been rehearsed.**

### What breaks

On the previous build, after this build has written data:

| Change | What the previous build does | How you would know |
|---|---|---|
| A version document with a `resolution` key or an `id_counters` key | `NetworkModel` inherits `extra="forbid"` from `NamedModel` (`backend/libs/tz_ps_models/src/tz_ps_models/types.py`), so loading that version raises `CorruptRecordError`. That covers every imported Sienna network with series, and any PyPSA or Calliope network a client gave a resolution. | Opening the network fails, and the server logs the corrupt record. |
| Attachments at `attachments/<name>` in a version's tree, or in an `attachments-<hex>` directory beside the JSON network file | Not read. A save by the previous build writes a version without them, so the carried data is missing from that new version. Older versions keep it. | The next Sienna write after a roll-forward lacks carried data, unless the modeller restores an older version. |
| The Sienna revision on `<root>/state/jobs.sqlite` (git and JSON warehouses) | The previous build's revisions end at the Sienna revision's parent. Not checked: Alembic refuses to upgrade from a revision it cannot find, so the store would fail at construction. | The process does not start, and the log names the unknown revision. |
| The Sienna revision on the PostgreSQL warehouse (`storage.warehouse_url`), which holds that deployment's runs and imports | The same as for the jobs database, in the PostgreSQL store's own revision chain. Not checked. | The process does not start, and the log names the unknown revision. |
| The `tz-ps-composer:<version>-sienna` image | Separate from the main image, which this build does not change. | none |
| Contract additions (`resolution`, the `series_file` part) | A client generated from the new contract gets 422 for a `resolution` in a body. The bundled frontend matches its own server. | The client reports the error. |

A PyPSA or Calliope network that nobody gave a resolution is unaffected: its document gains
no key, and it has no attachments.

### How to go back

The preferred answer is a forward fix: everything this build stores stays readable by this
build, and older versions in git are never rewritten. Roll back only when the new build
cannot run at all.

| Step | Command | Expected |
|---|---|---|
| 1 | With the new build running, stop new imports and runs reaching it, then let in-flight imports and runs finish. Cancel any that cannot finish through their routes. If the new build cannot run at all, an unfinished import cannot be drained: its staged series file is lost at step 3, and the modeller imports the files again. | No import holds a staged series file. |
| 2 | Stop the new build: `docker stop <container>`, or end `tz-ps-composer serve`. | No process holds the storage root. |
| 3 | On a git or JSON warehouse, downgrade the jobs database with the new build's code to `<parent>`, the `down_revision` of the Sienna revision, which `alembic history` shows. Never downgrade further: an earlier revision drops tables that other features use. `uv run --project backend python -c "from alembic import command; from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config as c; cfg = c(); cfg.set_main_option('sqlalchemy.url', 'sqlite:///<root>/state/jobs.sqlite'); command.downgrade(cfg, '<parent>')"` from a checkout at the new build's commit. The image has no `uv` and no `backend` project, so in an image deployment run the same `python -c` in a container of the new image, with its storage mounted: `docker run --rm --entrypoint python -v <volume>:/data <new image> -c "..."`, with `sqlite:////data/state/jobs.sqlite` as the URL. On a PostgreSQL warehouse, the runs and imports are in that database, not in `jobs.sqlite`: downgrade only that store, to the `down_revision` of its own Sienna revision: `cd backend && uv run alembic -n postgresql -x url=<storage.warehouse_url> downgrade <parent>` from a checkout at the new build's commit, with `PGPASSWORD` set. | `alembic_version` is `<parent>` in the store that was downgraded; the two series-file columns are gone. |
| 4 | Deploy the previous image tag, or install the previous wheel, on the same storage root. | The previous build starts and lists every network. |
| 5 | Do not save a Sienna network on the previous build. | Its attachments stay only in versions written by this build. |

Not checked: step 3 relies on the SQLite migrations' `env.py` building its engine from the
`sqlalchemy.url` main option, and the PostgreSQL migrations' `env.py` from the `url` x
argument, when no connection is passed. The rehearsal confirms every form of the command.

**Data:**

- Git and JSON warehouses: nothing is deleted. Versions with `resolution`, `id_counters` or
  attachments stay on disk, unreadable by the previous build, and readable again after a
  roll-forward.
- A PyPSA or Calliope network whose current version has a resolution stays unopenable on the
  previous build. The design has no call that clears a resolution, so the step that would
  make it readable is a forward fix, not a rollback.
- The store that holds the imports loses the series-file columns of finished imports. Their
  networks are already saved.

**Point of no return:** step 3, for imports that have not finished. Their staged series file
can no longer be named. Step 1 exists so that no import is in that state.

### Rehearsal

Not yet rehearsed. No build holds these changes, and the release that first holds them must
not go out until a rehearsal is recorded.

Rehearse before the first release that holds rung 3, against the changes that release
holds. Rehearse again after rung 6, the first rung that holds every change above apart from
the image, on a copy of a local storage root that holds:

- an imported c_sys5 Sienna network;
- a PyPSA network given a resolution;
- an import of two parts left in flight.

Rehearse step 3's PostgreSQL form on a storage root whose warehouse is PostgreSQL.

Record the date, the target, the duration, the row counts before and after, and which
networks the previous build opens. Rehearse once more after rung 8, for the `-sienna`
image.
