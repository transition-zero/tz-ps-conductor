# Known differences between Sienna and PyPSA results

This page records where a Sienna result and a PyPSA result for the same system can differ, and why. It starts with the comparison of `c_sys5` that the [notebook](c_sys5_in_sienna_and_pypsa.ipynb) makes. It then lists each difference between the two models, with the case where it reaches a result.

Both results come from Composer. The Sienna one comes from PowerOperationsModels.jl, and the PyPSA one from PyPSA 1.4.0. Both use HiGHS. The [methodology](methodology.md) states the Sienna side.

## The `c_sys5` comparison

The notebook builds `c_sys5` as a Sienna network and as a PyPSA network, solves both through Composer, and joins the generator dispatch of the two results frames on snapshot and generator name. It translates the system like this:

- Each `ThermalStandard` is a `Generator` with `p_nom` at its maximum output in MW, `p_min_pu` at its minimum over its maximum, and its linear cost as `marginal_cost`.
- Each `PowerLoad` is a `Load` with `p_set` equal to its series times `max_active_power` times `base_power`.
- Each `Line` is a `Line` with `s_nom` at its rating in MVA, and with the reactance changed from per unit to ohms on the bus voltage.
- The PyPSA network gets no ramp limit, minimum up time, minimum down time or start-up cost.

The comparison has 240 values of dispatch (48 snapshots and five generators) and 288 line flows. This table gives the largest difference:

| Result | Largest difference |
| --- | --- |
| Objective | 4e-16 relative |
| Generator dispatch | 3e-13 MW |
| Line flow | 2e-13 MW |

**No result of the `c_sys5` comparison differs by more than 1e-9.** The notebook asserts this with a tolerance of 1e-6, and a test of the documentation checks the 1e-9 stated here against the same run. The unedited `c_sys5` agrees to the same degree: the two objectives are 511,169.50528032455 and 511,169.50528032484.

Three differences remain between the two frames, and none is a difference in a result:

| Difference | Explanation |
| --- | --- |
| Values that differ in about the thirteenth decimal place | Two separate solves of the same problem differ in floating-point noise. |
| A PyPSA value of `-0.0` where Sienna gives `0.0` | Both are zero. The sign of a zero has no meaning. |
| The column names: `active_power_dispatch` and `flow` for Sienna, `p` and `p0` for PyPSA | These are the names of the output attributes in each framework. Both are in MW. A PyPSA line also has `p1`, which is `-p0` because the model is lossless. |

The agreement holds for `c_sys5` and the translation above. It does not mean the two models are the same. The next section lists where they differ, and says which differences `c_sys5` does not reach.

## Differences between the models

### Storage end state

A Sienna storage unit **ends the horizon at any energy**. Nothing ties the last energy to the first. A PyPSA `StorageUnit` has the switch `cyclic_state_of_charge`, and PyPSA 1.4.0 sets it to false by default, so by default it also ends at any energy. When you set it to true, PyPSA ties the final state to the initial state. Sienna has no such option, so a PyPSA system with a cyclic storage unit has no Sienna counterpart. A check with one PyPSA unit that starts at 10 MWh shows the default: the unit ends the two snapshots at 0 MWh.

`c_sys5` has no storage, so this does not reach its results.

### Storage start state and losses

A Sienna unit starts at `initial_storage_capacity_level` times `storage_capacity`. A PyPSA unit starts at `state_of_charge_initial`, which is 0 MWh by default. A translation must set it. Sienna reads `efficiency_in` and `efficiency_out`, which PyPSA calls `efficiency_store` and `efficiency_dispatch`. Sienna does not read `self_discharge` or `standing_loss`, and PyPSA reads `standing_loss`.

Neither model stops a unit from charging and discharging in the same snapshot, so a system with storage can have more than one optimum. Compare the objective of such a system, not each value.

### Thermal minimums

A Sienna thermal unit is always on, so its `active_power_limits_min` binds in every snapshot. A system whose minimums are above its demand is infeasible without `use_slacks`. A PyPSA generator has no minimum unless you set `p_min_pu`, which is 0 by default. With `p_min_pu` set, a generator that cannot commit keeps its minimum, as in Sienna. A generator you mark `committable` can switch off, which Sienna cannot do.

The translation sets `p_min_pu` from `active_power_limits_min`. All five `c_sys5` units have a minimum of 0, so this does not reach its results. A system with a minimum above zero gives the same result in both only if you carry the minimum across.

### Ramp limits, up and down times, start-up costs

Sienna ignores `ramp_limits_up`, `ramp_limits_down`, `time_limits_up`, `time_limits_down` and the start-up and shut-down costs. A check that set one `c_sys5` unit to a ramp limit near zero gave the same objective and dispatch as before. PyPSA applies `ramp_limit_up` and `ramp_limit_down` when you set them, and applies the commitment parameters to a committable generator.

`c_sys5` documents ramp limits for four units, and the translation leaves them out of the PyPSA network. If you put them in, the PyPSA result can differ from the Sienna result.

### Snapshot length

Sienna gives every snapshot the length of the time axis resolution. PyPSA, as Composer builds it, weighs every snapshot as one hour, whatever the spacing of the timestamps. A check with four 30-minute snapshots of a constant 100 MW at 10 per MWh gave a PyPSA objective of 4,000. The same energy in Sienna costs 2,000, because it counts 200 MWh.

`c_sys5` has hourly snapshots, so this does not reach its results. With any other resolution, the PyPSA objective and energy differ by the ratio of one hour to the resolution.

### Unserved and excess power

With `use_slacks`, Sienna can leave demand unserved or supply unused at the reference bus, at 10,000 per MWh on a 100 MVA base, and it reports the amounts as `unserved_power` and `excess_power`. PyPSA has no such variable. A PyPSA system that cannot meet demand is infeasible, unless you add a generator with a high cost to stand in for the slack. The `c_sys5` run needs no slack.

### Network model and costs

Both models use a DC approximation with no losses, and neither reads the line resistance. Both use the line reactances, and on `c_sys5` they give the same flows. Sienna limits a flow by the line `rating`, and the translation sets the PyPSA `s_nom` to it. The translation does not carry the `angle_limits` of a line, and the flows of `c_sys5` stay within them.

The translation handles linear cost curves only. A piecewise or a quadratic curve in a Sienna `operation_cost` needs a PyPSA counterpart that the notebook does not build.

### Series

A Sienna series multiplies a component attribute, such as `max_active_power` for a load. A PyPSA series is usually a per-unit factor, such as `p_max_pu`, on `p_nom`, and a load's `p_set` is in MW. The translation multiplies a load's series out into MW. A Sienna forecast is carried data, and PyPSA has no counterpart.

## Adding a row to this page

When the benchmark team finds a result that differs between a Sienna and a PyPSA solve, add a row to the table of the comparison, with one explanation. The [manual checks](manual-checks.md) say how the team records the review.
