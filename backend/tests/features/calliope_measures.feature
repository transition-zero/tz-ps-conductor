# Bound to tests/steps/calliope_measures.py, with wordings from calliope_solve.py,
# calliope_constraints.py, network_derived_values.py, derived_value_results.py,
# run_measures.py and api_lifecycle.py, and run by tests/test_features.py.
#
# The notebook network, on Calliope, as calliope_constraints.feature describes it: ccgt at
# region1 meets a demand of 1000 at region2 in each of 48 timesteps, through the
# transmission tech ac.

@calliope
Feature: Calliope's measures and the built-ins it provides

  Scenario: A Calliope run's measures and capacity factor come from its own solve
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the derived values of the network are replaced with [{"name": "cf", "expression": "capacity_factor(TechNode[techs=\"ccgt\"])"}, {"name": "total_timestep_weight", "expression": "total_timestep_weight()"}, {"name": "hours", "expression": "hours()"}, {"name": "objective", "expression": "objective()"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is the run read
    And every measure of the run is queried
    Then the API answers 200
    And the measures are "optimal_capacity, supply, withdrawal, capex, opex"
    When the derived values of the run are calculated
    Then the API answers 200
    And derived value "cf" of "ccgt@region1" is Calliope's own systemwide capacity factor of "ccgt"
    And derived value "total_timestep_weight" is the number 48
    And derived value "hours" is the number 48
    And derived value "objective" is the Calliope run's objective

  Scenario: A draft custom statistic is worked out against a Calliope run, and saved nowhere
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the derived values of the network are replaced with [{"name": "kept", "expression": "objective()"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is the run read
    And the derived values [{"name": "draft_weight", "expression": "total_timestep_weight()"}, {"name": "broken", "expression": "total_timestep_weight("}] are drafted against the run
    Then the API answers 200
    And derived value "draft_weight" is the number 48
    And derived value "broken" has a problem
    And the drafts are live
    When the derived values of the run are calculated
    Then the derived values are "kept"

  Scenario: A Calliope run's measures are in Calliope's own units, unscaled
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is the run read
    And every measure of the run is queried
    Then the API answers 200
    And the measures are in these units
      | measure          | unit   |
      | optimal_capacity | power  |
      | supply           | energy |
      | withdrawal       | energy |
      | capex            | cost   |
      | opex             | cost   |

  # ac, a transmission tech, holds its measures on its Tech, which is its own tech and has
  # no one node.
  Scenario: A Calliope run's measures group and filter by each TechNode's tech and node
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When the Calliope run is the run read
    And the run's "withdrawal" is queried by "techs" over time
    Then the API answers 200
    And the "withdrawal" has one group for each of "ac, demand_power"
    When the run's "supply" is queried by "techs" where "nodes" is "region1"
    Then the API answers 200
    And the "supply" has one group for each of "ccgt"
    When the run's "supply" is queried by "nodes" where "component_type" is "TechNode"
    Then the API answers 200
    And the "supply" has one group for each of "region1"
    When the run's "withdrawal" is queried by "nodes" where "techs" is "demand_power"
    Then the API answers 200
    And the "withdrawal" has one group for each of "region2"

  Scenario Outline: A Calliope network refuses <case>, which Calliope does not provide
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "calliope" framework
    And the derived values of the network are replaced with [{"name": "x", "expression": "<expression>"}]
    Then the API answers 422
    And the problem is a "invalid-derived-values"
    And the refusal says "<message>"

    Examples:
      | case         | expression             | message                                                            |
      | revenue      | revenue()              | `revenue` is not a function or a measure of a Calliope network.      |
      | market_value | market_value(TechNode) | `market_value` is not a function or a measure of a Calliope network. |
      | curtailment  | curtailment()          | `curtailment` is not a function or a measure of a Calliope network.  |
      | a price      | Bus.marginal_price     | Calliope has no component type `Bus`.                              |
