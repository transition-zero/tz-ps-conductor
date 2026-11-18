Feature: Restoring an earlier version of a network
  The modeller restores an earlier version of a network. The restore is a new version on
  top of the current one, holding what the earlier version held but none of its results,
  so the network is not run until it is solved again.

  Scenario: An earlier version is restored on top of the current one
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller notes the network's current version
    And the modeller changes generator "gas" to a p_nom of 150
    And the modeller removes load "demand"
    And the modeller restores the version noted
    Then the network has a new version
    And the network's current version was restored from the version noted
    And the network holds load "demand"
    When the modeller compares the version noted with the current version
    Then the comparison shows no difference

  Scenario: A restore brings back the input series of the version it restores
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "gas" on bus "electricity"
    And the network's load "demand" demands 30, 20
    When the modeller notes the network's current version
    And the modeller sets the p_set series of load "demand" to 35, 25
    And the modeller sets the p_max_pu series of generator "gas" to 0.5, 0.75
    And the modeller restores the version noted
    Then load "demand" of network "baseline" demands 30, 20
    And the network holds no p_max_pu series for generator "gas"

  # Only the library saves a network it loaded at an earlier version, which puts the
  # run's version on a branch of its own.
  @python_only
  Scenario: A run's version on a side branch is restored on top of the current one
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller saves the version before the network's last change again
    And the modeller changes generator "gas" to a p_nom of 150
    And the modeller restores the version the run saved
    Then the network's current version was restored from the version the run saved
    And the network is not run
    When the modeller compares the version the run saved with the current version
    Then the comparison shows no difference

  Scenario: A restored version holds no results, and the network is not run
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 150
    And the modeller restores the version the run saved
    Then the network is not run
    And the network's current version holds no results

  # The solved version is restored, so its time axis is the solve's and only the restore
  # stands between the network and those results.
  Scenario: The network's results stop at a restore, and an earlier solve is still read by its version
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 150
    And the modeller restores the version the run saved
    And the modeller changes generator "gas" to a p_nom of 120
    Then the network's results cannot be read
    And the results of the version the run saved can be read

  # The change after the second solve makes the read look back past it: a read that did
  # not stop at the solve would reach the restore beneath it.
  Scenario: The network's results come back once a solve after the restore succeeds
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 150
    And the modeller restores the version the run saved
    And the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 120
    Then the network's results are those of the version the run saved

  # The solve read the restored version, so the restore is beneath it even though the
  # solve's version is now on a side branch.
  @python_only
  Scenario: A solve after a restore still answers once it is overtaken
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller changes generator "gas" to a p_nom of 150
    And the modeller restores the version the run saved
    And the modeller solves the network
    Then the run succeeds
    When the modeller saves the version before the network's last change again
    Then the network's results are those of the version the run saved

  Scenario: Restoring the current version writes nothing
    Given a project with the "single-snapshot dispatch" network
    When the modeller restores the current version
    Then the network has no new version
    And the change is not refused

  Scenario: Restoring the current version writes nothing, from an old version
    Given a project with the "single-snapshot dispatch" network
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller restores the current version
    Then the network has no new version
    And the change is not refused

  Scenario: A restore from an old version is refused
    Given a project with the "single-snapshot dispatch" network
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller restores the first version
    Then the change is refused because the network changed since it was read
    And the network has no new version

  Scenario: Restoring a version the network does not hold is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller restores a version the network does not hold
    Then the restore is refused because the network holds no such version
    And the network has no new version
