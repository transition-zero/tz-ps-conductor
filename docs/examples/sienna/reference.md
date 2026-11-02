# Reference: the Sienna framework in Composer

This page lists what the Sienna framework holds, what it checks, what it keeps without modelling, and how its solver runtime is installed and limited. For the behaviour of a run, read the [methodology](methodology.md). To do a task, read the [how-to](how-to.md).

## Versions

| Item | Value |
| --- | --- |
| Framework name | `Sienna` |
| Document schema version | 0.2.0, the version `power-openapi-models` reads |
| Solver | PowerOperationsModels.jl with HiGHS, in a Julia runtime |

A document with another schema version is refused at import with `unsupported-schema-version`.

## Component types

Composer models thirteen types, named as Sienna names them. Each component has a `name`, and a name is unique within its type. Every type also has an `id`, which is read-only (see "Ids").

`ACBus`, `Arc`, `Line`, `TwoWindingTransformer`, `TransformerCircuit`, `Area`, `LoadZone`, `PowerLoad`, `ThermalStandard`, `RenewableDispatch`, `RenewableNonDispatch`, `HydroDispatch` and `EnergyReservoirStorage`.

A reference holds the name of the component it points to. The import changes each Sienna id into a name, and the write changes it back. A reference to a type that Composer does not model keeps the id the document gives.

Attributes with a unit "per `power_units`" are in MW, MVA or MVAr when `power_units` is `NATURAL_UNITS`, and per unit of `base_power` when it is `COMPONENT_BASE`. A pair such as `active_power_limits` is two attributes, `active_power_limits_min` and `active_power_limits_max`. An output is written by a run, and it is never an input.

### ACBus

A bus. With `use_slacks`, the balance slacks sit at the reference bus (`bustype` of `REF`) of each connected network.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `number` | integer | |
| `available` | boolean | |
| `bustype` | text | |
| `angle` | number | rad |
| `magnitude` | number | pu |
| `voltage_limits_min`, `voltage_limits_max` | number | pu |
| `base_voltage` | number | kV |
| `area` | reference | `Area` |
| `load_zone` | reference | `LoadZone` |
| `unserved_power`, `excess_power` | output | MW, on the reference bus when `use_slacks` is set |

### Arc

A directed edge that joins two buses. A line or a transformer circuit points to one.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `from_id`, `to_id` | reference | `ACBus` |

### Line

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `arc` | reference | `Arc` |
| `r`, `x` | number | per `parameter_units`, which is `COMPONENT_BASE` or `NATURAL_UNITS` |
| `b_from`, `b_to`, `g_from`, `g_to` | number | per `parameter_units` |
| `base_power` | number | MVA |
| `power_units` | text | `NATURAL_UNITS` or `COMPONENT_BASE` |
| `rating`, `rating_b`, `rating_c` | number | per `power_units` |
| `active_power_flow`, `reactive_power_flow` | number | per `power_units` |
| `operational_flow_limit_from_to_min`, `..._max`, `operational_flow_limit_to_from_min`, `..._max` | number | per `power_units` |
| `angle_limits_min`, `angle_limits_max` | number | rad |
| `flow` | output | MW, positive from the `from` bus to the `to` bus |

### TwoWindingTransformer

A transformer holds a reference to a `TransformerCircuit`, which holds the arc, the impedance and the rating.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `circuit` | reference | `TransformerCircuit` |
| `admittance_units` | text | |
| `magnetizing_shunt_real`, `magnetizing_shunt_imag` | number | |
| `shunt_location` | text | |

### TransformerCircuit

The arc, impedance and rating of one modelled transformer arc. A document gives it no name, so the import names it `transformer-circuit-<id>`.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `arc` | reference | `Arc` |
| `tap` | number | 1 |
| `alpha` | number | rad |
| `parameter_units` | text | |
| `r`, `x` | number | per `parameter_units` |
| `control_objective`, `regulated_bus_number`, `number_of_tap_positions` | text, integer, integer | |
| `tap_ratio_limits_min`, `tap_ratio_limits_max` | number | 1 |
| `phase_angle_limits_min`, `phase_angle_limits_max` | number | rad |
| `controlled_voltage_limits_min`, `controlled_voltage_limits_max` | number | pu |
| `controlled_reactive_power_flow_limits_*`, `controlled_active_power_flow_limits_*` | number | |
| `rating`, `rating_b`, `rating_c` | number | per `power_units` |
| `operational_flow_limit_*` | number | per `power_units` |
| `active_power_flow`, `reactive_power_flow` | number | per `power_units` |
| `base_power` | number | MVA |
| `power_units` | text | |
| `base_voltage_primary`, `base_voltage_secondary` | number | kV |
| `flow` | output | MW |

### Area

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `peak_active_power`, `peak_reactive_power` | number | |
| `load_response` | number | MW/Hz |
| `base_power` | number | MVA |
| `power_units` | text | |

### LoadZone

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `peak_active_power`, `peak_reactive_power` | number | |
| `base_power` | number | MVA |
| `power_units` | text | |

### PowerLoad

A fixed demand. Its series multiplies `max_active_power`.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `bus` | reference | `ACBus` |
| `active_power`, `reactive_power` | number | per `power_units` |
| `max_active_power`, `max_reactive_power` | number | per `power_units` |
| `base_power` | number | MVA |
| `power_units` | text | |
| `conformity` | text | |
| `dynamic_injector` | integer | an id in carried data |

### ThermalStandard

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `status`, `commitment_mode` | text | |
| `bus` | reference | `ACBus` |
| `active_power`, `reactive_power`, `rating` | number | per `power_units` |
| `active_power_limits_min`, `active_power_limits_max` | number | per `power_units` |
| `reactive_power_limits_min`, `reactive_power_limits_max` | number | per `power_units` |
| `ramp_limits_down`, `ramp_limits_up` | number | per minute; the run ignores them |
| `time_limits_down`, `time_limits_up` | number | minutes; the run ignores them |
| `operation_cost` | text | canonical JSON of the cost, checked against the schema |
| `base_power` | number | MVA |
| `power_units` | text | |
| `prime_mover_type`, `fuel` | text | |
| `time_at_status`, `switching_times_down`, `switching_times_up` | number | minutes |
| `dynamic_injector` | integer | an id in carried data |
| `active_power_dispatch` | output | MW |

### RenewableDispatch

A renewable generator that can curtail. Its series multiplies `rating`.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `bus` | reference | `ACBus` |
| `active_power`, `reactive_power`, `rating` | number | per `power_units` |
| `prime_mover_type` | text | |
| `reactive_power_limits_min`, `reactive_power_limits_max` | number | per `power_units` |
| `power_factor` | number | 1 |
| `operation_cost` | text | canonical JSON of the cost |
| `base_power` | number | MVA |
| `power_units` | text | |
| `dynamic_injector` | integer | an id in carried data |
| `active_power_dispatch` | output | MW |

### RenewableNonDispatch

A renewable generator that cannot curtail. Its series multiplies `rating`.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `bus` | reference | `ACBus` |
| `active_power`, `reactive_power`, `rating` | number | per `power_units` |
| `prime_mover_type` | text | |
| `power_factor` | number | 1 |
| `base_power` | number | MVA |
| `power_units` | text | |
| `dynamic_injector` | integer | an id in carried data |

### HydroDispatch

A hydropower generator with no reservoir.

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `bus` | reference | `ACBus` |
| `active_power`, `reactive_power`, `rating` | number | per `power_units` |
| `prime_mover_type`, `status` | text | |
| `active_power_limits_min`, `active_power_limits_max` | number | per `power_units` |
| `reactive_power_limits_min`, `reactive_power_limits_max` | number | per `power_units` |
| `ramp_limits_down`, `ramp_limits_up` | number | per minute |
| `time_limits_down`, `time_limits_up`, `time_at_status` | number | minutes |
| `operation_cost` | text | canonical JSON of the cost |
| `base_power` | number | MVA |
| `power_units` | text | |
| `dynamic_injector` | integer | an id in carried data |
| `active_power_dispatch` | output | MW |

### EnergyReservoirStorage

| Attribute | Kind | Unit or reference |
| --- | --- | --- |
| `available` | boolean | |
| `bus` | reference | `ACBus` |
| `prime_mover_type`, `storage_technology_type` | text | |
| `storage_capacity` | number | per `energy_units` |
| `energy_units` | text | `MWH` or `MWMIN` |
| `storage_level_limits_min`, `storage_level_limits_max` | number | fraction of the capacity |
| `initial_storage_capacity_level` | number | fraction of the capacity |
| `rating`, `active_power`, `reactive_power` | number | per `power_units` |
| `input_active_power_limits_min`, `..._max`, `output_active_power_limits_min`, `..._max` | number | per `power_units` |
| `efficiency_in`, `efficiency_out` | number | fraction |
| `reactive_power_limits_min`, `reactive_power_limits_max` | number | per `power_units` |
| `base_power` | number | MVA |
| `power_units` | text | |
| `operation_cost` | text | canonical JSON of the cost |
| `conversion_factor` | number | 1 |
| `storage_target`, `cycle_limits`, `self_discharge`, `standing_loss`, `ramp_limits_down`, `ramp_limits_up` | number | the run ignores them |
| `dynamic_injector` | integer | an id in carried data |
| `charge_power`, `discharge_power` | output | MW |
| `energy_stored` | output | MWh |

### Series members

Every type can hold a series. A series is a member of the family `series[name=<series>]`, beside the constant it scales. A load holds `max_active_power` and `series[name=max_active_power]`. The fields of the series' association row, such as `quantity_kind` and `unit_system`, are members of the families `series_info[name=<series>,field=<field>]`. The network's time axis gives the resolution, the start and the length of every series, so those are not attributes.

## Ids

An imported component keeps the Sienna `id` that the document gives it. The `id` is read-only: an edit that sets, changes or clears it is refused by name. A component that you add in Composer gets the next id above the highest one the network has ever held, over modelled and carried components together. A write copies the ids it finds, so a round trip returns the original ids. `validate()` reports two components that share an id.

## Units convention

Composer stores each value and its units attribute as the document gives them, and never converts them. A document can state one component in natural units and another in per unit of its `base_power`.

**Composer does not check that a value is in the units its attribute says.** The numbers do not show which convention they are in, and a rule such as "a per-unit value is between 0 and 10" has no definition that holds for every attribute. A document that states the wrong convention is wrong in Composer too.

`validate()` checks the rules the schema states:

- `base_power` is present and positive when any attribute is `COMPONENT_BASE`;
- `active_power` lies within `active_power_limits`;
- each limits pair has a minimum at or below its maximum;
- `rating` is positive, and `rating_b` and `rating_c` are not negative;
- every reference names a component the network holds, including a reference from carried data.

A comparison across conventions is made in MW. A `COMPONENT_BASE` value is multiplied by the component's `base_power` for the comparison only. A write returns the stored value and its units attribute unchanged.

## Time axis and series

The time axis is regular, with a resolution such as `PT1H` or `PT30M`. The import sets it from the series in the document. A network that you build in Composer sets it with `network.set_time_axis(snapshots, resolution="PT1H")`. A calendar resolution such as `P1M` is refused.

Series that disagree on resolution or range refuse the import with `mixed-time-axes`. A network with no series imports, saves and writes, and its run is refused.

## Carried data

Carried data is every part of a document that Composer does not model. Composer keeps it in two attachments of the network version, `sienna/carried.json` and `sienna/carried.h5`, and writes it back unchanged. It holds:

- components of types that Composer does not model;
- supplemental attributes, association tables and the `ext` block;
- the document's `name`, `description` and `frequency`;
- every series that is not a `SingleTimeSeries` of one number per step on a modelled component.

The import log names each carried component type with its count. `network.list_carried()` lists each carried item with its type, its Sienna id and the components it references. A change that would leave a carried item pointing at a deleted component is refused, and `list_carried()` shows which item blocks it. You cannot yet edit or remove a carried item.

The attachments of one network version may total up to `storage.attachment_cap_bytes`, which is 256,000,000 bytes by default. An import over the cap is refused with `carried-data-too-large`.

### Forecasts

A forecast is a series that holds values for several forecast windows, such as `Deterministic`, `Probabilistic` or `Scenarios`. **Composer carries every forecast and does not use it.** The array of a forecast is kept byte for byte in `sienna/carried.h5`, and its association row is in `sienna/carried.json`. A run does not read it, and a write puts it back unchanged.

A `DeterministicSingleTimeSeries` row is a view of a modelled `SingleTimeSeries` and shares its array. The write points the row at the new array of the series, so an edit of the series reaches the view. A `SingleTimeSeries` on a carried component is carried with that component, and it takes no part in the check of the time axis.

### Carried types that refuse a run

Carried data does not stop a run, with one exception. A run is refused with failure reason `invalid` when carried data holds a component of a type that would take part in the dispatch. The refusal names each such type. There are thirty:

`AGC`, `AreaInterchange`, `DiscreteControlledACBranch`, `ExponentialLoad`, `FACTSControlDevice`, `FixedAdmittance`, `GenericArcImpedance`, `GroupReserve`, `HybridSystem`, `HydroPumpTurbine`, `HydroReservoir`, `HydroTurbine`, `InterconnectingConverter`, `InterruptiblePowerLoad`, `InterruptibleStandardLoad`, `MotorLoad`, `OfflineReserve`, `OnlineReserve`, `ShiftablePowerLoad`, `Source`, `StandardLoad`, `SwitchedAdmittance`, `SynchronousCondenser`, `TModelHVDCLine`, `ThermalMultiStart`, `ThreeWindingTransformer`, `TransmissionInterface`, `TwoTerminalGenericHVDCLine`, `TwoTerminalLCCLine` and `TwoTerminalVSCLine`.

Carried dynamics, investments, forecasts, supplemental attributes and `ext` do not refuse a run.

## Other reasons a run is refused

A run is also refused with failure reason `invalid`, before anything starts, when:

- the network has no time axis;
- the time axis has no resolution, and none can be inferred;
- the time axis is irregular, and the refusal names the first gap that is not the resolution.

A static document with no series imports, saves and writes. An irregular axis also refuses a write.

## Solve options

Pass these in the `params` of `network.solve(params=...)`, or as `solve_params` of a run request. Any other name is refused, and the refusal names it.

| Option | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `time_limit` | number of seconds, at least 0 | none | The seconds HiGHS may take to solve. A run that exceeds it fails as `timed_out`. |
| `use_slacks` | boolean | `false` | Adds the balance slacks at each reference bus. See the [methodology](methodology.md). |
| `solver` | text | `highs` | Only `highs` is accepted. |
| `solver_options` | mapping | none | HiGHS options under HiGHS's own names. Only `presolve`, `parallel`, `simplex_strategy`, `simplex_scale_strategy`, `primal_feasibility_tolerance`, `dual_feasibility_tolerance`, `ipm_optimality_tolerance`, `mip_feasibility_tolerance`, `mip_abs_gap` and `random_seed` are accepted. An option that writes a file, such as `log_file`, is refused. |

`GET /api/frameworks/Sienna/solve-options` lists the same options for a client.

## Failure reasons

| Reason | Cause |
| --- | --- |
| `solver_not_provisioned` | No runtime is installed. The detail names `tz-ps-composer provision sienna`. |
| `invalid` | A preflight problem, or a carried type that refuses the run. |
| `infeasible` | HiGHS found no feasible dispatch. The detail holds its status and message. |
| `timed_out` | The solving stretch passed `time_limit` plus the grace, or `maximum_solve_seconds`. |
| `out_of_memory` | The runtime ran out of memory. The detail names the limit. |
| `solver_error` | In the `-sienna` image, the solve memory limit is below 3 GiB; the runtime did not reach `solving` or did not finish `writing` in time, or it exited with an error. The detail holds the cause, or the exit status and the last lines of the log. |
| `cancelled` | The run was cancelled. |

A runtime failure is not retried.

## Runtime configuration

These settings are in the `compute` section of the configuration document, which is read from `TZ_PS_COMPOSER_CONFIG` or from `~/tz-ps-composer/config.json`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `compute.runtime_allowances.start_up_seconds` | 300 | The time from the launch of the runtime until it starts solving. |
| `compute.runtime_allowances.writing_seconds` | 60 | The time from when the runtime starts writing its results until it exits. |
| `compute.runtime_allowances.maximum_solve_seconds` | none | The longest solve for a run that sets no `time_limit`. |
| `compute.solve_grace_seconds` | 30 | How long a cancel, a stop or a solving overrun waits after SIGTERM before it kills the runtime. A run with a `time_limit` may solve for that limit plus this grace. |
| `compute.solve_memory_limit_bytes` | 4 GiB | The most memory one solve process may add to what it holds when it starts. In the `-sienna` image the runtime inherits it. |
| `compute.memory_limit_bytes` | 1 GiB | What the solve's queries may use. In the `-sienna` image the runtime also receives it as its heap size hint. |
| `sienna.runtime_memory_limit_bytes` | 4 GiB | The memory limit of the runtime's container, and its heap size hint. The minimum is 3 GiB. |
| `sienna.container_cli` | none | The container CLI to use. Without it, Composer uses `docker` on `PATH`, then `podman`. |

Under heavy load the runtime can take longer than 300 seconds to reach `solving`. The run then fails as `solver_error`, and its detail says the runtime did not reach "solving" within the start-up allowance. Raise `start_up_seconds`.

### Memory

A Sienna solve counts as **two processes**: the solve process, and the Julia runtime that it starts. On `c_sys5` the runtime alone peaks at about 2.2 GiB. The runtime does not start with less than 3 GiB (`3221225472`). Where its memory comes from depends on how it runs:

- **As a container, on a laptop.** The container's limit is `sienna.runtime_memory_limit_bytes`, 4 GiB by default, and 3 GiB at least. On macOS and Windows the container runs in the container runtime's virtual machine, so that machine needs this limit free for each Sienna solve that runs at once. On Linux it comes from the same machine as the solve process. When the container reaches its limit, the run fails as `out_of_memory`.
- **As a subprocess, in the `-sienna` image.** The runtime inherits `compute.solve_memory_limit_bytes`, so that limit must be at least 3 GiB. A run with a lower limit fails as `solver_error` before Julia starts. One solve can then hold up to about twice the limit.

When you set `durable.worker_concurrency`, count both processes for each Sienna solve.

## The solver runtime

The runtime is a Julia project in `backend/runtimes/sienna/`. The `sienna-runtime` workflow builds it into an image for `linux/amd64` and `linux/arm64`, and `backend/runtimes/sienna/pins.toml` names that image by digest. A solve starts the runtime in a run directory, and reads only the files it writes there and its exit status. Composer never loads Julia code into its own process.

### On a laptop

On a laptop, each solve runs the runtime as a container of the pinned image, through Docker or Podman. The run directory is mounted into the container, and the container runs as your user. Composer names each container for its solve, and labels it with the host and the spill directory. When a solve ends, Composer stops and removes its container. When Composer starts, it stops and removes every container with its labels that an earlier Composer left.

`tz-ps-composer provision sienna` pulls the pinned image. It builds nothing. It exits with status 2 when the framework has no runtime to install, and with status 1 when the pull fails. The image is private for now, so a pull without a login is refused. The error then says to run `docker login ghcr.io` or `podman login ghcr.io` with a GitHub token that has the `read:packages` scope, and to provision again.

A run never provisions. A run on a machine without the runtime fails with `solver_not_provisioned`, and its detail names what is missing:

- no `docker` or `podman` on `PATH`: install Docker Desktop or Podman;
- the CLI's daemon does not answer: start Docker Desktop, or run `podman machine start`;
- the pinned image is not present: run `tz-ps-composer provision sienna`.

A `julia` on `PATH` is used in place of the container when every package of the manifest is in a depot that `JULIA_DEPOT_PATH` names.

The Sienna packages are not in the release wheel. Install them from a checkout with `make serve SIENNA=1`.

### In the `-sienna` image

The `-sienna` image holds Composer and the Sienna packages, and copies Julia and the depot from the pinned runtime image. Each solve runs the runtime as a subprocess, because Cloud Run gives a container no Docker socket. A run in the image never provisions. Build it from a checkout:

```text
docker build --target sienna -t tz-ps-composer:<version>-sienna .
```

The main image does not hold the runtime. No workflow publishes the image yet.

## Warehouses

The git and JSON warehouses save a Sienna network. **The PostgreSQL warehouse cannot save a Sienna network.** It stores no components and no attachments for any framework yet, and a Sienna network keeps its carried data in attachments. Use the git warehouse, which is the default, or the JSON warehouse.
