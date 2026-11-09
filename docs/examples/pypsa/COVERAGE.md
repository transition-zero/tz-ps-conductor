# PyPSA capability coverage

This report shows how much of PyPSA `tz_ps_composer` covers. It ports PyPSA's own example
models, solves each one, and compares the answer with PyPSA's. It lists what the composer
cannot express or answers differently (the gaps), and what works without change. Each gap
below is asserted in a notebook in this directory.

The gaps are measured with PyPSA 1.4.0 and HiGHS 1.15.1. The notebooks check each gap, so
this report changes only when a gap closes or changes, not after each run. CI does not run
the notebooks, because they added about 40 minutes to each backend test job.
[Run the assessment](#run-the-assessment) says how to run them and when to update this
report.

The examples are the 50 notebooks in PyPSA's
[`docs/examples`](https://github.com/PyPSA/PyPSA/tree/v1.4.0/docs/examples) at v1.4.0, the
version the backend pins. 40 of them solve one model, or several independent models, and
are ported here. 10 need a workflow of dependent solves and are listed under
[Examples left out](#examples-left-out).

## Run the assessment

1. Install the backend environment: `make -C backend install`.
2. Run every notebook: `make -C backend pypsa-coverage`. It needs no network access.
   Each notebook takes between 30 seconds and 5 minutes, and may take up to 900 seconds
   before it times out. Run it on a quiet machine: under heavy load, solves time out.
3. To run one notebook, name it:
   `cd backend && uv run pytest tests/test_examples_notebooks.py --pypsa-coverage -k <notebook_stem>`.

### Read the result

- **A pass** means every comparison matched and every gap is still there.
- **A failure in a gap section that says "the gap has closed"** means the composer now does
  what the section says it cannot. Turn that section into a comparison with PyPSA, and remove or
  narrow the gap in this report.
- **Any other failure** means the notebook broke or the composer regressed. Fix that before you
  update the report.

### Update the report

Update the report only when a run shows that a gap closed or changed. Do not record the
date or commit of a run.

- Update the summary, the gap sections and the coverage table for each gap that closed or
  changed.
- If the PyPSA or HiGHS version changed, set it in the paragraph at the top.

### When the pinned PyPSA version changes

Rebuild the fixtures before the run with the builders under `backend/ci_scripts/`
(`build_pypsa_example_networks.py` and each `build_*_fixture.py`), from `backend/`, with
`uv run python ci_scripts/<builder>.py`. Then compare the notebooks with the new upstream
examples.

## How each notebook works

Each notebook builds the upstream model through `tz_ps_composer` alone, with no PyPSA
import, then solves it. It then builds the same model directly in PyPSA and compares the
objective, the capacities and the time series the example is about. Data comes from
committed fixtures under `backend/tests/fixtures/pypsa_examples/`, so the notebooks run
offline. Each fixture has a builder under `backend/ci_scripts/`.

The PyPSA reference solves with `io_api='direct'` and `set_names=False`, as the composer
does, so HiGHS gets the model by the same route. Where several solutions reach the same
cost, HiGHS can still return a different one for each, because the composer builds the
model in a different order. A notebook then compares what every optimal solution shares,
such as a total or a final value, and not the time series.

A gap is one of four kinds:

| Kind | Meaning |
|---|---|
| Wrong answer | The composer accepts the model and solves it, but the answer differs from PyPSA's. |
| Silent loss | The composer accepts a value and then ignores it, with no warning. |
| Refused | The composer raises an error for an input PyPSA accepts. |
| No API | The composer has no way to ask for it. |

## Summary

Ordered by impact. A wrong answer with no warning comes first, because a user cannot see it.

| # | Gap | Kind | Examples affected | Workaround |
|---|---|---|---|---|
| 1 | [Snapshot weightings](#1-snapshot-weightings) | Silent loss, wrong answer | 13 | Scale each cost type by hand |
| 2 | [Custom constraints sum over the whole horizon only](#2-custom-constraints-sum-over-the-whole-horizon-only) | Wrong answer, refused | 4 | None |
| 3 | [No access to the optimisation model](#3-no-access-to-the-optimisation-model) | No API | 11 | Some, case by case |
| 4 | [Investment periods, and `build_year` and `lifetime` ignored](#4-investment-periods) | No API, silent loss | 1 | None |
| 5 | [Stochastic scenarios](#5-stochastic-scenarios) | No API | 1 | Extensive form by hand |
| 6 | [Power flow](#6-power-flow) | No API | 2, and 1 left out | None |
| 7 | [Security-constrained optimisation](#7-security-constrained-optimisation) | No API | 1 | None |
| 8 | [Network analysis: PTDF, BODF, topology](#8-network-analysis) | No API | 1 | Compute in PyPSA |
| 9 | [Statistics](#9-statistics) | No API | most | Rebuild from prices and dispatch |
| 10 | [Solve options PyPSA takes and the composer refuses](#10-solve-options) | Refused | 3 | Mostly none needed |
| 11 | [Diagnosis of an infeasible model](#11-diagnosis-of-an-infeasible-model) | No API | 1 | By hand |
| 12 | [Periodic operating limits as series](#12-periodic-operating-limits) | Refused | 1 | None |
| 13 | [Import refuses an unnamed network](#13-import-refuses-an-unnamed-network) | Refused | 1 | Pass `name=` |

## The gaps

### 1. Snapshot weightings

The composer has no snapshot weightings. `Network` has no attribute or method for them, and
only components and timesteps reach PyPSA (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py`).
Every snapshot therefore weighs 1 hour.

- **Import drops them with no warning.** `Network.load_network_file` and `Network.import_network`
  read `model_energy.nc` (weight 3) and the solve answers as if the weight were 1.
- **The answer is wrong, not refused.** In every case below the composer's objective equals
  PyPSA's at unit weights, so the translation is right and only the weighting is lost.

| Example | Composer | PyPSA |
|---|---|---|
| capacity-expansion-planning-single-node | 4.152e9 EUR | 10.218e9 EUR |
| islanded-methanol-production | 157.7 M EUR | 223.6 M EUR |
| 3-node-cem | 2.284e9 AUD | 6.851e9 AUD |
| sector-coupling-single-node | 112.18e9 EUR | 142.82e9 EUR |
| stochastic-optimization (medium gas price) | 0.375 M EUR | 0.996 M EUR |
| demand-elasticity | 51,535,977 | 69,652,466 |
| modular-expansion | 6,296,009,122 | 6,552,466,805 |
| periodic-operational-limits | 5,556,028,673 | 6,825,120,818 |
| piecewise-constraints | 6,811,008,673 | 8,286,519,604 |
| replace-generator-storage-units-with-store | 14,831,268.91 | 15,881,838.61 |
| generation-investment-screening-curve | 1,016,000, coal only | 14,706, coal, gas and load shedding |
| maintenance-scheduling (weighted case) | 35,600, 6 snapshots out | 20,400, 2 snapshots out |
| transport-delay (weighted cases) | same objective, different pipeline flows | |

Two consequences are easy to miss:

- **`overnight_cost` is charged for the hours modelled.** PyPSA multiplies the annuity of
  `overnight_cost` by `n.nyears`, the summed weightings divided by 8760 (`pypsa/costs.py`,
  `periodized_cost`). With 3-hourly snapshots at weight 1, the composer charges a third of
  the annuity. A full hourly year, as in example-3, is not affected.
- **Durations count snapshots, not hours.** A `maintenance_duration` of 6 hours over 3-hour
  snapshots takes 6 snapshots out, not 2. A Link `delay` is counted the same way.

**Workaround.** Weight each cost by hand: multiply `marginal_cost` and `overnight_cost` by the
weight, divide `max_hours` by it, divide Store `e_nom` and `e_initial` by it and multiply the
Store's cost per unit of energy by it, then divide bus prices by it afterwards. Leave
`fom_cost` and a hand-made `capital_cost` alone. This matches PyPSA to a relative tolerance
of 1e-4 in every notebook that uses it, but it differs by cost type and is easy to get wrong.

### 2. Custom constraints sum over the whole horizon only

A custom constraint on a dispatch quantity (`Generator.p`, `Link.p0`, `Link.p1`,
`StorageUnit.p_dispatch`) is the weighted sum over every snapshot
(`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/_custom_constraints.py`). It
cannot hold for each snapshot, and it cannot pick a time window.

| Example | Upstream constraint | Composer |
|---|---|---|
| power-to-gas-boiler-chp | Back-pressure and fuel-line limits for each snapshot | Without them the model solves, with no warning, to 75,351 against PyPSA's 162,254, and breaks the back-pressure limit by 7.5 MW in a snapshot. |
| reserve-power | A new `p_reserve` variable and reserve limits for each snapshot | `p_reserve` is refused as an attribute and as a constraint quantity. 1,954 against 2,303. |
| periodic-operational-limits | Monthly minimum and maximum CCGT energy | One annual bound is the closest the grammar allows. It does not bind: 5,556,028,673 against 5,652,675,890. |
| line-loading-limits | A rolling two-snapshot overload budget on a line | No line flow quantity, no new variable, no window. 5,867 against 4,667. |

What works: a linear relation between capacities, with coefficients. This covers the
battery charger ratio in 3-node-cem, the CHP capacity ratio in power-to-gas-boiler-chp, the
Store and Link sizes in replace-generator-storage-units-with-store, the shared capacities of
the stochastic extensive form, and the flow-based domain in both fbmc examples, which has
one snapshot. Each matches PyPSA exactly, with duals.

### 3. No access to the optimisation model

Upstream examples reach the linopy model through `extra_functionality`, `create_model()` and
`solve_model()`. The composer has none of these, and `solve(params={'extra_functionality': ...})`
raises `InvalidSolveParamsError`. Solver variables, such as `Link-n_mod`, are not returned.

| Example | Use upstream | Composer |
|---|---|---|
| power-to-gas-boiler-chp, reserve-power, periodic-operational-limits, line-loading-limits | Constraints for each snapshot, new variables | Gap 2 |
| imperfect-competition | Adds a Cournot term to the objective | Matches, because each term is one generator's own output and goes into `marginal_cost_quadratic`. A term that couples two generators has no workaround. |
| fbmc-simple-example | Adds a net-position variable to the nodal balance | The link-and-pool formulation gives the same answer. |
| 3-node-cem, replace-generator-storage-units-with-store | Capacity ratios | Custom constraints match. |
| demand-supply-bids, example-2 | Prints the objective and constraints | Not available. |
| modular-committable | Reads `Link-n_mod` | `p_nom_opt / p_nom_mod` gives the same number. |

### 4. Investment periods

There are no investment periods, period weightings or `multi_investment_periods`.
`build_year` and `lifetime` are accepted and held (`find_value` returns them), but the solve
ignores them: multi-investment-optimisation gives 365,755 with or without them, against
PyPSA's 17,981,241, with different capacities. This is a silent loss.

### 5. Stochastic scenarios

There is no `set_scenarios`. stochastic-optimization reproduces PyPSA with an extensive form
built by hand: one copy of the system per scenario, costs scaled by probability, and a custom
constraint tying each capacity to the first copy's. It matches, but grows with scenarios
times capacities, and a missing tie gives a wrong plan with no error.

### 6. Power flow

There is no `pf()` or `lpf()`, and no way to fix the optimised dispatch first. The bus
results hold `v_ang` but not `v_mag_pu`, and line losses read 0. In example-2 PyPSA's power
flow gives more than 0.1 MW of losses; in transformer-example voltage magnitudes vary with
the tap (0.911 to 1.021 per unit at the LV bus). minimal-example-pf is power flow only and is
left out.

### 7. Security-constrained optimisation

There is no `optimize_security_constrained` and no `lpf_contingency`. In scigrid-sclopf the
composer's N-0 objective is 332,384 against PyPSA's secure 426,153, and its dispatch loads the
worst line to 68.9 times its rating after an outage, against 1.0.

### 8. Network analysis

There is no `determine_network_topology`, `calculate_PTDF` or `calculate_BODF`.
fbmc-building-domain computes the factors in PyPSA and writes the domain into the composer
as numbers.

### 9. Statistics

There is no equivalent of `n.statistics` (supply, revenue, market value, capex, opex,
energy balance). Notebooks rebuild what they need from prices and dispatch. That is only
correct when every snapshot weighs 1 (gap 1).

### 10. Solve options

Each of these raises `InvalidSolveParamsError`:

| Option | Example | Effect here |
|---|---|---|
| `committable_big_m` | committable-extendable | None: the default gives the same answer. |
| `reformulate_sos` | piecewise-constraints | None with HiGHS. |
| `solver_options={'output_flag': False}` | cfd-ppa-settlement | The HiGHS log cannot be silenced. It is not on the allow list in `tz_ps_pypsa/solve_options.py`. |

`solver='gurobi'` is refused on this machine because Gurobi is not installed or licensed, which
is correct. Several upstream examples name Gurobi, and the notebooks use HiGHS.

### 11. Diagnosis of an infeasible model

tracing-infeasibilities: the composer reports `INFEASIBLE` and the detail
`pypsa solve warning: infeasible`, and nothing about which constraints conflict.
`compute_infeasibilities=True` changes nothing, because HiGHS cannot compute an irreducible
infeasible set, and `n.model.format_infeasibilities()` has no equivalent.

### 12. Periodic operating limits

`p_min_periodic` and `p_max_periodic` as series are refused with
`InvalidComponentAttributesError` ("not series-capable for this component").

### 13. Import refuses an unnamed network

PyPSA's default network name is `''`. Importing such a file (sector-coupling-single-node)
raises a `ValidationError` that names a model field, not the file. Passing `name=` to
`Network.load_network_file` avoids it.

## What works

These matched PyPSA exactly and need no change:

- Quadratic costs (QP on HiGHS), demand bids with `sign=-1`, negative prices.
- Unit commitment: part load, minimum up and down times, start-up, shut-down and stand-by
  costs, time-varying start-up costs, ramp limits, `linearized_unit_commitment`.
- Modular capacity (`p_nom_mod`) on generators and links, with and without commitment.
- Maintenance scheduling (`maintainable`, `maintenance_duration`, `maintenance_pu`,
  `maintenance_events`), when snapshots weigh 1.
- Multi-port links (`bus2`, `bus3`, negative efficiencies), time-varying efficiency, Store
  standing loss, `e_min_pu` series, link `delay` and `delay2` at weight 1.
- `GlobalConstraint` (`primary_energy`) with its dual, Carrier `co2_emissions`.
- Piecewise capital cost, marginal cost and efficiency curves through `set_curve`, including
  a non-convex curve as a MIP.
- Line `s_max_pu` as a constant and as a series, `v_ang_max`, extendable lines, standard and
  custom `LineType` and `TransformerType`, tap positions and phase shifters in the
  optimisation.
- Duals: bus prices, custom constraint duals, and, with `assign_all_duals` (on by default), the link and line
  `mu_lower` and `mu_upper`.
- `overnight_cost`, `discount_rate`, `lifetime` and `fom_cost` at weight 1.
- `slice_timesteps` in place of `optimize(snapshots=...)`.

Not composer gaps, though an upstream notebook trips on them:

- unit-commitment sets `initial_status`. PyPSA 1.4.0 does not declare it and ignores it; the
  composer refuses it.
- A Line with `s_nom` and no `x` fails inside PyPSA 1.4.0 itself (`LinAlgError` in voltage
  angle post-processing). demand-supply-bids sets `x=0.01`.

## Examples left out

These need several dependent solves, so they test a workflow the composer does not offer
rather than one model. Each is itself a gap at the workflow level.

| Example | Why |
|---|---|
| rolling-horizon, water-value, scigrid-lopf-then-pf | Rolling horizon: each window starts from the last. |
| myopic-pathway | Periods solved in turn, each freezing the last one's capacities. |
| mga, near-opt-space | Alternatives bounded by a first solve's cost. |
| gsa, time-series-aggregation | Sweeps of many solves. |
| scigrid-redispatch | A market solve, then a redispatch fixed to its dispatch. |
| minimal-example-pf | Power flow only (gap 6). |

Parts of ported examples were left out for the same reason: the dependent re-solve in
generation-investment-screening-curve, the rolling-horizon section of unit-commitment, and
the EEV and VSS evaluation in stochastic-optimization.

## Coverage

| Example | Notebook | Matches PyPSA | Gaps |
|---|---|---|---|
| 3-node-cem | [expand_capacity_across_three_regions](3-node-cem/expand_capacity_across_three_regions.ipynb) | With workaround | 1, 3 |
| ac-dc-lopf | [optimise_a_meshed_ac_dc_network_from_a_file](ac-dc-lopf/optimise_a_meshed_ac_dc_network_from_a_file.ipynb) | Yes | - |
| battery-electric-vehicle-charging | [charge_a_vehicle_from_workplace_solar](battery-electric-vehicle-charging/charge_a_vehicle_from_workplace_solar.ipynb) | Yes | - |
| biomass-synthetic-fuels-carbon-management | [manage_carbon_with_biomass_and_synthetic_fuels](biomass-synthetic-fuels-carbon-management/manage_carbon_with_biomass_and_synthetic_fuels.ipynb) | Yes | - |
| capacity-expansion-planning-single-node | [plan_capacity_for_one_electricity_node](capacity-expansion-planning-single-node/plan_capacity_for_one_electricity_node.ipynb) | With workaround | 1 |
| cfd-ppa-settlement | [settle_cfds_and_ppas_on_a_solved_market](cfd-ppa-settlement/settle_cfds_and_ppas_on_a_solved_market.ipynb) | Yes | 9, 10 |
| chained-hydro-reservoirs | [size_turbines_on_chained_reservoirs](chained-hydro-reservoirs/size_turbines_on_chained_reservoirs.ipynb) | Yes | - |
| chp-fixed-heat-power-ratio | [size_a_combined_heat_and_power_plant](chp-fixed-heat-power-ratio/size_a_combined_heat_and_power_plant.ipynb) | Yes | - |
| committable-extendable | [commit_and_size_a_generator_together](committable-extendable/commit_and_size_a_generator_together.ipynb) | Yes | 10 |
| demand-elasticity | [make_demand_elastic](demand-elasticity/make_demand_elastic.ipynb) | With workaround | 1 |
| demand-supply-bids | [clear_supply_and_demand_bids](demand-supply-bids/clear_supply_and_demand_bids.ipynb) | Yes | 3 |
| example-1 | [build_the_two_zone_market](example-1/build_the_two_zone_market.ipynb) | Yes | - |
| example-2 | [build_the_three_zone_market_with_power_flow](example-2/build_the_three_zone_market_with_power_flow.ipynb) | Optimisation only | 3, 6 |
| example-3 | [build_the_data_centre_network](example-3/build_the_data_centre_network.ipynb) | Yes | - |
| fbmc-building-domain | [build_a_flow_based_domain_and_clear_the_market](fbmc-building-domain/build_a_flow_based_domain_and_clear_the_market.ipynb) | Yes | 8 |
| fbmc-simple-example | [clear_a_market_inside_a_flow_based_domain](fbmc-simple-example/clear_a_market_inside_a_flow_based_domain.ipynb) | Yes | 3 |
| generation-investment-screening-curve | [size_generators_from_a_load_duration_curve](generation-investment-screening-curve/size_generators_from_a_load_duration_curve.ipynb) | With workaround | 1 |
| imperfect-competition | [compare_competition_and_cournot_in_one_market](imperfect-competition/compare_competition_and_cournot_in_one_market.ipynb) | With workaround | 3 |
| islanded-methanol-production | [make_methanol_on_an_island](islanded-methanol-production/make_methanol_on_an_island.ipynb) | With workaround | 1 |
| line-loading-limits | [limit_line_loading_on_a_three_bus_triangle](line-loading-limits/limit_line_loading_on_a_three_bus_triangle.ipynb) | All but the overload budget | 2, 3 |
| maintenance-scheduling | [schedule_generator_maintenance](maintenance-scheduling/schedule_generator_maintenance.ipynb) | All but the weighted case | 1 |
| modular-committable | [commit_modules_of_a_generator_and_a_link](modular-committable/commit_modules_of_a_generator_and_a_link.ipynb) | Yes | 3 |
| modular-expansion | [size_a_nuclear_plant_in_modules](modular-expansion/size_a_nuclear_plant_in_modules.ipynb) | With workaround | 1 |
| multi-investment-optimisation | [plan_investments_across_four_periods](multi-investment-optimisation/plan_investments_across_four_periods.ipynb) | No | 4 |
| negative-prices-kvl-baker | [show_negative_prices_from_a_congested_line](negative-prices-kvl-baker/show_negative_prices_from_a_congested_line.ipynb) | Yes | - |
| periodic-operational-limits | [limit_a_generator_by_month](periodic-operational-limits/limit_a_generator_by_month.ipynb) | Baseline only | 1, 2, 3, 12 |
| piecewise-constraints | [price_an_electrolyser_with_piecewise_curves](piecewise-constraints/price_an_electrolyser_with_piecewise_curves.ipynb) | With workaround | 1, 10 |
| power-to-gas-boiler-chp | [model_a_boiler_and_chp_with_a_feasible_operating_region](power-to-gas-boiler-chp/model_a_boiler_and_chp_with_a_feasible_operating_region.ipynb) | No | 2, 3 |
| power-to-heat-water-tank | [store_heat_in_a_water_tank](power-to-heat-water-tank/store_heat_in_a_water_tank.ipynb) | Yes | - |
| replace-generator-storage-units-with-store | [replace_a_storage_unit_with_a_store](replace-generator-storage-units-with-store/replace_a_storage_unit_with_a_store.ipynb) | With workaround | 1, 3 |
| reserve-power | [dispatch_four_generators_with_a_reserve_requirement](reserve-power/dispatch_four_generators_with_a_reserve_requirement.ipynb) | Without reserve only | 2, 3 |
| scigrid-sclopf | [dispatch_the_german_grid_with_the_n_minus_0_lopf](scigrid-sclopf/dispatch_the_german_grid_with_the_n_minus_0_lopf.ipynb) | N-0 only | 7 |
| sector-coupling-single-node | [couple_heat_hydrogen_gas_and_vehicles_to_one_node](sector-coupling-single-node/couple_heat_hydrogen_gas_and_vehicles_to_one_node.ipynb) | With workaround | 1, 13 |
| simple-electricity-market-examples | [build_electricity_markets_from_one_zone_to_three](simple-electricity-market-examples/build_electricity_markets_from_one_zone_to_three.ipynb) | Yes | - |
| stochastic-optimization | [plan_generation_under_gas_price_uncertainty](stochastic-optimization/plan_generation_under_gas_price_uncertainty.ipynb) | With workaround | 1, 5 |
| tracing-infeasibilities | [trace_an_infeasible_solve](tracing-infeasibilities/trace_an_infeasible_solve.ipynb) | Same status | 11 |
| transformer-example | [optimise_transformers_with_taps_and_phase_shifts](transformer-example/optimise_transformers_with_taps_and_phase_shifts.ipynb) | Optimisation only | 6 |
| transport-delay | [send_flow_through_a_delayed_pipeline](transport-delay/send_flow_through_a_delayed_pipeline.ipynb) | All but the weighted cases | 1 |
| uc-prices | [price_a_unit_commitment_market](uc-prices/price_a_unit_commitment_market.ipynb) | Yes | - |
| unit-commitment | [commit_generators_with_operating_limits](unit-commitment/commit_generators_with_operating_limits.ipynb) | Yes | - |
