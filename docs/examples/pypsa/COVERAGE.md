# PyPSA capability coverage

This report shows how much of PyPSA `tz_ps_conductor` covers. It ports PyPSA's own example
models, solves each one, and compares the answer with PyPSA's. It lists what Conductor
cannot express or answers differently (the gaps), and what works without change. Each gap
below is asserted in a notebook in this directory.

The gaps are measured with PyPSA 1.4.0 and HiGHS 1.15.1. The notebooks check each gap, so
this report changes only when a gap closes or changes, not after each run. CI runs
example-3 with the other backend tests, and the notebooks marked `pypsa_weightings` in
`backend/tests/test_examples_notebooks.py` in a job of their own. It does not run the
others, because together they added about 40 minutes to each backend test job.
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
- **A failure in a gap section that says "the gap has closed"** means Conductor now does
  what the section says it cannot. Turn that section into a comparison with PyPSA, and remove or
  narrow the gap in this report.
- **Any other failure** means the notebook broke or Conductor regressed. Fix that before you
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

Each notebook builds the upstream model through `tz_ps_conductor` alone, with no PyPSA
import, then solves it. It then builds the same model directly in PyPSA and compares the
objective, the capacities and the time series the example is about. Data comes from
committed fixtures under `backend/tests/fixtures/pypsa_examples/`, so the notebooks run
offline. Each fixture has a builder under `backend/ci_scripts/`.

The PyPSA reference solves with `io_api='direct'` and `set_names=False`, as Conductor
does, so HiGHS gets the model by the same route. Where several solutions reach the same
cost, HiGHS can still return a different one for each, because Conductor builds the
model in a different order. A notebook then compares what every optimal solution shares,
such as a total or a final value, and not the time series.

A gap is one of four kinds:

| Kind | Meaning |
|---|---|
| Wrong answer | Conductor accepts the model and solves it, but the answer differs from PyPSA's. |
| Silent loss | Conductor accepts a value and then ignores it, with no warning. |
| Refused | Conductor raises an error for an input PyPSA accepts. |
| No API | Conductor has no way to ask for it. |

## Summary

Ordered by impact. A wrong answer with no warning comes first, because a user cannot see it.

| # | Gap | Kind | Examples affected | Workaround |
|---|---|---|---|---|
| 2 | [Custom constraints cannot add a variable](#2-custom-constraints-cannot-add-a-variable) | Wrong answer, refused | 2 | None |
| 3 | [No access to the optimisation model](#3-no-access-to-the-optimisation-model) | No API | 11 | Some, case by case |
| 4 | [Investment periods, and `build_year` and `lifetime` ignored](#4-investment-periods) | No API, silent loss | 1 | None |
| 5 | [Stochastic scenarios](#5-stochastic-scenarios) | No API | 1 | Extensive form by hand |
| 6 | [Power flow](#6-power-flow) | No API | 2, and 1 left out | None |
| 7 | [Security-constrained optimisation](#7-security-constrained-optimisation) | No API | 1 | None |
| 8 | [Network analysis: PTDF, BODF, topology](#8-network-analysis) | No API | 1 | Compute in PyPSA |
| 9 | [Statistics](#9-statistics) | No API | most | Rebuild from prices and dispatch |
| 10 | [Solve options PyPSA takes and Conductor refuses](#10-solve-options) | Refused | 3 | Mostly none needed |
| 11 | [Diagnosis of an infeasible model](#11-diagnosis-of-an-infeasible-model) | No API | 1 | By hand |
| 12 | [Periodic operating limits as series](#12-periodic-operating-limits) | Refused | 1 | A custom constraint with `over=month` |
| 13 | [Import refuses an unnamed network](#13-import-refuses-an-unnamed-network) | Refused | 1 | Pass `name=` |
| 14 | [No duals for a problem with integer variables](#14-no-duals-for-a-problem-with-integer-variables) | Not reported | 1 | None needed: the values PyPSA gives are zeros |

## The gaps

### 2. Custom constraints cannot add a variable

A custom constraint is linear in the quantities a network already holds. It can hold at
each snapshot, over all snapshots, or over a window of snapshots: each day, each month or
each rolling window. `backend/README.md` gives the rules for a window. A custom
constraint cannot add a decision variable.

| Example | Upstream constraint | Conductor |
|---|---|---|
| reserve-power | A new `p_reserve` variable and reserve limits for each snapshot | `p_reserve` is refused as an attribute and as a constraint quantity. 1,954 against 2,303. |
| line-loading-limits | A new `excess` variable on a line's flow limits, and a rolling two-snapshot budget on it | A constraint cannot add the variable. 5,867 against 4,667. |

What works:

- A linear relation between capacities, with coefficients. This covers the battery
  charger ratio in 3-node-cem, the CHP capacity ratio in power-to-gas-boiler-chp, the
  Store and Link sizes in replace-generator-storage-units-with-store, the shared
  capacities of the stochastic extensive form, and the flow-based domain in both fbmc
  examples, which has one snapshot. Each matches PyPSA exactly, with duals.
- A limit for each month. In periodic-operational-limits, two constraints on
  `mean(Generator[name=CCGT].p, over=month)` hold the monthly minimum and maximum CCGT
  energy. The objective, the sizes and the CCGT energy match PyPSA, at 6,939,903,613.
- A limit for each snapshot. The back-pressure and fuel-line limits in
  power-to-gas-boiler-chp match PyPSA, at 162,254.

### 3. No access to the optimisation model

Upstream examples reach the linopy model through `extra_functionality`, `create_model()` and
`solve_model()`. Conductor has none of these, and `solve(params={'extra_functionality': ...})`
raises `InvalidSolveParamsError`. Solver variables, such as `Link-n_mod`, are not returned.

| Example | Use upstream | Conductor |
|---|---|---|
| power-to-gas-boiler-chp | Back-pressure and fuel-line limits for each snapshot | Custom constraints match. |
| reserve-power, line-loading-limits | New variables | Gap 2 |
| periodic-operational-limits | Monthly energy limits | Custom constraints with `over=month` match. |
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
Conductor's N-0 objective is 332,384 against PyPSA's secure 426,153, and its dispatch loads the
worst line to 68.9 times its rating after an outage, against 1.0.

### 8. Network analysis

There is no `determine_network_topology`, `calculate_PTDF` or `calculate_BODF`.
fbmc-building-domain computes the factors in PyPSA and writes the domain into Conductor
as numbers.

### 9. Statistics

There is no equivalent of `n.statistics` (supply, revenue, market value, capex, opex,
energy balance). Notebooks rebuild what they need from prices and dispatch, and must weight
each snapshot by its weighting to do so.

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

tracing-infeasibilities: Conductor reports `INFEASIBLE` and the detail
`pypsa solve warning: infeasible`, and nothing about which constraints conflict.
`compute_infeasibilities=True` changes nothing, because HiGHS cannot compute an irreducible
infeasible set, and `n.model.format_infeasibilities()` has no equivalent.

### 12. Periodic operating limits

`p_min_periodic` and `p_max_periodic` as series are refused with
`InvalidComponentAttributesError` ("not series-capable for this component"). In
periodic-operational-limits, custom constraints with `over=month` hold the same limits and
match PyPSA.

### 13. Import refuses an unnamed network

PyPSA's default network name is `''`. Importing such a file (sector-coupling-single-node)
raises a `SourceNameRefusedError`. Its message says to pass `name`, and passing `name=` to
`Network.load_network_file` avoids it.

### 14. No duals for a problem with integer variables

HiGHS answers a dual of 0 for every row of a problem with integer variables. PyPSA stores
those zeros, so the integer solve in uc-prices gives a `marginal_price` of 0 in every
snapshot. Conductor stores no dual for such a problem: the results hold no
`marginal_price`, and the run's metadata says why under `duals_not_reported`. The
objective, dispatch and commitment match PyPSA. The relaxed solve in the same example has
duals, and its prices match.

## What works

These matched PyPSA exactly and need no change:

- Quadratic costs (QP on HiGHS), demand bids with `sign=-1`, negative prices.
- Unit commitment: part load, minimum up and down times, start-up, shut-down and stand-by
  costs, time-varying start-up costs, ramp limits, `linearized_unit_commitment`.
- Modular capacity (`p_nom_mod`) on generators and links, with and without commitment.
- Maintenance scheduling (`maintainable`, `maintenance_duration`, `maintenance_pu`,
  `maintenance_events`), with `maintenance_duration` in weighted hours.
- Multi-port links (`bus2`, `bus3`, negative efficiencies), time-varying efficiency, Store
  standing loss, `e_min_pu` series, link `delay` and `delay2` in weighted hours.
- `GlobalConstraint` (`primary_energy`) with its dual, Carrier `co2_emissions`.
- Piecewise capital cost, marginal cost and efficiency curves through `set_curve`, including
  a non-convex curve as a MIP.
- Line `s_max_pu` as a constant and as a series, `v_ang_max`, extendable lines, standard and
  custom `LineType` and `TransformerType`, tap positions and phase shifters in the
  optimisation.
- A custom constraint for each calendar month (`over=month`), with a weighted mean over
  the month.
- Duals: bus prices, custom constraint duals, and, with `assign_all_duals` (on by default), the link and line
  `mu_lower` and `mu_upper`.
- `overnight_cost`, `discount_rate`, `lifetime` and `fom_cost`, with the annuity charged for
  the summed objective weightings over 8760 hours.
- Snapshot weightings (`objective`, `generators` and `stores`), set on the network or kept
  from an imported file, including weightings that differ from each other and from 1.
- `slice_timesteps` in place of `optimize(snapshots=...)`.

Not Conductor gaps, though an upstream notebook trips on them:

- unit-commitment sets `initial_status`. PyPSA 1.4.0 does not declare it and ignores it; the
  Conductor refuses it.
- A Line with `s_nom` and no `x` fails inside PyPSA 1.4.0 itself (`LinAlgError` in voltage
  angle post-processing). demand-supply-bids sets `x=0.01`.

## Examples left out

These need several dependent solves, so they test a workflow Conductor does not offer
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
| 3-node-cem | [expand_capacity_across_three_regions](3-node-cem/expand_capacity_across_three_regions.ipynb) | Yes | 3 |
| ac-dc-lopf | [optimise_a_meshed_ac_dc_network_from_a_file](ac-dc-lopf/optimise_a_meshed_ac_dc_network_from_a_file.ipynb) | Yes | - |
| battery-electric-vehicle-charging | [charge_a_vehicle_from_workplace_solar](battery-electric-vehicle-charging/charge_a_vehicle_from_workplace_solar.ipynb) | Yes | - |
| biomass-synthetic-fuels-carbon-management | [manage_carbon_with_biomass_and_synthetic_fuels](biomass-synthetic-fuels-carbon-management/manage_carbon_with_biomass_and_synthetic_fuels.ipynb) | Yes | - |
| capacity-expansion-planning-single-node | [plan_capacity_for_one_electricity_node](capacity-expansion-planning-single-node/plan_capacity_for_one_electricity_node.ipynb) | Yes | - |
| cfd-ppa-settlement | [settle_cfds_and_ppas_on_a_solved_market](cfd-ppa-settlement/settle_cfds_and_ppas_on_a_solved_market.ipynb) | Yes | 9, 10 |
| chained-hydro-reservoirs | [size_turbines_on_chained_reservoirs](chained-hydro-reservoirs/size_turbines_on_chained_reservoirs.ipynb) | Yes | - |
| chp-fixed-heat-power-ratio | [size_a_combined_heat_and_power_plant](chp-fixed-heat-power-ratio/size_a_combined_heat_and_power_plant.ipynb) | Yes | - |
| committable-extendable | [commit_and_size_a_generator_together](committable-extendable/commit_and_size_a_generator_together.ipynb) | Yes | 10 |
| demand-elasticity | [make_demand_elastic](demand-elasticity/make_demand_elastic.ipynb) | Yes | - |
| demand-supply-bids | [clear_supply_and_demand_bids](demand-supply-bids/clear_supply_and_demand_bids.ipynb) | Yes | 3 |
| example-1 | [build_the_two_zone_market](example-1/build_the_two_zone_market.ipynb) | Yes | - |
| example-2 | [build_the_three_zone_market_with_power_flow](example-2/build_the_three_zone_market_with_power_flow.ipynb) | Optimisation only | 3, 6 |
| example-3 | [build_the_data_centre_network](example-3/build_the_data_centre_network.ipynb) | Yes | - |
| fbmc-building-domain | [build_a_flow_based_domain_and_clear_the_market](fbmc-building-domain/build_a_flow_based_domain_and_clear_the_market.ipynb) | Yes | 8 |
| fbmc-simple-example | [clear_a_market_inside_a_flow_based_domain](fbmc-simple-example/clear_a_market_inside_a_flow_based_domain.ipynb) | Yes | 3 |
| generation-investment-screening-curve | [size_generators_from_a_load_duration_curve](generation-investment-screening-curve/size_generators_from_a_load_duration_curve.ipynb) | Yes | - |
| imperfect-competition | [compare_competition_and_cournot_in_one_market](imperfect-competition/compare_competition_and_cournot_in_one_market.ipynb) | With workaround | 3 |
| islanded-methanol-production | [make_methanol_on_an_island](islanded-methanol-production/make_methanol_on_an_island.ipynb) | Yes | - |
| line-loading-limits | [limit_line_loading_on_a_three_bus_triangle](line-loading-limits/limit_line_loading_on_a_three_bus_triangle.ipynb) | All but the overload budget | 2, 3 |
| maintenance-scheduling | [schedule_generator_maintenance](maintenance-scheduling/schedule_generator_maintenance.ipynb) | Yes | - |
| modular-committable | [commit_modules_of_a_generator_and_a_link](modular-committable/commit_modules_of_a_generator_and_a_link.ipynb) | Yes | 3 |
| modular-expansion | [size_a_nuclear_plant_in_modules](modular-expansion/size_a_nuclear_plant_in_modules.ipynb) | Yes | - |
| multi-investment-optimisation | [plan_investments_across_four_periods](multi-investment-optimisation/plan_investments_across_four_periods.ipynb) | No | 4 |
| negative-prices-kvl-baker | [show_negative_prices_from_a_congested_line](negative-prices-kvl-baker/show_negative_prices_from_a_congested_line.ipynb) | Yes | - |
| periodic-operational-limits | [limit_a_generator_by_month](periodic-operational-limits/limit_a_generator_by_month.ipynb) | Yes | 3, 12 |
| piecewise-constraints | [price_an_electrolyser_with_piecewise_curves](piecewise-constraints/price_an_electrolyser_with_piecewise_curves.ipynb) | Yes | 10 |
| power-to-gas-boiler-chp | [model_a_boiler_and_chp_with_a_feasible_operating_region](power-to-gas-boiler-chp/model_a_boiler_and_chp_with_a_feasible_operating_region.ipynb) | Yes | 3 |
| power-to-heat-water-tank | [store_heat_in_a_water_tank](power-to-heat-water-tank/store_heat_in_a_water_tank.ipynb) | Yes | - |
| replace-generator-storage-units-with-store | [replace_a_storage_unit_with_a_store](replace-generator-storage-units-with-store/replace_a_storage_unit_with_a_store.ipynb) | Yes | 3 |
| reserve-power | [dispatch_four_generators_with_a_reserve_requirement](reserve-power/dispatch_four_generators_with_a_reserve_requirement.ipynb) | Without reserve only | 2, 3 |
| scigrid-sclopf | [dispatch_the_german_grid_with_the_n_minus_0_lopf](scigrid-sclopf/dispatch_the_german_grid_with_the_n_minus_0_lopf.ipynb) | N-0 only | 7 |
| sector-coupling-single-node | [couple_heat_hydrogen_gas_and_vehicles_to_one_node](sector-coupling-single-node/couple_heat_hydrogen_gas_and_vehicles_to_one_node.ipynb) | With workaround | 13 |
| simple-electricity-market-examples | [build_electricity_markets_from_one_zone_to_three](simple-electricity-market-examples/build_electricity_markets_from_one_zone_to_three.ipynb) | Yes | - |
| stochastic-optimization | [plan_generation_under_gas_price_uncertainty](stochastic-optimization/plan_generation_under_gas_price_uncertainty.ipynb) | With workaround | 5 |
| tracing-infeasibilities | [trace_an_infeasible_solve](tracing-infeasibilities/trace_an_infeasible_solve.ipynb) | Same status | 11 |
| transformer-example | [optimise_transformers_with_taps_and_phase_shifts](transformer-example/optimise_transformers_with_taps_and_phase_shifts.ipynb) | Optimisation only | 6 |
| transport-delay | [send_flow_through_a_delayed_pipeline](transport-delay/send_flow_through_a_delayed_pipeline.ipynb) | Yes | - |
| uc-prices | [price_a_unit_commitment_market](uc-prices/price_a_unit_commitment_market.ipynb) | Yes | 14 |
| unit-commitment | [commit_generators_with_operating_limits](unit-commitment/commit_generators_with_operating_limits.ipynb) | Yes | - |
