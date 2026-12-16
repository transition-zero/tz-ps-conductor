# Bound to tests/steps/pypsa_constraint_solve.py, with wordings from api_lifecycle.py and
# network_constraints.py, and run by tests/test_features.py.
#
# The expansion network is one bus with a 30 MW load and a gas generator whose capacity
# costs 10 per MW. Holding that capacity at 40 MW or more costs 10 for each further MW,
# which is the floor's dual; a cap of 1000 MW never binds.
#
# The two-generator network is one bus with a 50 MW load and generators "g" and "h" of
# 100 MW each.
#
# The gas-carrier network is the expansion network with its generator of carrier "gas",
# and two GlobalConstraints on the capacity of that carrier: "gas_min" of at least 40 MW
# and "gas_max" of at most 1000 MW.
#
# The Iberian network is the frontend journeys' seed: three buses, twelve generators and
# a day of hourly timesteps, with a GlobalConstraint "co2_limit" holding primary energy at
# most 1,000,000 t. Only gas can emit, and it is never dispatched, so the limit's value is 0.
#
# A constraint's value is its left-hand side as written, constants and all. Its slack is
# how far the value is from the right-hand side, positive while the constraint holds, and 0
# for an equality.

Feature: Solving a PyPSA network with custom constraints

  Scenario: A run reports each custom constraint's value, slack, dual and whether it binds
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "sum(Generator[name=\"gas\"].p_nom) >= 40"}, {"name": "gas_cap", "expression": "sum(Generator.p_nom) <= 1000"}]
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p_nom_opt of 40.0
    And the results report the constraints [{"name": "gas_floor", "value": 40.0, "slack": 0.0, "dual": 10.0, "binding": true}, {"name": "gas_cap", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": false}]

  Scenario: A run solves a constraint in the new forms, a single row reporting its dual
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "Generator[\"gas\"].p_nom / Generator[\"gas\"].capital_cost >= 4"}]
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p_nom_opt of 40.0
    And the results report the constraints [{"name": "gas_floor", "value": 4.0, "slack": 0.0, "dual": 100.0, "binding": true}]

  Scenario: A constraint with a row per component reports each component's dual and whether it binds
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "Generator.p_nom >= 40"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "value": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 40.0, "values": null}]}, "slack": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 0.0, "values": null}]}, "dual": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 10.0, "values": null}]}, "binding": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 1.0, "values": null}]}}]
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "value": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 40.0, "values": null}]}, "slack": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 0.0, "values": null}]}, "dual": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 10.0, "values": null}]}, "binding": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 1.0, "values": null}]}}]

  Scenario: A constraint with a row per timestep reports a dual and whether it binds at each one
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "now, later"
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "spare", "expression": "sum(Generator.p, over=components) >= 0.5 * sum(Load.p_set, over=components)"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "spare", "value": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 60.0, "values": [30.0, 30.0]}]}, "slack": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 30.0, "values": [15.0, 15.0]}]}, "dual": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 0.0, "values": [0.0, 0.0]}]}, "binding": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 0.0, "values": [0.0, 0.0]}]}}]

  # "g" is the cheaper generator, so it would serve all 100 MWh of the first day. Its limit of
  # 60 binds there, at a dual of the 1 that "h" costs more. The second day needs only 40.
  Scenario: A constraint with a row for each day reports its value, slack, dual and binding at the day's first timestep
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "2030-01-01 00:00, 2030-01-01 12:00, 2030-01-02 00:00, 2030-01-02 12:00"
    And the two-generator components are added to "acme"/"baseline"
    And the series item "loads/p_set/l" is put as [50.0, 50.0, 20.0, 20.0]
    And the constraints of the network are replaced with [{"name": "daily", "expression": "sum(Generator[\"g\"].p, over=day) <= 60"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "daily", "value": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 100.0, "values": [60.0, null, 40.0, null]}]}, "slack": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 20.0, "values": [0.0, null, 20.0, null]}]}, "dual": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": -1.0, "values": [-1.0, null, 0.0, null]}]}, "binding": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 1.0, "values": [1.0, null, 0.0, null]}]}}]

  # The load is 50, 0 and 10 MW. "g" would serve all 50 MWh of the first window, and its limit
  # of 40 binds there, at a dual of the 1 that "h" costs more. The second window needs only
  # 10, and no whole window starts at the last timestep. A timestep counts in two windows, so
  # the rows have no total.
  Scenario: A constraint with a row for each rolling window reports it at the window's first timestep, with no total
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "dawn, noon, dusk"
    And the two-generator components are added to "acme"/"baseline"
    And the series item "loads/p_set/l" is put as [50.0, 0.0, 10.0]
    And the constraints of the network are replaced with [{"name": "rolling", "expression": "sum(Generator[\"g\"].p, over=rolling(2)) <= 40"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "rolling", "value": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": null, "values": [40.0, 10.0, null]}]}, "slack": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": null, "values": [0.0, 30.0, null]}]}, "dual": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": null, "values": [-1.0, 0.0, null]}]}, "binding": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": null, "values": [1.0, 0.0, null]}]}}]

  # The wind farm's p_max_pu of 0 at "noon" leaves its row there no variable, so the solve
  # holds no cell for it; its cap of 20 binds at "dawn" and not at "dusk".
  Scenario: A cell a component leaves at one timestep is a gap in that timestep's place
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "dawn, noon, dusk"
    And the expansion components are added to "acme"/"baseline"
    And {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 100.0} is posted to "generators" of "acme"/"baseline"
    And the series item "generators/p_max_pu/wind" is put as [1.0, 0.0, 0.5]
    And the constraints of the network are replaced with [{"name": "wind_cap", "expression": "Generator[name in (wind)].p_max_pu * Generator[name in (wind)].p <= 20"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "wind_cap", "value": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": 35.0, "values": [20.0, null, 15.0]}]}, "slack": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": 5.0, "values": [0.0, null, 5.0]}]}, "dual": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": -50.0, "values": [-50.0, null, 0.0]}]}, "binding": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": 1.0, "values": [1.0, null, 0.0]}]}}]

  Scenario: A solved network's results report its custom constraints
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "sum(Generator[name=\"gas\"].p_nom) >= 40"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "value": 40.0, "slack": 0.0, "dual": 10.0, "binding": true}]

  Scenario: A run of a network without custom constraints reports none
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the results report the constraints []

  Scenario: A custom constraint of constants alone fails the run as invalid, naming it
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "demand_floor", "expression": "sum(Load.p_set) >= 10"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed as "invalid" naming "demand_floor"
    When the version the run authored of network "baseline" of "acme" is fetched
    Then the network reports status "invalid" and no metadata from a solve

  Scenario: A custom constraint reading an input with no value at a timestep fails the run, naming both
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "t0, t1"
    And the two-generator components are added to "acme"/"baseline"
    And a p_set of 10 then NaN is uploaded for generator "h"
    And the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator[\"g\"].p) <= 10 + sum(Generator[\"h\"].p_set)"}]
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed as "invalid" naming "Custom constraint `cap` cannot be held: Generator `h` has no p_set at timestep `t1`."

  Scenario Outline: A single-row constraint answers its value and its slack on <backend> storage
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "sum(Generator.p_nom) >= 10"}, {"name": "gas_cap", "expression": "sum(Generator.p_nom) <= 1000"}, {"name": "gas_exact", "expression": "sum(Generator.p_nom) == 30"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "value": 30.0, "slack": 20.0, "dual": 0.0, "binding": false}, {"name": "gas_cap", "value": 30.0, "slack": 970.0, "dual": 0.0, "binding": false}, {"name": "gas_exact", "value": 30.0, "slack": 0.0, "dual": 10.0, "binding": true}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A GlobalConstraint answers its value, slack, dual and binding
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the gas-carrier components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the global constraints [{"name": "gas_max", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": false, "is_applied": true, "detail": null}, {"name": "gas_min", "value": 40.0, "slack": 0.0, "dual": 10.0, "binding": true, "is_applied": true, "detail": null}]
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results report the global constraints [{"name": "gas_max", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": false, "is_applied": true, "detail": null}, {"name": "gas_min", "value": 40.0, "slack": 0.0, "dual": 10.0, "binding": true, "is_applied": true, "detail": null}]

  Scenario: A network without GlobalConstraints reports none
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the results report the global constraints []

  Scenario: Storage that keeps no run values answers single-row values and leaves out a constraint with a row per cell
    Given a running API against an empty warehouse that keeps no run values
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the gas-carrier components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_cap", "expression": "sum(Generator.p_nom) <= 1000"}, {"name": "each_gas", "expression": "Generator.p_nom >= 1"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the constraints [{"name": "gas_cap", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": false}]
    And the results report the global constraints [{"name": "gas_max", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": false, "is_applied": true, "detail": null}, {"name": "gas_min", "value": 40.0, "slack": 0.0, "dual": 10.0, "binding": true, "is_applied": true, "detail": null}]

  Scenario Outline: A primary-energy GlobalConstraint reports Not applied when no carrier it counts emits
    Given a running API against an empty versioned warehouse
    When the Iberian network is seeded in "acme"/"baseline" with gas emitting <emissions>
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the global constraints <reported>

    Examples:
      | emissions | reported                                                                                                                                                                  |
      | 0.2       | [{"name": "co2_limit", "value": 0.0, "slack": 1000000.0, "dual": 0.0, "binding": false, "is_applied": true, "detail": null}]                                           |
      | nothing   | [{"name": "co2_limit", "value": null, "slack": null, "dual": null, "binding": false, "is_applied": false, "detail": "No carrier has a co2_emissions other than 0."}] |

  Scenario: A GlobalConstraint that nothing in the network falls under reports Not applied
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And {"component_type": "GlobalConstraint", "name": "wind_max", "type": "tech_capacity_expansion_limit", "carrier_attribute": "wind", "sense": "<=", "constant": 10.0} is posted to "global_constraints" of "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the results report the global constraints [{"name": "wind_max", "value": null, "slack": null, "dual": null, "binding": false, "is_applied": false, "detail": "Nothing in the network falls under it."}]

  Scenario Outline: A constraint's value is its left side as written, <case>
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "floor", "expression": "<expression>"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p_nom_opt of 40.0
    And the results report "floor" at the value <value> with the slack <slack>

    Examples:
      | case                                              | expression                                                  | value                                                                                                        | slack                                                                                                       |
      | a constant beside a variable                      | sum(Generator.p_nom) + 5 >= 45                              | 45.0                                                                                                         | 0.0                                                                                                         |
      | a constant alone on the left                      | 45 <= sum(Generator.p_nom) + 5                              | 45.0                                                                                                         | 0.0                                                                                                         |
      | variables on both sides                           | sum(Generator.p_nom) + 5 >= 0.5 * sum(Generator.p_nom) + 25 | 45.0                                                                                                         | 0.0                                                                                                         |
      | a row per component, a constant beside a variable | Generator.p_nom + 5 >= 45                                   | {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 45.0, "values": null}]} | {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 0.0, "values": null}]} |
      | a row per component, a constant alone on the left | 45 <= Generator.p_nom + 5                                   | {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 45.0, "values": null}]} | {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 0.0, "values": null}]} |
