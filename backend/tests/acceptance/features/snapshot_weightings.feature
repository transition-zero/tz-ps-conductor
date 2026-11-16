Feature: Snapshot weightings
  A snapshot weighting is the number of hours one snapshot stands for in a solve.
  A PyPSA network holds three: objective, generators and stores.

  Scenario: A new time axis weighs each snapshot 1
    Given a project with a PyPSA network over 4 hourly snapshots
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: The modeller sets the snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3 at each snapshot
    Then the objective weighting of the network is 3 at each snapshot
    And the generators weighting of the network is 1 at each snapshot
    And the stores weighting of the network is 1 at each snapshot

  Scenario: Setting the snapshot weightings leaves out a weighting as 1
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller sets the objective weighting to 2 at each snapshot
    Then the objective weighting of the network is 2 at each snapshot
    And the generators weighting of the network is 1 at each snapshot

  Scenario: A snapshot weighting of 0 is kept
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3, 0, 3, 3
    Then the objective weighting of the network is 3, 0, 3, 3

  Scenario: The modeller sets the snapshot weightings of a network that holds series
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the network's load "demand" holds a series
    When the modeller sets every snapshot weighting to 3
    Then every snapshot weighting of the network is 3 at each snapshot
    And the load "demand" holds the same series

  Scenario: Setting the snapshot weightings makes a new version
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets every snapshot weighting to 3
    Then the network has a new version
    And the version before weighs each snapshot 1

  Scenario: Setting the same snapshot weightings makes no new version
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller sets every snapshot weighting to 3
    Then the network has no new version

  Scenario: Comparing versions shows a changed snapshot weighting
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set the objective weighting to 3 at each snapshot
    When the modeller compares the network's last two versions
    Then the comparison shows the objective weighting changed from 1 on 4 snapshots to 3 on 4 snapshots
    And the comparison shows no change to the generators or stores weighting

  Scenario: Restoring a version brings back its snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller restores the version before
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: A copy of a network keeps its snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller copies the network
    Then every snapshot weighting of the copy is 3 at each snapshot

  Scenario Outline: A snapshot weighting a solve cannot use is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to <values>
    Then the change is refused because <reason>
    And the objective weighting of the network is 1 at each snapshot

    Examples:
      | values            | reason                                       |
      | 3, 3, 3           | the weighting has 3 values for 4 snapshots   |
      | 3, -1, 3, 3       | each weighting must be 0 or more             |
      | 3, NaN, 3, 3      | each weighting must be a finite number       |
      | 3, Infinity, 3, 3 | each weighting must be a finite number       |

  Scenario: A change from an old version is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller sets the objective weighting to 2 at each snapshot
    Then the change is refused because the network changed since it was read
    And every snapshot weighting of the network is 3 at each snapshot

  Scenario: A refused weighting from an old version is refused as stale
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller sets the objective weighting to 3, -1, 3, 3
    Then the change is refused because the network changed since it was read

  Scenario: The weightings already held, from an old version, change nothing
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller sets every snapshot weighting to 3
    Then the network has no new version
    And the change is not refused

  Scenario: A snapshot weighting the framework does not use is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the "hours" weighting to 3 at each snapshot
    Then the change is refused because a PyPSA network's weightings are objective, generators and stores

  @calliope
  Scenario: A Calliope network takes no snapshot weightings
    Given a project with the Calliope "national scale" network
    When the modeller sets the "objective" weighting to 3 at each snapshot
    Then the change is refused because a Calliope network has no snapshot weightings

  Scenario: A slice keeps the weighting of each kept snapshot
    Given a project with a PyPSA network over 4 snapshots
    And the modeller has set the objective weighting to 1, 2, 3, 4
    When the modeller slices the time axis to keep the 2nd and 4th snapshots
    Then the objective weighting of the network is 2, 4

  Scenario: A slice shorter than a year warns that investment is charged for its hours only
    Given a project with the "three-hourly expansion" network
    When the modeller slices the time axis to keep the 1st snapshot
    Then the slice is saved
    And the slice warns that investment costs are charged for 3 of the year's 8760 hours

  Scenario: A new time axis without weightings weighs each snapshot 1
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller replaces the time axis with 8 hourly snapshots
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: A new time axis can bring its own snapshot weightings
    Given a project with a PyPSA network over 4 hourly snapshots
    When the modeller replaces the time axis with 4 six-hourly snapshots, each weighted 6
    Then every snapshot weighting of the network is 6 at each snapshot

  @python_only
  Scenario: The modeller reads and sets snapshot weightings in Python
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets every snapshot weighting to 3 on the network object
    And the modeller saves the network
    Then every snapshot weighting of the network is 3 at each snapshot
