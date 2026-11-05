# Methodology: how Composer solves a Sienna network

This page states what a run of a Sienna network solves. It gives the formulation behind each line of the behaviour, the slack penalty, and what the run does not model. Use it to decide whether a Sienna result answers your question.

A run solves single-stage economic dispatch over the whole time axis. [PowerOperationsModels.jl](https://github.com/NREL-Sienna/PowerOperationsModels.jl) builds the problem and [HiGHS](https://highs.dev) solves it. A Julia program, the solver runtime, does this in a process of its own. Composer sends it the network and reads the results back. The solved network records the version of each Julia package that took part, under `PowerSystems.jl version` and `PowerOperationsModels.jl version` in its metadata.

## The formulation, by component type

| Component | PowerOperationsModels.jl formulation | What it means |
| --- | --- | --- |
| Network | `PTDFNetworkModel` | A DC approximation with no losses. Flows follow the power transfer distribution factors of the network. One energy balance holds for each bus and snapshot. |
| `Line`, `TwoWindingTransformer` | `StaticBranch` | The flow stays within the rating in both directions. A flow is positive from the arc's `from` bus to its `to` bus. |
| `ThermalStandard` | `ThermalBasicDispatch` | The unit is always on. Its output is between `active_power_limits_min` and `active_power_limits_max`. It pays its variable cost for each MWh. |
| `RenewableDispatch` | `RenewableFullDispatch` | The output is between zero and the series times `rating`. The unit can curtail. |
| `RenewableNonDispatch` | `FixedOutput` | The output is the series times `rating`. The unit cannot curtail. |
| `PowerLoad` | `StaticPowerLoad` | The demand is the series times `max_active_power`. It is fixed. |
| `HydroDispatch` | `HydroDispatchRunOfRiver` | The output is up to its series. There is no reservoir. |
| `EnergyReservoirStorage` | `StorageDispatchWithReserves` | See "Storage" below. The formulation takes none of its reserve, reservation, energy-target, cycling or regularisation options. |

`ACBus`, `Arc`, `Area`, `LoadZone` and `TransformerCircuit` describe the network. They add no variable of their own.

### Cost

A unit's cost comes from its `operation_cost`, which is a linear or a piecewise cost curve. The run adds the cost of each snapshot, which is the cost rate times the length of the snapshot. Start-up and shut-down costs are in the document and are not used.

### Time

The length of every snapshot is the resolution of the time axis. Hourly snapshots last one hour, and `PT30M` snapshots last half an hour. The axis must be regular. A network with no time axis, no resolution, or an irregular axis does not start a run.

### Series

A series holds numbers that multiply a component attribute. A load's series multiplies `max_active_power`. A renewable's series multiplies `rating`. Raising the attribute raises the effective series, and the stored numbers do not change. This is how Sienna uses a series, and how PyPSA uses `p_max_pu`.

### Storage

A storage unit starts at `initial_storage_capacity_level` times `storage_capacity`. In each snapshot `t` the stored energy `E` follows this balance:

```text
E_t = E_(t-1) + (efficiency_in * charge_power_t - discharge_power_t / efficiency_out) * dt
```

`dt` is the snapshot length in hours. The energy stays within `storage_level_limits`, and the charge and discharge power stay within their limits. **The unit can end the horizon at any energy.** Nothing ties the final energy to the initial energy.

The formulation does not stop a unit from charging and discharging in the same snapshot. A system with storage can therefore have more than one optimum. For such a system, compare the objective and check the constraints. Do not compare each dispatch value.

The run does not use `storage_target`, `cycle_limits`, `self_discharge` or `standing_loss`.

## Slack penalty

By default, a shortfall or an oversupply makes the run fail as `infeasible`. The failure detail holds the status and the message of HiGHS. An oversupply is thermal minimums plus fixed renewables above the demand.

The solve option `use_slacks` adds two balance slack variables at the reference bus of each connected network. One meets demand that the generation cannot meet. The other takes supply that nothing can use. Both cost `BALANCE_SLACK_COST`, which is 1e6 per per-unit of power on the system base, for each snapshot. On a system with the usual 100 MVA base, such as `c_sys5`, that is 10,000 per MWh of unserved or excess energy. A check on `c_sys5` with the load at its reference bus raised above the generation gave this figure.

The reference `ACBus` of each connected network then reads back `unserved_power` and `excess_power` series. No other bus has them. A shortfall that the line ratings cannot carry to the reference bus is still infeasible, because the slack sits at the reference bus only.

The slacks make a run succeed where the data is wrong. Read `unserved_power` and `excess_power` before you trust a result.

## Outputs and units

Inputs keep the units that the document gives them, and a run never changes them. Outputs have fixed natural units:

| Output | On | Unit |
| --- | --- | --- |
| `active_power_dispatch` | `ThermalStandard`, `RenewableDispatch`, `HydroDispatch` | MW |
| `flow` | `Line`, `TransformerCircuit` | MW |
| `unserved_power`, `excess_power` | the reference `ACBus` | MW |
| `charge_power`, `discharge_power` | `EnergyReservoirStorage` | MW |
| `energy_stored` | `EnergyReservoirStorage` | MWh |

The solved network also holds the objective and the solve time. A document written from a solved network holds the inputs only, because a Sienna document has no field for a result.

## Parity with a direct solve

A run matches a direct PowerOperationsModels.jl solve of the same document with the same package versions and HiGHS options. The objective agrees within 1e-6 relative. Each output value agrees within the larger of 1e-6 relative and 1e-6 MW. For a system whose optimum is not unique, only the objective and the constraints are compared.

## What is not modelled

The run does not model:

- **Commitment.** Thermal units are always on. There is no start-up, shut-down, minimum up time or minimum down time.
- **Ramp limits.** `ramp_limits_up` and `ramp_limits_down` are in the document and the run ignores them. A check with a ramp limit near zero on one `c_sys5` unit gave the same objective and the same dispatch.
- **Reserves.** A reserve in the document is carried, and a carried reserve refuses the run. See the reference page.
- **Forecasts.** A forecast is carried and written back unchanged. The run uses the `SingleTimeSeries` of the modelled components, over one window.
- **Rolling horizons and several stages.** There is one problem for the whole time axis.
- **Losses, reactive power and voltages.** The network model is lossless and uses active power only.
- **Dynamics and investments.** These are carried data.
- **Other device types.** Composer models thirteen types. Any other injection, branch or service type is carried data, and a carried type that would take part in the dispatch refuses the run.

[Known differences](known-differences.md) compares these choices with PyPSA.
