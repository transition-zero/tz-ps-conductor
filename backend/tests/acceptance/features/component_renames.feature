Feature: Renaming a component
  A renamed component keeps its series, and every component that names it is changed to
  name it by its new name in the same version.

  Scenario: A generator and a load stay connected to a bus the modeller renames
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller renames bus "zone_1" to "north"
    Then generator "gas" is connected to bus "north"
    And load "demand" is connected to bus "north"
    And bus "zone_1" is no longer in the network

  Scenario: A link's added port and a shape that name the renamed bus follow it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds bus "h2"
    And the network holds bus "heat"
    And the network holds link "electrolyser" from bus "zone_1" to bus "h2" and bus "heat"
    And the network holds shape "heat area" drawn for bus "heat"
    When the modeller renames bus "heat" to "district heat"
    Then link "electrolyser" is connected to bus "district heat" through bus2
    And link "electrolyser" is connected to bus "zone_1" through bus0
    And shape "heat area" is drawn for bus "district heat"

  Scenario: A renamed carrier is still the carrier of the generator that uses it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds carrier "fossil"
    And the network holds generator "peaker" on bus "zone_1" with carrier "fossil"
    When the modeller renames carrier "fossil" to "natural gas"
    Then generator "peaker" has carrier "natural gas"

  Scenario: The series of a renamed component and of what names it survive a solve
    Given a project with an empty network over 2 hourly snapshots
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30, 20
    When the modeller renames load "demand" to "city"
    And the modeller renames bus "zone_1" to "north"
    And the modeller solves the network
    Then the run succeeds
    And the supply of generator "gas" in each snapshot is 30, 20

  Scenario: A rename onto a name the type already holds is refused, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds bus "zone_2"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller renames bus "zone_1" to "zone_2"
    Then the rename is refused because the name is taken
    And the rename makes no new version of the network
    And generator "gas" is connected to bus "zone_1"

  Scenario: A name another component type holds is free
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller renames generator "gas" to "demand"
    Then the network holds generator "demand"
    And the network holds load "demand"

  Scenario: A component renamed to a name holding a slash is found by that name
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller renames bus "zone_1" to a name holding a slash
    Then the network holds the bus under the name holding a slash

  @http_only
  Scenario Outline: A rename to a name the app cannot address is refused
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller renames bus "zone_1" to "<name>"
    Then the rename is refused because the name is reserved

    Examples:
      | name |
      | .    |
      | ..   |
