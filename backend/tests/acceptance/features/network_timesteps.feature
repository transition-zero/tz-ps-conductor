Feature: Replacing a network's time axis
  The modeller replaces the snapshots of a network. An input series holds one value for
  each snapshot, so while the network holds one the snapshots can only be sliced. New
  snapshots drop the network's results.

  Scenario Outline: A network holding no series takes the snapshots <axis>
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller replaces the snapshots with <axis>
    Then the network has a new version
    And the network's snapshots are <axis>

    Examples:
      | axis             |
      | "t0", "t1", "t2" |
      | "t1", "t0"       |
      | "a", "b"         |
      | "t0"             |
      | no snapshots     |

  Scenario: A series written after a replace is held to the new snapshots
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds load "city" on bus "electricity"
    When the modeller replaces the snapshots with "a", "b", "c"
    And the modeller sets the p_set series of load "city" to 1, 2
    Then the change is refused because the series does not fit the snapshots
    When the modeller sets the p_set series of load "city" to 1, 2, 3
    Then load "city" of network "baseline" demands 1, 2, 3
    And the network's snapshots are "a", "b", "c"

  Scenario: The snapshots a network already holds write nothing
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller replaces the snapshots with "t0", "t1"
    Then the network has no new version

  Scenario: The snapshots a network already holds write nothing while it holds a series
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller replaces the snapshots with "t0", "t1"
    Then the network has no new version

  Scenario: Labels that name the snapshots held in another form write nothing while a series is held
    Given a project with a PyPSA network over the snapshots "2013-01-01T00:00:00", "2013-01-01T01:00:00"
    And the network's load "demand" demands 30, 20
    When the modeller replaces the snapshots with "2013-01-01 00:00", "2013-01-01 01:00"
    Then the network has no new version

  Scenario Outline: Any change to the snapshots while a series is held is refused, <change>
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller replaces the snapshots with <axis>
    Then the change is refused because load "demand" holds a series
    And the network has no new version
    And the network's snapshots are "t0", "t1"

    Examples:
      | change      | axis             |
      | extending   | "t0", "t1", "t2" |
      | reordering  | "t1", "t0"       |
      | relabelling | "a", "b"         |
      | cutting     | "t0"             |
      | emptying    | no snapshots     |

  Scenario: Removing the series lets the snapshots change
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller removes the p_set series of load "demand"
    And the modeller replaces the snapshots with "a", "b", "c"
    Then the network's snapshots are "a", "b", "c"

  Scenario: New snapshots drop the network's results
    Given a project with a PyPSA network over the snapshots "t0"
    And the network holds generator "gas" on bus "electricity"
    When the modeller solves the network
    Then the run succeeds
    When the modeller replaces the snapshots with "t0", "t1"
    Then the network is not run
    And the network's results cannot be read
    And the network's snapshots are "t0", "t1"

  Scenario: A replace from the version read is saved
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the modeller has read the network
    When the modeller replaces the snapshots with "a", "b"
    Then the network's snapshots are "a", "b"

  Scenario: A replace from an old version is refused
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller replaces the snapshots with "a", "b"
    Then the change is refused because the network changed since it was read
    And the network's snapshots are "t0", "t1"

  Scenario: A replace from an old version is refused as stale before the series are checked
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the modeller has read the network
    And the network's load "demand" demands 30, 20
    When the modeller replaces the snapshots with "a", "b"
    Then the change is refused because the network changed since it was read

  Scenario Outline: Snapshot weightings a solve cannot use refuse the snapshots, <case>
    Given a project with a PyPSA network over 4 hourly snapshots
    When the modeller replaces the time axis with <count> hourly snapshots, each weighted -1
    Then the change is refused because each weighting must be 0 or more
    And the network has no new version

    Examples:
      | case                         | count |
      | with the snapshots held      | 4     |
      | with new snapshots           | 8     |
