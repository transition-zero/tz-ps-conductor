# Bound to tests/steps/calliope_constraints.py, with wordings from calliope_solve.py,
# network_constraints.py, pypsa_constraint_check.py, series_patch.py and api_lifecycle.py,
# and run by tests/test_features.py.
#
# The notebook network, on Calliope, holds nodes region1 and region2; supply tech "ccgt"
# (carrier out power) placed at region1 as ccgt@region1; demand tech "demand_power"
# (carrier in power) placed at region2 as demand_power@region2, with a demand of 1000 in
# every timestep; and transmission tech "ac" (power in and out) from region1 to region2,
# which has no TechNode. Over 48 timesteps ac delivers exactly 48000 to region2.

@calliope
Feature: Calliope checks and solves a network's custom constraints in its own vocabulary

  Scenario Outline: A save refuses a constraint Calliope cannot resolve at its position, <case>
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "broken", "expression": "<expression>"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" at position <position>
    And the refusal says "<message>"
    And the network is still at the version that was remembered

    Examples:
      | case                     | expression                                  | position | message                                                |
      | a PyPSA quantity         | sum(flow_cap) + sum(Generator.p_nom) <= 5   | 20       | Calliope has no quantity `Generator.p_nom`             |
      | a key the variable lacks | sum(storage_cap[carriers=\"power\"]) <= 5   | 16       | `storage_cap` cannot be filtered by `carriers`         |

  Scenario: A save refuses a Global math holding the maths name Composer keeps for the constraints
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And the network's current version is remembered
    When the Global's math is set to "composer_constraints: {constraints: {}}"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal says "Composer applies the network's custom constraints under that name"
    And the network is still at the version that was remembered

  Scenario: A check counts the components each Calliope quantity matches
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints [{"name": "caps", "expression": "sum(flow_cap[techs=\"ccgt\"]) + sum(flow_cap[techs=\"ac\"]) <= 5"}, {"name": "power", "expression": "sum(flow_out[carriers=\"power\"]) >= 0"}] are checked against the network
    Then the API answers 200
    And the check reports
      """
      {
        "constraints": [
          {
            "name": "caps",
            "problems": [],
            "quantities": [
              {"quantity": "flow_cap", "position": 0, "variables": 1, "constants": 0},
              {"quantity": "flow_cap", "position": 30, "variables": 1, "constants": 0}
            ]
          },
          {
            "name": "power",
            "problems": [],
            "quantities": [
              {"quantity": "flow_out", "position": 0, "variables": 2, "constants": 0}
            ]
          }
        ]
      }
      """

  Scenario Outline: A Calliope filter that matches nothing is a warning on a check, <case>
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints [{"name": "cap", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check warns "<message>" at position <position>

    Examples:
      | case                               | expression                                            | position | message                                                     |
      | a tech the network lacks           | sum(flow_cap[techs=\"gas\"]) <= 5                     | 13       | `flow_cap` covers no tech `gas`.                            |
      | a tech the variable does not cover | sum(flow_out[techs=\"demand_power\"]) <= 5            | 13       | `flow_out` covers no tech `demand_power`.                   |
      | filters that never coincide        | sum(flow_cap[techs=\"ccgt\", nodes=\"region2\"]) <= 5 | 0        | `flow_cap` covers nothing that matches all of these filters. |
      | a variable the network lacks       | sum(storage_cap) <= 5                                 | 0        | The network holds nothing `storage_cap` covers.             |

  Scenario: A Calliope run reports whether each custom constraint binds, with its dual
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "sum(flow_out[techs=\"ac\", nodes=\"region2\"]) <= 48000"}, {"name": "loose", "expression": "sum(flow_out[techs=\"ac\"]) <= 100000"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report the constraints "delivered" binding and "loose" not binding, each with a dual
