Feature: A network's derived values
  A derived value is an expression the modeller names, such as a capacity factor, which
  Composer works out from a solve's results. The network holds its derived values beside
  its inputs. A change of them saves a new version that keeps the network's results, as
  the results do not depend on them. Composer checks each expression before it saves it.

  Scenario: Derived values are saved in one new version, each with its unit and description
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the derived values
      | name    | expression                    | unit | description          |
      | gas_out | sum(supply(Generator["gas"])) | MWh  | Gas over the horizon |
      | price   | Bus.marginal_price            |      |                      |
    Then the network has a new version
    And the network holds the derived values
      | name    | expression                    | unit | description          |
      | gas_out | sum(supply(Generator["gas"])) | MWh  | Gas over the horizon |
      | price   | Bus.marginal_price            |      |                      |

  Scenario: A network made without derived values holds none
    Given a project with a PyPSA network over 2 snapshots
    Then the network holds no derived values

  Scenario: A change of the derived values is saved under the title the modeller gives
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the derived value "out" to "sum(Generator.p)", titled "Add custom statistic out"
    Then the network's current version is titled "Add custom statistic out"

  Scenario: Setting the derived values the network already holds saves nothing
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the derived value "out" of "sum(Generator.p)"
    When the modeller sets the derived value "out" to "sum(Generator.p)"
    Then the change is not refused
    And the network has no new version

  Scenario: A change of the derived values after another modeller's change is refused
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller sets the derived value "out" to "sum(Generator.p)"
    Then the change is refused because the network changed since it was read
    And the network holds no derived values

  Scenario: A change of the derived values keeps the network's results
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller sets the derived value "out" to "sum(Generator.p)"
    Then the network has a new version
    And the network's results are those of its current version

  Scenario: Derived values added, removed and changed are compared by name
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the derived values
      | name | expression       | unit |
      | gone | sum(Generator.p) |      |
      | kept | sum(Generator.p) | MWh  |
      | same | capex()          |      |
    When the modeller sets the derived values
      | name  | expression       | unit |
      | same  | capex()          |      |
      | kept  | max(Generator.p) | MW   |
      | fresh | opex()           |      |
    And the modeller compares the network's last two versions
    Then the comparison shows derived value "fresh" added
    And the comparison shows derived value "gone" removed
    And the comparison shows derived value "kept" changed in expression from "sum(Generator.p)" to "max(Generator.p)" and unit from "MWh" to "MW"
    And the comparison shows derived value "same" unchanged
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A restore brings back the derived values of the version it restores
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network holds the derived values
      | name | expression       | unit | description |
      | out  | sum(Generator.p) | MWh  | kept        |
    When the modeller removes every derived value
    And the modeller restores the version before
    Then the network holds the derived values
      | name | expression       | unit | description |
      | out  | sum(Generator.p) | MWh  | kept        |

  Scenario Outline: A derived value Composer cannot work out is refused, and nothing is saved: <case>
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the derived values
      | name   | expression       |
      | fine   | sum(Generator.p) |
      | broken | <expression>     |
    Then derived value "broken" is refused at characters <position> to <end>: <message>
    And the network has no new version

    Examples:
      | case                      | expression             | position | end | message                                                                   |
      | a comparison              | sum(Generator.p) <= 5  | 17       | 19  | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | an unknown attribute      | Generator.p_nim        | 10       | 15  | `Generator.p_nim` is not a quantity a constraint can use.                 |
      | a measure of an attribute | supply(Generator.p)    | 0        | 19  | `supply` takes components, or nothing for all of them.                    |
      | a condition outside count | sum(Generator.p > 1)   | 4        | 19  | A condition can be used only inside `count`, `mean` or `where`.           |
      | where with no value       | where(Generator.p > 1) | 0        | 22  | `where` takes a condition and one or two values.                          |

  Scenario Outline: Derived values that share a name, in any case, are refused: <case>
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller sets the derived values
      | name   | expression       |
      | out    | sum(Generator.p) |
      | <name> | capex()          |
    Then the derived values are refused because two share the name "out"
    And the network has no new version

    Examples:
      | case                 | name |
      | the same case        | out  |
      | another case         | OUT  |
