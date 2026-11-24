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
    And the refusal locates "body.constraints.0.expression" from <position> to <end>
    And the refusal says "<message>"
    And the network is still at the version that was remembered

    Examples:
      | case                     | expression                                              | position | end      | message                                                |
      | a PyPSA quantity         | sum(TechNode.flow_cap) + sum(Generator.p_nom) <= 5      | 29       | 38       | Calliope has no quantity on `Generator`                |
      | a variable it lacks      | sum(TechNode.flow_cap) + sum(TechNode.p_nom) <= 5       | 38       | 43       | Calliope has no quantity `p_nom`                       |
      | a key the variable lacks | sum(TechNode[carriers=\"power\"].storage_cap) <= 5      | 13       | 29       | `storage_cap` cannot be filtered by `carriers`         |
      | a label compared         | sum(TechNode[techs < 5].flow_cap) <= 5                  | 13       | 22       | `techs` is text, so it can't be compared with `<`.     |
      | a product of variables   | TechNode.flow_cap * TechNode.flow_cap <= 5              | 18       | 19       | Two variables can't be multiplied                      |
      | sides sharing nothing    | TechNode.flow_cap <= Tech.flow_cap                      | 18       | 20       | The two sides share no component.                      |

  Scenario: A save refuses a Global math holding the maths name Conductor keeps for the constraints
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And the network's current version is remembered
    When the Global's math is set to "conductor_constraints: {constraints: {}}"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal says "Conductor applies the network's custom constraints under that name"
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
              {"quantity": "TechNode.flow_cap", "position": 4, "variables": 1, "constants": 0},
              {"quantity": "Tech.flow_cap", "position": 43, "variables": 1, "constants": 0}
            ]
          },
          {
            "name": "power",
            "problems": [],
            "quantities": [
              {"quantity": "TechNode.flow_out", "position": 4, "variables": 1, "constants": 0},
              {"quantity": "Tech.flow_out", "position": 47, "variables": 1, "constants": 0}
            ]
          }
        ]
      }
      """

  Scenario Outline: A Calliope filter that matches nothing is a warning on a check, <case>
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints [{"name": "cap", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check warns "<message>" from <position> to <end>

    Examples:
      | case                               | expression                                                     | position | end      | message                                                     |
      | a tech the network lacks           | sum(TechNode[techs=\"gas\"].flow_cap) <= 5                     | 13       | 24       | `flow_cap` covers no tech `gas`.                            |
      | a tech the variable does not cover | sum(TechNode[techs=\"demand_power\"].flow_out) <= 5            | 13       | 33       | `flow_out` covers no tech `demand_power`.                   |
      | a transmission tech on a TechNode  | sum(TechNode[techs=\"ac\"].flow_cap) <= 5                      | 13       | 23       | `flow_cap` covers no tech `ac`.                             |
      | filters that never coincide        | sum(TechNode[techs=\"ccgt\", nodes=\"region2\"].flow_cap) <= 5 | 4        | 52       | `flow_cap` covers nothing that matches all of these filters. |
      | a variable the network lacks       | sum(TechNode.storage_cap) <= 5                                 | 4        | 24       | The network holds nothing `storage_cap` covers.             |

  Scenario: A Calliope run reports whether each custom constraint binds, with its value, slack and dual
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) <= 48000"}, {"name": "loose", "expression": "sum(Tech.flow_out) <= 60000"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report the constraints "delivered" binding and "loose" not binding, each with a dual
    And the Calliope run's results report "delivered" at a value of 48000 with a slack of 0
    And the Calliope run's results report "loose" with a slack of 60000 less its value

  Scenario Outline: A Calliope constraint's value is its left side as written, <case>
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "<expression>"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report "delivered" at a value of 48005 with a slack of 0

    Examples:
      | case                         | expression                                                                                                                  |
      | a constant beside a variable | sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) + 5 <= 48005                                                            |
      | a constant alone on the left | 48005 >= sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) + 5                                                            |
      | variables on both sides      | sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) + 5 <= 0.5 * sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) + 24005 |

  Scenario: A Calliope constraint with a row per timestep keeps its written left side at each timestep
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "1005 >= sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out, over=components) + 5"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report "delivered" at a value of 1005 with a slack of 0 at each of 48 timesteps

  Scenario: A Calliope network takes a constraint with a row per cell
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "per_cell", "expression": "TechNode[techs like \"cc*\"].flow_out <= 2 * TechNode[\"ccgt@region1\"].flow_cap"}, {"name": "hourly", "expression": "mean(Tech[techs=\"ac\"].flow_out, over=components) <= 0.5 * total_timestep_weight()"}]
    Then the API answers 200

  Scenario: A Calliope run reports where a per-timestep constraint binds, with a value, slack and dual at each timestep
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out, over=components) <= 1000"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results report "delivered" binding at 48 of 48 timesteps, with a dual at each
    And the Calliope run's results report "delivered" at a value of 1000 with a slack of 0 at each of 48 timesteps

  Scenario: A Calliope run lists a constraint it kept no per-cell values of, with no dual
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "caps", "expression": "TechNode[techs=\"ccgt\"].flow_cap <= 100000"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And the Calliope run's results list "caps" with no cells, and no value, slack or dual
