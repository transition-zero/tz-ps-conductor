@own_server
Feature: Versions on a JSON warehouse
  A JSON warehouse holds one version of each network. A change replaces that version with
  a new one, so the warehouse holds no earlier version, and no version names its source or
  the run that saved it.

  Scenario: A change replaces the network's only version
    Given an empty JSON warehouse
    And a project with an empty network
    When the modeller describes the network as "2030 pathways"
    Then network "baseline" is described as "2030 pathways"
    And network "baseline" holds one version

  Scenario: A copy holds what the source holds now and names no source
    Given an empty JSON warehouse
    And a project with an empty network
    And the network holds bus "zone_1"
    When the modeller copies the network as "scenario-a"
    Then network "scenario-a" holds bus "zone_1"
    And no version of network "scenario-a" was copied from anything

  Scenario: A copy of a version the warehouse no longer holds is refused
    Given an empty JSON warehouse
    And a project with an empty network
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller copies the version the modeller read as "scenario-a"
    Then the copy is refused because the warehouse no longer holds that version

  Scenario: The version a run saved is found by its status, but not as solved
    Given an empty JSON warehouse
    And a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    And the network's succeeded versions are only the one the run saved
    And the network has no solved version

  Scenario: A comparison with a version the warehouse no longer holds is refused
    Given an empty JSON warehouse
    And a project with an empty network
    When the modeller notes the network's current version
    And a second later the modeller describes the network as "For the 2030 run"
    And the modeller compares the version noted with the current version
    Then the comparison is refused because the network holds no such version

  Scenario: A restore of a version the warehouse no longer holds is refused
    Given an empty JSON warehouse
    And a project with an empty network
    When the modeller notes the network's current version
    And a second later the modeller describes the network as "For the 2030 run"
    And the modeller restores the version noted
    Then the restore is refused because the network holds no such version
    And network "baseline" is described as "For the 2030 run"

  Scenario: A sheet of a version the warehouse no longer holds is refused
    Given an empty JSON warehouse
    And a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "plain" on bus "electricity"
    And the network's generator "plain" holds a p_max_pu series
    When the modeller notes the network's current version
    And the modeller sets the p_max_pu series of generator "plain" to 9, 9
    And the modeller downloads the p_max_pu series of generators "plain" as a sheet at the version noted
    Then the sheet is refused because the network holds no such version
