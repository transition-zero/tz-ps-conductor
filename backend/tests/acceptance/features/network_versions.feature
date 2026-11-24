Feature: Reading a network's versions
  Each change the modeller saves is a new version of the network. The modeller reads any
  version by its id, and finds the version a run saved apart from those a modeller saved.

  Scenario: The current version is read by its id
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller reads the network's current version
    Then the version read holds bus "zone_1"

  Scenario: An earlier version is read as it was saved
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller reads the network's first version
    Then the version read holds no bus "zone_1"

  Scenario: A version the network does not hold is refused
    Given a project with an empty network
    When the modeller reads a version the network does not hold
    Then the read is refused because the network holds no such version

  Scenario: The version a run saved is found by being solved, by its status, by the run and by the version solved
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    And the network's solved versions are only the one the run saved
    And the network's succeeded versions are only the one the run saved
    And the network's versions by the run are only the one the run saved
    And the network's versions saved from the version solved are only the one the run saved

  Scenario: The versions a modeller saved are found apart from the run's
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    And the network's unsolved versions are every version but the run's, and none names a run
    And the network has no solved version that failed
