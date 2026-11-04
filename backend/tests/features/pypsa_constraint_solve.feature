# Bound to tests/steps/pypsa_constraint_solve.py, with wordings from api_lifecycle.py and
# network_constraints.py, and run by tests/test_features.py.
#
# The expansion network is one bus with a 30 MW load and a gas generator whose capacity
# costs 10 per MW. Holding that capacity at 40 MW or more costs 10 for each further MW,
# which is the floor's dual; a cap of 1000 MW never binds.
#
# The two-generator network is one bus with a 50 MW load and generators "g" and "h" of
# 100 MW each.

Feature: Solving a PyPSA network with custom constraints

  Scenario: A run reports each custom constraint's dual and whether it binds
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
    And the results report the constraints [{"name": "gas_floor", "dual": 10.0, "binding": true}, {"name": "gas_cap", "dual": 0.0, "binding": false}]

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
    And the results report the constraints [{"name": "gas_floor", "dual": 100.0, "binding": true}]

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
    And the results report the constraints [{"name": "gas_floor", "dual": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 10.0, "values": null}]}, "binding": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 1.0, "values": null}]}}]
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "dual": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 10.0, "values": null}]}, "binding": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 1.0, "values": null}]}}]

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
    And the results report the constraints [{"name": "spare", "dual": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 0.0, "values": [0.0, 0.0]}]}, "binding": {"dimensions": ["time"], "rows": [{"component_type": null, "component": null, "total": 0.0, "values": [0.0, 0.0]}]}}]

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
    And the results report the constraints [{"name": "wind_cap", "dual": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": -50.0, "values": [-50.0, null, 0.0]}]}, "binding": {"dimensions": ["components", "time"], "rows": [{"component_type": "Generator", "component": "wind", "total": 1.0, "values": [1.0, null, 0.0]}]}}]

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
    And the results report the constraints [{"name": "gas_floor", "dual": 10.0, "binding": true}]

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
    Then the network reports status "invalid" and no metadata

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
