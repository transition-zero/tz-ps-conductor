Feature: Calliope checks and solves a network's custom constraints in its own vocabulary
  A Calliope constraint names Calliope's quantities on techs and tech nodes, filtered by
  tech, node and carrier. A save refuses a constraint Calliope cannot resolve, a check
  counts what each quantity matches and warns of a filter that matches nothing, and a solve
  reports for each constraint whether it binds, with its value, slack and dual.

  # The two-region notebook network holds global "global"; nodes "region1" and "region2";
  # supply tech "ccgt", at region1 as tech node "ccgt@region1"; demand tech
  # "demand_power", at region2 as tech node "demand_power@region2", with a demand of 1000
  # in each of 48 hourly snapshots; and transmission tech "ac" from region1 to region2,
  # which has no tech node, so its quantities are on the tech. Over the 48 snapshots ac
  # delivers 48000 to region2.

  Scenario Outline: A save refuses a constraint Calliope cannot resolve, and saves nothing: <case>
    Given a project with the Calliope two-region notebook network
    When the modeller sets the constraints
      | name   | expression   |
      | broken | <expression> |
    Then constraint "broken" is refused at characters <position> to <end>: <message>
    And the network has no new version

    Examples:
      | case                     | expression                                         | position | end | message                                                                                                         |
      | a PyPSA quantity         | sum(TechNode.flow_cap) + sum(Generator.p_nom) <= 5 | 29       | 38  | Calliope has no quantity on `Generator`. Use `TechNode` or `Tech`.                                              |
      | a variable it lacks      | sum(TechNode.flow_cap) + sum(TechNode.p_nom) <= 5  | 38       | 43  | Calliope has no quantity `p_nom`. Use `flow_cap`, `storage_cap`, `flow_out` or `flow_in`.                       |
      | a key the variable lacks | sum(TechNode[carriers="power"].storage_cap) <= 5   | 13       | 29  | `storage_cap` cannot be filtered by `carriers`. Use `name`, `nodes` or `techs`.                                 |
      | a label compared         | sum(TechNode[techs < 5].flow_cap) <= 5             | 13       | 22  | `techs` is text, so it can't be compared with `<`.                                                              |
      | a product of variables   | TechNode.flow_cap * TechNode.flow_cap <= 5         | 18       | 19  | Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number. |
      | sides sharing nothing    | TechNode.flow_cap <= Tech.flow_cap                 | 18       | 20  | The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row. |

  Scenario: A save refuses a global math holding the maths name Conductor keeps for the constraints
    Given a project with the Calliope two-region notebook network
    When the modeller changes global "global" to hold math "conductor_constraints: null"
    Then the edit is refused because the math of global "global" breaks a rule: names "conductor_constraints", but Conductor applies the network's custom constraints under that name; rename it
    And the edit makes no new version of the network

  Scenario: A check counts the components each Calliope quantity matches
    Given a project with the Calliope two-region notebook network
    When the modeller checks the constraints
      | name  | expression                                                                                |
      | caps  | sum(TechNode[techs="ccgt"].flow_cap) + sum(Tech[techs="ac"].flow_cap) <= 5                |
      | power | sum(TechNode[carriers="power"].flow_out) + sum(Tech[carriers="power"].flow_out) >= 0      |
    Then the check finds nothing wrong with constraint "caps"
    And the check finds nothing wrong with constraint "power"
    And the check counts, for constraint "caps"
      | quantity          | position | variables | constants |
      | TechNode.flow_cap | 4        | 1         | 0         |
      | Tech.flow_cap     | 43       | 1         | 0         |
    And the check counts, for constraint "power"
      | quantity          | position | variables | constants |
      | TechNode.flow_out | 4        | 1         | 0         |
      | Tech.flow_out     | 47       | 1         | 0         |

  Scenario Outline: A Calliope filter that matches nothing is a warning on a check: <case>
    Given a project with the Calliope two-region notebook network
    When the modeller checks the constraint "cap" of "<expression>"
    Then the check warns of constraint "cap" at characters <position> to <end>: <message>

    Examples:
      | case                               | expression                                              | position | end | message                                                      |
      | a tech the network lacks           | sum(TechNode[techs="gas"].flow_cap) <= 5                | 13       | 24  | `flow_cap` covers no tech `gas`.                             |
      | a tech the variable does not cover | sum(TechNode[techs="demand_power"].flow_out) <= 5       | 13       | 33  | `flow_out` covers no tech `demand_power`.                    |
      | a transmission tech on a tech node | sum(TechNode[techs="ac"].flow_cap) <= 5                 | 13       | 23  | `flow_cap` covers no tech `ac`.                              |
      | filters that never coincide        | sum(TechNode[techs="ccgt", nodes="region2"].flow_cap) <= 5 | 4     | 52  | `flow_cap` covers nothing that matches all of these filters. |
      | a variable the network lacks       | sum(TechNode.storage_cap) <= 5                          | 4        | 24  | The network holds nothing `storage_cap` covers.              |

  Scenario: A Calliope network takes a constraint with a row per cell
    Given a project with the Calliope two-region notebook network
    When the modeller sets the constraints
      | name     | expression                                                                     |
      | per_cell | TechNode[techs like "cc*"].flow_out <= 2 * TechNode["ccgt@region1"].flow_cap   |
      | hourly   | mean(Tech[techs="ac"].flow_out, over=components) <= 0.5 * total_timestep_weight() |
    Then the network has a new version

  @calliope
  Scenario: A Calliope run reports whether each custom constraint binds, with its value, slack and dual
    Given a project with the Calliope two-region notebook network
    And the network holds the constraints
      | name      | expression                                                |
      | delivered | sum(Tech[techs="ac", nodes="region2"].flow_out) <= 48000  |
      | loose     | sum(Tech.flow_out) <= 60000                               |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "delivered" is binding
    And the constraint "loose" is not binding
    And the constraint "delivered" has a dual
    And the constraint "loose" has a dual
    And the constraint "delivered" holds a value of 48000 with a slack of 0
    And the constraint "loose" holds a slack of 60000 less its value

  @calliope
  Scenario Outline: A Calliope constraint's value is its left side as written: <case>
    Given a project with the Calliope two-region notebook network
    And the network holds the constraints
      | name      | expression   |
      | delivered | <expression> |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "delivered" holds a value of 48005 with a slack of 0

    Examples:
      | case                         | expression                                                                                                       |
      | a constant beside a variable | sum(Tech[techs="ac", nodes="region2"].flow_out) + 5 <= 48005                                                     |
      | a constant alone on the left | 48005 >= sum(Tech[techs="ac", nodes="region2"].flow_out) + 5                                                     |
      | variables on both sides      | sum(Tech[techs="ac", nodes="region2"].flow_out) + 5 <= 0.5 * sum(Tech[techs="ac", nodes="region2"].flow_out) + 24005 |

  @calliope
  Scenario: A Calliope constraint with a row per snapshot keeps its written left side in each snapshot
    Given a project with the Calliope two-region notebook network
    And the network holds the constraints
      | name      | expression                                                                     |
      | delivered | 1005 >= sum(Tech[techs="ac", nodes="region2"].flow_out, over=components) + 5   |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "delivered" holds a value of 1005 with a slack of 0 in each of the 48 snapshots

  @calliope
  Scenario: A Calliope run reports where a constraint with a row per snapshot binds, with a dual in each snapshot
    Given a project with the Calliope two-region notebook network
    And the network holds the constraints
      | name      | expression                                                              |
      | delivered | sum(Tech[techs="ac", nodes="region2"].flow_out, over=components) <= 1000 |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "delivered" is binding in 48 of the 48 snapshots, with a dual in each
    And the constraint "delivered" holds a value of 1000 with a slack of 0 in each of the 48 snapshots

  @calliope
  Scenario: A Calliope run lists a constraint it kept no values of by cell, with no value, slack or dual
    Given a project with the Calliope two-region notebook network
    And the network holds the constraints
      | name | expression                                 |
      | caps | TechNode[techs="ccgt"].flow_cap <= 100000  |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "caps" is listed with no cells, and no value, slack or dual
