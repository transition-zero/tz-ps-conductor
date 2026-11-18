Feature: Reading a network's series
  The modeller reads the values of the series a network holds: every series or some of them,
  over every snapshot or a window of them, at the current version or an earlier one. A long
  series is stored apart from the network, so a read is checked on a network of 600
  snapshots as well as a short one. A series "with an infinity and a gap" holds an infinity
  at its 2nd snapshot and no number at its 3rd.

  Scenario Outline: Every series reads back as set, infinities and gaps included, over <count> snapshots
    Given a project with a PyPSA network over <count> snapshots
    And the network holds load "spare" on bus "electricity"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's load "spare" holds a p_set series
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller reads the network's series
    Then the read holds every series as set, over every snapshot
    And the read is of the network's current version

    Examples:
      | count |
      | 3     |
      | 600   |

  Scenario Outline: A read of <narrowing> over <count> snapshots holds only <held>
    Given a project with a PyPSA network over <count> snapshots
    And the network holds load "spare" on bus "electricity"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's load "spare" holds a p_set series
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller reads the network's series of <narrowing>
    Then the read holds only <held>, as set

    Examples:
      | count | narrowing                                | held                                                                     |
      | 3     | the loads                                | the p_set of load "demand", the p_set of load "spare"                    |
      | 3     | the p_max_pu series                      | the p_max_pu of generator "gas"                                          |
      | 3     | the p_set and p_min_pu series            | the p_set of load "demand", the p_set of load "spare", the p_min_pu of generator "gas" |
      | 3     | load "spare" and generator "gas"         | the p_set of load "spare", the p_max_pu of generator "gas", the p_min_pu of generator "gas" |
      | 3     | the p_max_pu series of generator "gas"   | the p_max_pu of generator "gas"                                          |
      | 3     | a component the network does not hold    | no series                                                                |
      | 600   | the p_set and p_min_pu series            | the p_set of load "demand", the p_set of load "spare", the p_min_pu of generator "gas" |
      | 600   | the p_max_pu series of generator "gas"   | the p_max_pu of generator "gas"                                          |

  Scenario: A read of the current version, named, holds every series
    Given a project with a PyPSA network over 3 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller reads the network's series at the network's current version
    Then the read holds every series as set, over every snapshot
    And the read is of the network's current version

  Scenario: A read of an earlier version holds that version's series
    Given a project with a PyPSA network over 3 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller sets the p_set series of load "demand" to 7, 8, 9
    And the modeller reads the network's series at the version before its last change
    Then the read holds every series as set, over every snapshot
    And the read is of the version before its last change

  Scenario: A read of a version the network does not hold is refused
    Given a project with a PyPSA network over 3 snapshots
    And the network's load "demand" holds a p_set series with an infinity and a gap
    When the modeller reads the network's series at a version the network does not hold
    Then the series read is refused because the network holds no such version

  Scenario Outline: A read of the <window> over <count> snapshots holds each series there
    Given a project with a PyPSA network over <count> snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a p_set series with an infinity and a gap
    And the network's generator "gas" holds a p_max_pu series and a p_min_pu series
    When the modeller reads the network's series over the <window>
    Then the read holds every series as set, over the <window>

    Examples:
      | count | window                   |
      | 3     | 2nd snapshot only        |
      | 600   | 2nd snapshot only        |
      | 600   | 600th snapshot only      |
      | 3     | snapshots from the 6th   |

  Scenario: A solved network's series are its inputs, not its results
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller reads the network's series
    Then the read holds only the p_set of load "demand"

  Scenario: A read of a network the project does not hold is refused
    Given a project with a PyPSA network over 3 snapshots
    When the modeller reads the series of network "ghost"
    Then the series read is refused because the project holds no such network
