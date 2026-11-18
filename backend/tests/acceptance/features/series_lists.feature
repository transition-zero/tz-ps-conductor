Feature: Listing which series a network holds
  The modeller lists the series a network holds and how many values each holds, without
  reading the values. A long series is stored apart from the network, so the list is
  checked on a network of 600 snapshots as well as a short one.

  Scenario Outline: The list gives every series its length, over <count> snapshots
    Given a project with a PyPSA network over <count> snapshots
    And the network holds load "spare" on bus "electricity"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's load "spare" holds a p_set series
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller lists the network's series
    Then the list gives every series set its length
    And the list is of the network's current version

    Examples:
      | count |
      | 3     |
      | 600   |

  Scenario: A network that holds no series lists none
    Given a project with a PyPSA network over 3 snapshots
    When the modeller lists the network's series
    Then the list names no series

  Scenario Outline: A list of <narrowing> names only <held>
    Given a project with a PyPSA network over 3 snapshots
    And the network holds load "spare" on bus "electricity"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's load "spare" holds a p_set series
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller lists the network's series of <narrowing>
    Then the list names only <held>

    Examples:
      | narrowing                              | held                                                                                  |
      | the loads                              | the p_set of load "demand", the p_set of load "spare"                                 |
      | the p_set and p_min_pu series          | the p_set of load "demand", the p_set of load "spare", the p_min_pu of generator "gas" |
      | the p_max_pu series of generator "gas" | the p_max_pu of generator "gas"                                                       |
      | a component the network does not hold  | no series                                                                             |

  Scenario: A list of an earlier version names that version's series
    Given a project with a PyPSA network over 3 snapshots
    And the network holds load "spare" on bus "electricity"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's load "spare" holds a p_set series
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller removes the p_set series of load "spare"
    And the modeller lists the network's series
    Then the list names only the p_set of load "demand", the p_max_pu of generator "gas", the p_min_pu of generator "gas"
    When the modeller lists the network's series at the version before its last change
    Then the list gives every series set its length
    And the list is of the version before its last change

  Scenario: A list of a version the network does not hold is refused
    Given a project with a PyPSA network over 3 snapshots
    And the network's load "demand" holds a p_set series with an infinity and a gap
    When the modeller lists the network's series at a version the network does not hold
    Then the series list is refused because the network holds no such version

  Scenario: A solved network's list names its inputs, not its results
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller lists the network's series
    Then the list names only the p_set of load "demand"

  Scenario: A list of a network the project does not hold is refused
    Given a project with a PyPSA network over 3 snapshots
    When the modeller lists the series of network "ghost"
    Then the series list is refused because the project holds no such network
