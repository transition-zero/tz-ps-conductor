# Bound to tests/steps/run_comparisons.py, with wordings from run_measures.py,
# network_derived_values.py, calliope_solve.py, calliope_measures.py and api_lifecycle.py,
# and run by tests/test_features.py.
#
# The two-bus network of run_measures.feature: over each timestep the wind at north
# supplies 20 MW and the gas at north 20 MW. The variant adds a coal generator at south
# of 10 MW whose price keeps it off.

Feature: Compare runs across versions, networks and projects

  Scenario: Two runs on different networks compare, with a missing derived value shown as a gap
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network with the extra components [{"component_type": "Generator", "name": "coal", "bus": "south", "carrier": "coal", "p_nom": 10.0, "marginal_cost": 500.0}] in "beta"/"variant"
    And the run is kept as "variant"
    When the derived values of network "baseline" of "acme" are replaced with [{"name": "total", "expression": "sum(Generator.p)"}, {"name": "wind", "expression": "sum(Generator[carrier=\"wind\"].p)"}]
    And the derived values of network "variant" of "beta" are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And runs "baseline, variant" are compared
    Then the API answers 200
    And the comparison lists the runs "baseline, variant"
    And compared derived value "total" is "80, 80"
    And compared derived value "wind" is "40, gap"
    And the compared "supply" of generator "wind_north" is "40, 40"
    And the compared "optimal_capacity" of generator "coal" is "gap, 10"

  Scenario: Derived values whose names differ only in case compare as one, under the first run's spelling
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network in "beta"/"variant"
    And the run is kept as "variant"
    When the derived values of network "baseline" of "acme" are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And the derived values of network "variant" of "beta" are replaced with [{"name": "Total", "expression": "sum(Generator.p)"}]
    And runs "baseline, variant" are compared
    Then the API answers 200
    And the comparison holds one derived value, named "total"
    And compared derived value "total" is "80, 80"

  Scenario: Across different time axes a derived value without time compares, and one over time does not
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network over "t0, t1, t2" in "beta"/"longer"
    And the run is kept as "longer"
    When the derived values of network "baseline" of "acme" are replaced with [{"name": "total", "expression": "sum(Generator.p)"}, {"name": "per_generator", "expression": "sum(Generator.p, over=time)"}, {"name": "hourly", "expression": "sum(Generator.p, over=components)"}]
    And the derived values of network "longer" of "beta" are replaced with [{"name": "total", "expression": "sum(Generator.p)"}, {"name": "per_generator", "expression": "sum(Generator.p, over=time)"}, {"name": "hourly", "expression": "sum(Generator.p, over=components)"}]
    And runs "baseline, longer" are compared over time
    Then the API answers 200
    And the compared runs share no time axis
    And no compared measure holds values per timestep
    And the compared "supply" of generator "wind_north" is "40, 60"
    And compared derived value "total" is "80, 120"
    And the compared derived value "per_generator" of generator "wind_north" is "40, 60"
    And compared derived value "hourly" is not compared, because the runs are on different time axes
    And the problem of compared derived value "hourly" has no position and no end

  Scenario: Runs on one time axis keep their values per timestep
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network with the extra components [{"component_type": "Generator", "name": "coal", "bus": "south", "carrier": "coal", "p_nom": 10.0, "marginal_cost": 500.0}] in "beta"/"variant"
    And the run is kept as "variant"
    When the derived values of network "baseline" of "acme" are replaced with [{"name": "hourly", "expression": "sum(Generator.p, over=components)"}]
    And the derived values of network "variant" of "beta" are replaced with [{"name": "hourly", "expression": "sum(Generator.p, over=components)"}]
    And runs "baseline, variant" are compared over time
    Then the API answers 200
    And the compared runs share the timesteps "t0, t1"
    And the compared "supply" of generator "wind_north" is "20 then 20, 20 then 20" over time
    And compared derived value "hourly" is "40 then 40, 40 then 40" over time

  Scenario: Runs whose labels name the same times share their time axis
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network over "2013-01-01T00:00:00, 2013-01-01T01:00:00" in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network over "2013-01-01 00:00, 2013-01-01 01:00" in "beta"/"variant"
    And the run is kept as "variant"
    When runs "baseline, variant" are compared over time
    Then the API answers 200
    And the compared runs share the timesteps "2013-01-01T00:00:00, 2013-01-01T01:00:00"

  Scenario: Measures compare by group
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    And a succeeded run of the two-bus network with the extra components [{"component_type": "Generator", "name": "coal", "bus": "south", "carrier": "coal", "p_nom": 10.0, "marginal_cost": 500.0}] in "beta"/"variant"
    And the run is kept as "variant"
    When runs "baseline, variant" are compared by "carrier"
    Then the API answers 200
    And the compared "optimal_capacity" of group "gas" is "200, 200"
    And the compared "optimal_capacity" of group "coal" is "gap, 10"

  Scenario: A run that does not exist is not found
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    When runs "baseline, no-such-run" are compared
    Then the API answers 404
    And the problem is a "run-not-found"

  Scenario Outline: A comparison of <case> is refused
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And the run is kept as "baseline"
    When runs "<runs>" are compared
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | case                | runs               |
      | one run             | baseline           |
      | the same run twice  | baseline, baseline |

  @calliope
  Scenario: A measure a run's framework does not provide is a gap
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And a succeeded run of the two-bus network in "beta"/"pypsa"
    And the run is kept as "pypsa"
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is kept as "calliope"
    And runs "pypsa, calliope" are compared by nothing
    Then the API answers 200
    And the "revenue" is absent from "calliope" alone
    And the compared "revenue" of the whole run holds a value for "pypsa" and a gap for "calliope"

  @calliope
  Scenario: Each run's measure is in its own framework's unit
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And a succeeded run of the two-bus network in "beta"/"pypsa"
    And the run is kept as "pypsa"
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is kept as "calliope"
    And runs "pypsa, calliope" are compared by nothing
    Then the API answers 200
    And the compared "optimal_capacity" is in "MW, power"
