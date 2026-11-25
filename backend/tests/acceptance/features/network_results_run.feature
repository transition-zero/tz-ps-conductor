Feature: The run a network's results came from
  A solve writes its results into a new version of the network, and the network names the
  run that wrote them. A change that leaves the results true of the network keeps that run.
  An edit of an input, a change of the time axis or a restore makes results that no run
  wrote for the network as it now stands, so the network then names no run.

  Scenario: A solved network names the run that solved it
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    And the network names the run as the source of its results

  Scenario: A network that was never solved names no run
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    Then the network names no run as the source of its results

  Scenario: A change of the derived values keeps the run the results came from
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller sets the derived value "total" to "sum(Generator.p)"
    Then the network names the run as the source of its results

  Scenario: An edit of an input leaves the results with no run
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 150
    Then the network names no run as the source of its results

  Scenario: A change of the time axis leaves the results with no run
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller slices the time axis to keep the snapshots "t1"
    Then the network names no run as the source of its results

  Scenario: A restore of a version that was never solved leaves the results with no run
    Given a project with a PyPSA network over 2 snapshots
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller notes the network's current version
    And the modeller solves the network
    Then the run succeeds
    When the modeller restores the version noted
    Then the network names no run as the source of its results
