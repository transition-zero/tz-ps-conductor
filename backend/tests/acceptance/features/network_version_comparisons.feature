Feature: Comparing two versions of a network
  The modeller compares any two versions of a network, whichever derives from which: the
  components added, removed and changed, field by field, the input series, the time axis
  and the description. A version's results are left out.

  Scenario: Components added, removed and changed are compared field by field
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller notes the network's current version
    And the modeller changes generator "gas" to a p_nom of 150 and no marginal_cost
    And the modeller removes load "demand"
    And the modeller adds generator "wind" on bus "zone_1"
    And the modeller compares the version noted with the current version
    Then the comparison shows generator "wind" added
    And the comparison shows load "demand" removed
    And the comparison shows generator "gas" changed in marginal_cost from 50 to nothing and in p_nom from 100 to 150
    And the comparison counts 1 added, 1 removed and 1 changed

  Scenario: Input series are compared by their length, and the time axis by its snapshots
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2", "t3"
    And the network holds generator "gas" on bus "electricity"
    And the network holds generator "wind" on bus "electricity"
    And the network's generator "gas" holds a series
    And the network's generator "wind" holds a series
    When the modeller notes the network's current version
    And the modeller slices the time axis to keep the 1st, 2nd and 3rd snapshots
    And the modeller removes the p_max_pu series of generator "wind"
    And the modeller sets the p_min_pu series of generator "gas" to 0.1, 0.2, 0.3
    And the modeller compares the version noted with the current version
    Then the comparison shows the p_min_pu series of generator "gas" added with 3 values
    And the comparison shows the p_max_pu series of generator "wind" removed with 4 values
    And the comparison shows the p_max_pu series of generator "gas" changed from 4 to 3 values
    And the comparison shows the snapshots changed from 4, "t0" to "t3", to 3, "t0" to "t2"
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A snapshot relabelled in the middle of the time axis is a change
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller notes the network's current version
    And the modeller replaces the snapshots with "t0", "noon", "t2"
    And the modeller compares the version noted with the current version
    Then the comparison shows the snapshots changed from 3, "t0" to "t2", to 3, "t0" to "t2"

  Scenario: A changed description is compared
    Given a project with the "single-snapshot dispatch" network
    When the modeller notes the network's current version
    And the modeller describes the network as "For the 2030 run"
    And the modeller compares the version noted with the current version
    Then the comparison shows the description changed from "" to "For the 2030 run"
    And the comparison counts 0 added, 0 removed and 0 changed

  # Only the library saves a network it loaded at an earlier version, which puts the save
  # on a branch of its own.
  @python_only
  Scenario: Two versions on sibling branches are compared
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller removes load "demand"
    And the modeller notes the network's current version
    And the modeller saves the version before the network's last change again
    And the modeller compares the version noted with the current version
    Then the comparison shows load "demand" added
    And the comparison counts 1 added, 0 removed and 0 changed

  Scenario: A run's version differs from the version it solved only by its results, which are left out
    Given a project with the "single-snapshot dispatch" network
    When the modeller notes the network's current version
    And the modeller solves the network
    Then the run succeeds
    When the modeller compares the version noted with the version the run saved
    Then the comparison shows no difference

  Scenario: A version compared with itself shows no difference
    Given a project with the "single-snapshot dispatch" network
    When the modeller compares the current version with the current version
    Then the comparison shows no difference

  Scenario: A comparison with a version the network does not hold is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller compares the current version with a version the network does not hold
    Then the comparison is refused because the network holds no such version
