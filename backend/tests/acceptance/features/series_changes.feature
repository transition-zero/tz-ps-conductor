Feature: Changing a network's series
  The modeller changes the series of a network in one change, setting some and clearing
  others. A series the change does not name is kept. Each series the change names is
  reported as changed or unchanged against the values held, and a change where nothing
  changed makes no new version.

  The "two-snapshot dispatch" network is one bus, a load "demand" of 30 at each snapshot,
  and a generator "gas" of 100 priced at 50, over two snapshots.

  Scenario: A series change makes a new version of the network
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    Then the change makes a new version of the network
    And the change names as changed the p_set of load "demand", and as unchanged nothing
    And the p_set series of load "demand" is 30, 20

  Scenario: A solve follows a changed series
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    And the modeller solves the network
    Then the run succeeds
    And generator "gas" produces 30, 20

  Scenario: A series change drops the results of the solve before it
    Given a project with the "two-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    Then the network is not run
    And the network names no run as the source of its results

  Scenario: A series change that changes nothing keeps the results of the solve before it
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    And the modeller solves the network
    Then the run succeeds
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    Then the change makes no new version of the network
    And the results of the network's current version can be read

  Scenario Outline: A series change is refused, and the network keeps its version, when <why>
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting <series>
    Then the change is refused for <refused>, because <reason>

    Examples:
      | why                               | series                                 | refused                      | reason                              |
      | it names a component not held     | the p_set of load "ghost" to 30, 20    | the p_set of load "ghost"    | the network holds no such component |
      | it names a value that cannot vary | the p_nom of generator "gas" to 30, 20 | the p_nom of generator "gas" | it cannot vary over time            |
      | a series is too short             | the p_set of load "demand" to 30       | the p_set of load "demand"   | it holds 1 value for 2 snapshots    |

  Scenario: Clearing a series of a component the network does not hold is refused
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, clearing the p_set of load "ghost"
    Then the change is refused for the p_set of load "ghost", because the network holds no such component

  Scenario Outline: Clearing a series <how> removes it, and the solve stops following it
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to 30, 20
    When the modeller changes the series, clearing the p_set of load "demand" <how>
    Then the change makes a new version of the network
    And the change names as changed the p_set of load "demand", and as unchanged nothing
    And load "demand" holds no p_set series
    And load "demand" holds no p_set of its own
    When the modeller solves the network
    Then the run succeeds
    And generator "gas" produces 0, 0

    Examples:
      | how                 |
      | with no values      |
      | with an empty list  |

  Scenario: A series the change does not name is kept
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to 30, 20
    When the modeller changes the series, setting the p_max_pu of generator "gas" to 1, 1
    Then the p_set series of load "demand" is 30, 20
    And the p_max_pu series of generator "gas" is 1, 1

  Scenario: A series replaces the single value it is set over
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20
    Then load "demand" holds no p_set of its own
    And the p_set series of load "demand" is 30, 20

  Scenario: Setting every series to the values held makes no new version, and names each unchanged
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to 30, 20 and the p_max_pu of generator "gas" to 1, 0.5
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20 and the p_max_pu of generator "gas" to 1, 0.5
    Then the change makes no new version of the network
    And the change names as changed nothing, and as unchanged the p_max_pu of generator "gas" and the p_set of load "demand"

  Scenario: A change where one of several series differs makes one version holding that series
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to 30, 20 and the p_max_pu of generator "gas" to 1, 0.5
    When the modeller changes the series, setting the p_set of load "demand" to 30, 20 and the p_max_pu of generator "gas" to 1, 0.25
    Then the change makes a new version of the network
    And the change names as changed the p_max_pu of generator "gas", and as unchanged the p_set of load "demand"
    And the p_max_pu series of generator "gas" is 1, 0.25
    And the p_set series of load "demand" is 30, 20

  Scenario: Clearing a series the component does not hold changes nothing
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, clearing the p_max_pu of generator "gas"
    Then the change makes no new version of the network
    And the change names as changed nothing, and as unchanged the p_max_pu of generator "gas"

  Scenario: Clearing a single value changes the network, though no series was held
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, clearing the p_set of load "demand"
    Then the change makes a new version of the network
    And the change names as changed the p_set of load "demand", and as unchanged nothing

  Scenario: A series equal to the single value it replaces is a change
    Given a project with the "two-snapshot dispatch" network
    When the modeller changes the series, setting the p_set of load "demand" to 30, 30
    Then the change makes a new version of the network
    And the change names as changed the p_set of load "demand", and as unchanged nothing

  Scenario Outline: A series set again to the same values is unchanged: <values>
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to <values>
    When the modeller changes the series, setting the p_set of load "demand" to <values>
    Then the change makes no new version of the network
    And the change names as changed nothing, and as unchanged the p_set of load "demand"

    Examples:
      | values                   |
      | NaN, 1                   |
      | Infinity, -Infinity      |
      | 0.1, 0.30000000000000004 |

  Scenario Outline: A series that differs in any value is changed: <first> then <second>
    Given a project with the "two-snapshot dispatch" network
    And the modeller has changed the series, setting the p_set of load "demand" to <first>
    When the modeller changes the series, setting the p_set of load "demand" to <second>
    Then the change makes a new version of the network
    And the change names as changed the p_set of load "demand", and as unchanged nothing

    Examples:
      | first        | second                   |
      | 0.1, 0.3     | 0.1, 0.30000000000000004 |
      | NaN, 1       | 0, 1                     |
      | Infinity, 1  | -Infinity, 1             |
