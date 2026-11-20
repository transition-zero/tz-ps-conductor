Feature: Reading the output series a solve wrote
  The modeller reads the series a solve wrote as they read the network's own series: some
  of them or one of them, at the current version or an earlier one. An edit after the solve
  makes a version that holds no results, so the outputs are then read at the version the
  solve wrote.

  Scenario: An output series reads back as the solve wrote it
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller reads the output p series of generator "gas"
    Then the series read holds 30, 20 over the snapshots "t0", "t1"

  Scenario: A read of one output narrows the outputs to that series
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller reads the network's output series of the p series of generator "gas"
    Then the read holds only the p of generator "gas"
    And the read is of the network's current version

  Scenario: With no version, an output read answers the current version, which an edit leaves with no results
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller solves the network
    Then the run succeeds
    When the modeller notes the network's current version
    And the modeller sets the p_set series of load "demand" to 35, 25
    And the modeller reads the output p series of generator "gas"
    Then the series read is refused because the version holds no results
    When the modeller reads the output p series of generator "gas" at the version noted
    Then the series read holds 30, 20 over the snapshots "t0", "t1"

  Scenario: The outputs of a network no solve wrote cannot be read
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    When the modeller reads the output p series of generator "gas"
    Then the series read is refused because the version holds no results
