# Acceptance scenarios for E1 — the Dolt-backed warehouse adapter (PRD FR-1/2/4/5).
# Spec-stage: lives with the spec until E1 starts, then moves to
# backend/tests/features/ with step definitions in backend/tests/steps/.
#
# Vocabulary: a "version" is one entry in a network's history, created by
# ProjectWarehouse.add_network (first) or NetworkWarehouse.update (subsequent),
# and maps 1:1 onto a Dolt commit. "Cells" are individual parameter or series
# values: series cells are keyed (component, attribute, timestep). The
# "reference network" is 10 generators × 8,760 hourly timesteps = 87,600
# s_max_pu series cells.

Feature: Dolt-backed warehouse implements the versioned warehouse contract

  Scenario: The Dolt adapter satisfies the same protocol suite as the git adapter
    Given the warehouse kind is configured as DOLT
    When the shared NetworkWarehouse and ProjectWarehouse protocol test suite runs
    Then every protocol scenario passes unchanged
    And network and project names are stored and returned verbatim

  Scenario: A saved version is one atomic commit regardless of cell count
    Given the reference network exists at version 12
    And an in-memory edit scales generator "G1" s_max_pu by 5% across all 8760 timesteps
    When the network is saved with title "Scale G1 +5%"
    Then the history gains exactly one new version, numbered 13
    And version 13 records 8760 changed cells and no others
    And version 13 carries title "Scale G1 +5%" and a parent of version 12

  Scenario: A crash mid-save leaves no partial version
    Given the reference network exists at version 12
    When a save of 8760 cell changes is killed part-way through
    Then the history still ends at version 12
    And loading the network returns the version 12 state intact

  Scenario: Loading a historical version reconstructs the model exactly
    Given the reference network was saved at versions 12 and 13
    When version 12 is loaded
    Then the returned NetworkModel compares equal to the model saved as version 12
    And its generator "G1" s_max_pu series carries the pre-scaling values

  # G1 of the PRD: versioning must not depend on the user's environment.
  Scenario: Versioning works on a machine with no git installed
    Given a machine where no git binary is on PATH
    And the warehouse kind is configured as DOLT
    When a project and network are created and saved twice
    Then the network's history lists 2 versions
    And no GitNotInstalledError is raised

  Scenario: Save cost scales with cells changed, not model size
    Given the reference network exists with its full 87600-cell series table
    When a save changes a single cell of generator "G1"
    Then the stored change set for the new version contains exactly 1 cell
