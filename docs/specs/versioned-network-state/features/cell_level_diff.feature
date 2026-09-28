# Acceptance scenarios for E2 — cell-level diff and history queries (PRD FR-3/9).
# Spec-stage: moves to backend/tests/features/ when E2 starts.
#
# Vocabulary: a CellChange is {component, attribute, timestep?, before, after} —
# timestep present for series cells, absent for scalar parameters. The existing
# NetworkDiff (added/removed/changed components) is preserved as a summary
# projection over CellChanges, so current consumers are unaffected.

Feature: Cell-level diff between versions

  Scenario: A series edit diffs at cell resolution with before and after values
    Given the reference network where version 13 scaled generator "G1" s_max_pu by 5%
    When version 12 is diffed against version 13
    Then the diff contains exactly 8760 cell changes
    And every change identifies generator "G1", attribute "s_max_pu" and a distinct timestep
    And each change's after value equals its before value multiplied by 1.05

  Scenario: A scalar parameter edit produces a single cell change without a timestep
    Given a network where version 4 changed generator "G2" p_nom from 100.0 to 150.0
    When version 3 is diffed against version 4
    Then the diff contains exactly 1 cell change
    And that change has no timestep, a before of 100.0 and an after of 150.0

  Scenario: The component-level NetworkDiff summary is preserved
    Given the reference network where version 13 scaled generator "G1" s_max_pu
    When the summary diff is requested for version 12 against version 13
    Then it reports generator "G1" under changed_components
    And added_components and removed_components are empty
    And framework_name_changed and timesteps_changed are false

  Scenario: Component addition and removal appear in both views
    Given a network where version 6 removed generator "old" and added generator "new"
    When version 5 is diffed against version 6
    Then the summary reports "old" removed and "new" added
    And the cell changes cover every parameter of both components

  # FR-9: history queries answer without loading whole models.
  Scenario: A parameter's value is traceable across versions
    Given a network whose generator "G2" p_nom was 100.0 at version 3, 150.0 at version 4 and 175.0 at version 7
    When the history of generator "G2" p_nom is queried
    Then it returns the pairs (3, 100.0), (4, 150.0) and (7, 175.0)
    And versions where the value did not change are not repeated
