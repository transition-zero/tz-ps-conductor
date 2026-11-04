# Bound to tests/steps/calliope_constraints.py, with wordings from calliope_solve.py,
# network_constraints.py, pypsa_constraint_check.py, series_patch.py and api_lifecycle.py,
# and run by tests/test_features.py.
#
# The notebook network, on Calliope, holds nodes region1 and region2; supply tech "ccgt"
# (carrier out power) placed at region1 as ccgt@region1; demand tech "demand_power"
# (carrier in power) placed at region2 as demand_power@region2, with a demand of 1000 in
# every timestep; and transmission tech "ac" (power in and out) from region1 to region2,
# which has no TechNode, so its quantities are the Tech's. Over 48 timesteps ac delivers exactly 48000 to region2.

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
      | case                     | expression                                              | position | message                                                |
      | a PyPSA quantity         | sum(TechNode.flow_cap) + sum(Generator.p_nom) <= 5      | 29       | Calliope has no quantity on `Generator`                |
      | a variable it lacks      | sum(TechNode.flow_cap) + sum(TechNode.p_nom) <= 5       | 38       | Calliope has no quantity `p_nom`                       |
      | a key the variable lacks | sum(TechNode[carriers=\"power\"].storage_cap) <= 5      | 13       | `storage_cap` cannot be filtered by `carriers`         |
      | a bare reference         | TechNode[\"ccgt@region1\"].flow_cap <= 5               | 0        | Calliope does not take this form of constraint yet.    |
      | a sum over time          | sum(TechNode.flow_cap) <= sum(Tech.flow_cap, over=time) | 26       | Calliope does not take this form of constraint yet.    |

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
    When the constraints [{"name": "caps", "expression": "sum(TechNode[techs=\"ccgt\"].flow_cap) + sum(Tech[techs=\"ac\"].flow_cap) <= 5"}, {"name": "power", "expression": "sum(TechNode[carriers=\"power\"].flow_out) + sum(Tech[carriers=\"power\"].flow_out) >= 0"}] are checked against the network
    Then the API answers 200
    And the check reports
      """
      {
        "constraints": [
          {
            "name": "caps",
            "problems": [],
            "quantities": [
              {"quantity": "TechNode.flow_cap", "position": 0, "variables": 1, "constants": 0},
              {"quantity": "Tech.flow_cap", "position": 39, "variables": 1, "constants": 0}
            ]
          },
          {
            "name": "power",
            "problems": [],
            "quantities": [
              {"quantity": "TechNode.flow_out", "position": 0, "variables": 1, "constants": 0},
              {"quantity": "Tech.flow_out", "position": 43, "variables": 1, "constants": 0}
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
      | case                               | expression                                                     | position | message                                                     |
      | a tech the network lacks           | sum(TechNode[techs=\"gas\"].flow_cap) <= 5                     | 13       | `flow_cap` covers no tech `gas`.                            |
      | a tech the variable does not cover | sum(TechNode[techs=\"demand_power\"].flow_out) <= 5            | 13       | `flow_out` covers no tech `demand_power`.                   |
      | a transmission tech on a TechNode  | sum(TechNode[techs=\"ac\"].flow_cap) <= 5                      | 13       | `flow_cap` covers no tech `ac`.                             |
      | filters that never coincide        | sum(TechNode[techs=\"ccgt\", nodes=\"region2\"].flow_cap) <= 5 | 0        | `flow_cap` covers nothing that matches all of these filters. |
      | a variable the network lacks       | sum(TechNode.storage_cap) <= 5                                 | 0        | The network holds nothing `storage_cap` covers.             |

  Scenario: A Calliope run reports whether each custom constraint binds, with its dual
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) <= 48000"}, {"name": "loose", "expression": "sum(Tech.flow_out) <= 60000"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report the constraints "delivered" binding and "loose" not binding, each with a dual
