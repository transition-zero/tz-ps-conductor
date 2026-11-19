Feature: Checking derived values before they are saved
  The modeller can check a list of derived values against the network as they type it.
  The check finds what a save would refuse, and warns of what a save would keep but which
  is likely a mistake. Each problem names the characters of the expression it is about.
  A check saves nothing.

  Scenario: A check finds what a save would refuse, and saves nothing
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller checks the derived values
      | name  | expression             |
      | fine  | sum(supply(Generator)) |
      | shape | supply(Generator.p)    |
    Then the check finds nothing wrong with derived value "fine"
    And the check finds derived value "shape" wrong at characters 0 to 19: `supply` takes components, or nothing for all of them.
    And the network has no new version

  Scenario Outline: A check finds what a save refuses: <case>
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller checks the derived values
      | name   | expression   |
      | broken | <expression> |
    Then the check finds derived value "broken" wrong at characters <position> to <end>: <message>

    Examples:
      | case                      | expression             | position | end | message                                                                   |
      | a comparison              | sum(Generator.p) <= 5  | 17       | 19  | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | a condition outside count | sum(Generator.p > 1)   | 4        | 19  | A condition can be used only inside `count`, `mean` or `where`.           |
      | where with no value       | where(Generator.p > 1) | 0        | 22  | `where` takes a condition and one or two values.                          |

  Scenario: A filter that matches no component is a warning
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    When the modeller checks the derived values
      | name  | expression                         |
      | solar | sum(Generator[carrier="solar"].p) |
    Then the check warns of derived value "solar" at characters 4 to 32: No Generator matches all of these filters.

  Scenario: A check accepts an input the network holds only as a series, as a save does
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's generator "gas" holds a p_set series
    When the modeller checks the derived values
      | name | expression           |
      | set  | sum(Generator.p_set) |
    Then the check finds nothing wrong with derived value "set"
    When the modeller sets the derived value "set" to "sum(Generator.p_set)"
    Then the network has a new version
