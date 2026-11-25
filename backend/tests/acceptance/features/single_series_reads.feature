Feature: Reading one series
  The modeller reads one series of one component: its values beside the snapshots they
  belong to, over every snapshot or a window of them, at the current version or an earlier
  one.

  Scenario: A series reads back on its own, infinities included
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, Infinity
    When the modeller reads the p_set series of load "demand"
    Then the series read holds 30, Infinity over the snapshots "t0", "t1"
    And the read is of the network's current version

  Scenario: A series set again reads back as last set
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller sets the p_set series of load "demand" to NaN, 0.5
    And the modeller reads the p_set series of load "demand"
    Then the series read holds NaN, 0.5 over the snapshots "t0", "t1"

  Scenario: A removed series leaves its value unset, and can no longer be read
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller removes the p_set series of load "demand"
    Then load "demand" holds no p_set of its own
    When the modeller lists the network's series
    Then the list names no series
    When the modeller reads the p_set series of load "demand"
    Then the series read is refused because the network holds no such series

  Scenario: A series the network does not hold cannot be read
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" holds a p_set of 10
    When the modeller reads the p_set series of load "demand"
    Then the series read is refused because the network holds no such series

  Scenario: A series of a component the network does not hold cannot be read
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller reads the p_set series of load "ghost"
    Then the series read is refused because the network holds no such component

  Scenario: A read of one series at an earlier version holds that version's values
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller sets the p_set series of load "demand" to 1, 2
    And the modeller reads the p_set series of load "demand" at the version before its last change
    Then the series read holds 30, 20 over the snapshots "t0", "t1"
    And the read is of the version before its last change

  Scenario: A read of one snapshot holds the series' value there
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller reads the p_set series of load "demand" over the 2nd snapshot only
    Then the series read holds 20 over the snapshots "t1"
