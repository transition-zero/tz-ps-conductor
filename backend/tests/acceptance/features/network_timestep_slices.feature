Feature: Slicing a network's time axis
  The modeller keeps some of a network's snapshots. Every series is cut to the snapshots
  kept, in one new version that holds no results. A long series is stored apart from the
  network, so the slice is checked on a network of 600 snapshots as well as a short one.

  Scenario Outline: A slice cuts every series to the snapshots kept, over <count> snapshots
    Given a project with a PyPSA network over <count> snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" holds a series
    And the network's generator "gas" holds a series
    When the modeller slices the time axis to keep <keep>
    Then the slice is saved
    And the network holds every series as before, cut to the snapshots kept
    And the network's snapshots are the ones kept

    Examples:
      | count | keep                                 |
      | 3     | the 1st and 3rd snapshots            |
      | 3     | the 2nd snapshot                     |
      | 600   | every snapshot but the 1st and 301st |
      | 600   | every third snapshot                 |

  Scenario: A slice keeps a series' infinities and gaps
    Given a project with a PyPSA network over 3 snapshots
    And the network's load "demand" demands 30, Infinity, NaN
    When the modeller slices the time axis to keep the 2nd and 3rd snapshots
    Then load "demand" of network "baseline" demands Infinity, NaN

  Scenario: A network holding no series is sliced the same way
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller slices the time axis to keep the 2nd snapshot
    Then the network's snapshots are "t1"

  Scenario: A second slice keeps snapshots of the time axis the first slice left
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller slices the time axis to keep the 2nd and 3rd snapshots
    And the modeller slices the time axis to keep the 1st snapshot
    Then the network's snapshots are "t1"

  Scenario: A slice by label after a slice by position keeps the labels named
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller slices the time axis to keep the 1st and 2nd snapshots
    And the modeller slices the time axis to keep the snapshots "t1"
    Then the network's snapshots are the ones kept

  Scenario: A slice after a refused change to the snapshots keeps the snapshots held
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network's load "demand" demands 30, 20
    When the modeller replaces the snapshots with "a", "b"
    And the modeller slices the time axis to keep the 2nd snapshot
    Then the network's snapshots are "t1"

  Scenario: Once sliced, the network has no results until it is solved again
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller slices the time axis to keep the 2nd snapshot
    Then the network is not run
    And the network's results cannot be read
    When the modeller solves the network
    Then the run succeeds
    And the network's results cover the snapshots "t1"

  Scenario: A change after a slice does not bring back the results from before it
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    And the network's results cover the snapshots "t0", "t1"
    When the modeller slices the time axis to keep the 2nd snapshot
    And the modeller sets the p_set series of load "demand" to 25
    Then the change is not refused
    And the network's results cannot be read

  Scenario: The results from before a slice can still be read by their version
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller slices the time axis to keep the 2nd snapshot
    Then the results of the version the run saved cover the snapshots "t0", "t1"

  Scenario: Keeping every snapshot writes nothing
    Given a project with a PyPSA network over 3 snapshots
    And the network's load "demand" holds a series
    When the modeller slices the time axis to keep the 1st, 2nd and 3rd snapshots
    Then the network has no new version

  Scenario Outline: A slice the time axis cannot take is refused, <case>
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network's load "demand" holds a series
    When the modeller slices the time axis to keep <keep>
    Then the slice is refused because <reason>
    And the network has no new version

    Examples:
      | case                | keep                                 | reason                                        |
      | a label not on it   | the snapshots "t0", "t9"             | "t9" is not one of the network's snapshots    |
      | labels out of order | the snapshots "t2", "t0"             | "t0" comes before a snapshot kept ahead of it |
      | a repeated label    | the snapshots "t0", "t0"             | "t0" is kept twice                            |
      | two repeated labels | the snapshots "t0", "t0", "t1", "t1" | "t1" is kept twice                            |
      | nothing kept        | no snapshots                         | it keeps no snapshot                          |

  Scenario: A slice from the version read is saved
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network's load "demand" holds a series
    And the modeller has read the network
    When the modeller slices the time axis to keep the 1st snapshot
    Then the slice is saved

  Scenario: A slice from an old version is refused
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the modeller has read the network
    And the network's load "demand" holds a series
    When the modeller slices the time axis to keep the 1st snapshot
    Then the change is refused because the network changed since it was read
    And the network's snapshots are "t0", "t1", "t2"

  Scenario: A slice from an old version is refused as stale before its snapshots are checked
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the modeller has read the network
    And the network's load "demand" holds a series
    When the modeller slices the time axis to keep the snapshots "t9"
    Then the change is refused because the network changed since it was read
