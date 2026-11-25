Feature: A network's custom constraints
  A custom constraint is an expression the modeller names, such as a cap on the capacity of
  gas, which the solve must keep. The network holds its constraints beside its inputs. A
  change of them saves a new version, which drops the network's results, as a solve under
  other constraints can give other results. Composer checks each expression before it saves
  it.

  Scenario: Constraints are saved in one new version, each with its description
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the constraints
      | name    | expression                              | description     |
      | gas_cap | sum(Generator[name="gas"].p_nom) <= 500 | Gas stays small |
      | floor   | sum(Generator.p_nom) >= 10              |                 |
    Then the network has a new version
    And the network holds the constraints
      | name    | expression                              | description     |
      | gas_cap | sum(Generator[name="gas"].p_nom) <= 500 | Gas stays small |
      | floor   | sum(Generator.p_nom) >= 10              |                 |

  Scenario: A network made without constraints holds none
    Given a project with a PyPSA network over 2 snapshots
    Then the network holds no custom constraints

  Scenario: A network is made holding its constraints
    Given a project
    When the modeller makes a PyPSA network holding the constraints
      | name | expression                | description |
      | cap  | sum(Generator.p_nom) <= 5 | Small       |
    Then the network holds the constraints
      | name | expression                | description |
      | cap  | sum(Generator.p_nom) <= 5 | Small       |

  Scenario: A network is not made holding a constraint Composer cannot read
    Given a project
    When the modeller makes a PyPSA network holding the constraints
      | name | expression               |
      | cap  | sum(Generator.p_nom) > 5 |
    Then constraint "cap" is refused at characters 21 to 22: Use `>=`
    And the network is not made

  Scenario: A network is not made holding constraints that share a name in another case
    Given a project
    When the modeller makes a PyPSA network holding the constraints
      | name | expression                |
      | cap  | sum(Generator.p_nom) <= 5 |
      | CAP  | sum(Load.p_set) >= 1      |
    Then the constraints are refused because two share the name "cap"
    And the network is not made

  Scenario: A Calliope network takes constraints
    Given a project with the Calliope "national scale" network
    When the modeller sets the constraints
      | name | expression                  |
      | cap  | sum(TechNode.flow_cap) <= 5 |
    Then the network has a new version

  Scenario: A change of the constraints is saved under the title the modeller gives
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the constraint "cap" to "sum(Generator.p_nom) <= 5", titled "Add constraint cap"
    Then the network's current version is titled "Add constraint cap"

  Scenario: Setting the constraints the network already holds saves nothing
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the constraint "cap" of "sum(Generator.p_nom) <= 5"
    When the modeller sets the constraints
      | name | expression                |
      | cap  | sum(Generator.p_nom) <= 5 |
    Then the change is not refused
    And the network has no new version

  Scenario: A change of the constraints after another modeller's change is refused
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller sets the constraints
      | name   | expression                |
      | second | sum(Generator.p_nom) <= 6 |
    Then the change is refused because the network changed since it was read
    And the network holds no custom constraints

  Scenario: An earlier version holds the constraints it held then
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the constraint "first" of "sum(Generator.p_nom) <= 5"
    When the modeller sets the constraints
      | name   | expression                |
      | second | sum(Generator.p_nom) <= 6 |
    Then the version before the network's last change holds the constraints
      | name  | expression                |
      | first | sum(Generator.p_nom) <= 5 |
    And the network holds the constraints
      | name   | expression                |
      | second | sum(Generator.p_nom) <= 6 |

  Scenario: Constraints added, removed and changed are compared by name
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the constraints
      | name | expression                | description |
      | gone | sum(Generator.p_nom) <= 5 |             |
      | kept | sum(Generator.p_nom) <= 6 | old         |
      | same | sum(Load.p_set) >= 1      |             |
    When the modeller sets the constraints
      | name  | expression                | description |
      | same  | sum(Load.p_set) >= 1      |             |
      | kept  | sum(Generator.p_nom) <= 7 | new         |
      | fresh | sum(Generator.p_nom) >= 1 |             |
    And the modeller compares the network's last two versions
    Then the comparison shows constraint "fresh" added
    And the comparison shows constraint "gone" removed
    And the comparison shows constraint "kept" changed in description from "old" to "new" and expression from "sum(Generator.p_nom) <= 6" to "sum(Generator.p_nom) <= 7"
    And the comparison shows constraint "same" unchanged
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A restore brings back the constraints of the version it restores
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the constraints
      | name | expression                | description |
      | cap  | sum(Generator.p_nom) <= 5 | kept        |
    When the modeller removes every constraint
    And the modeller restores the version before
    Then the network holds the constraints
      | name | expression                | description |
      | cap  | sum(Generator.p_nom) <= 5 | kept        |

  Scenario Outline: A constraint Composer cannot read is refused, and nothing is saved: <case>
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the constraints
      | name   | expression                |
      | fine   | sum(Generator.p_nom) >= 5 |
      | broken | <expression>              |
    Then constraint "broken" is refused at characters <position> to <end>: <message>
    And the network has no new version

    Examples:
      | case                 | expression                                | position | end | message                                                                           |
      | a strict inequality  | sum(Generator.p_nom) > 5                  | 21       | 22  | Use `>=`. An optimiser can't hold a strict inequality, so the value at the boundary is allowed. |
      | a missing right side | sum(Generator.p_nom) <=                   | 23       | 23  | Expected a number, a reference or a function, but found the end.                  |
      | the old spelling     | sum(Generator.p_nom[carrier="wind"]) >= 5 | 19       | 20  | Expected `,` or `)`, but found `[`.                                               |

  Scenario Outline: Constraints that share a name, in any case, are refused: <case>
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the constraints
      | name   | expression                |
      | cap    | sum(Generator.p_nom) <= 5 |
      | <name> | sum(Load.p_set) >= 1      |
    Then the constraints are refused because two share the name "cap"
    And the network has no new version

    Examples:
      | case          | name |
      | the same case | cap  |
      | another case  | Cap  |

  Scenario: A change of the constraints drops the network's results
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller sets the constraints
      | name | expression                  |
      | cap  | sum(Generator.p_nom) <= 500 |
    Then the network has a new version
    And the network is not run

  Scenario: The version a run saves keeps the network's constraints
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    And the network holds the constraint "cap" of "sum(Generator.p) <= 500"
    When the modeller solves the network
    Then the run succeeds
    And the version the run saved holds the constraints
      | name | expression              |
      | cap  | sum(Generator.p) <= 500 |
