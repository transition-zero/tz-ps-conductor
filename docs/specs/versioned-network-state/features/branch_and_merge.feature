# Acceptance scenarios for E3 — named branches and merge (PRD FR-6).
# Spec-stage: moves to backend/tests/features/ when E3 starts.
#
# Vocabulary: a branch is a named line of versions forked from an existing
# version. Linear saves (no branch involved) keep today's exact semantics —
# parent_version_id defaults to the tip. A merge combines a branch back into
# its target: it is clean when no cell was changed on both sides, and
# conflicted when the same cell (component, attribute, timestep?) was changed
# on both sides to different values.

Feature: Named branches and cell-level merge

  Scenario: Branching from a version is cheap and copies nothing
    Given the reference network exists at version 13
    When branch "high-demand" is created from version 13
    Then the branch lists version 13 as its tip
    And the stored size of the warehouse grows by no more than a constant overhead

  Scenario: Saves on a branch do not touch the main line
    Given branch "high-demand" exists from version 13
    When a save on "high-demand" scales load "city" p_set by 10%
    Then the branch tip advances to a new version whose parent is version 13
    And the main line still ends at version 13
    And loading the network from the main line shows the unscaled p_set

  Scenario: Existing linear saving is unchanged by the branch feature
    Given a network with no branches and 5 versions
    When the network is saved without naming a branch or parent
    Then the new version's parent is version 5
    And the history remains a single line

  Scenario: A merge with disjoint edits is clean
    Given branch "high-demand" changed load "city" p_set
    And the main line meanwhile changed generator "G3" marginal_cost
    When "high-demand" is merged into the main line
    Then the merge completes without conflicts
    And the merged version has two parents
    And the merged state carries both the p_set and marginal_cost changes

  Scenario: Competing edits to the same cell surface a conflict
    Given branch "high-demand" set generator "G1" s_max_pu at timestep "2030-01-01 07:00" to 0.95
    And the main line set the same cell to 0.85
    When "high-demand" is merged into the main line
    Then the merge reports exactly 1 conflict identifying that cell
    And the conflict carries both competing values 0.95 and 0.85
    And the merge does not complete until the conflict is resolved

  Scenario: Resolving a conflict completes the merge with the chosen value
    Given a merge of "high-demand" is blocked by one conflict on generator "G1"
    When the conflict is resolved choosing the branch value 0.95
    Then the merge completes and the merged state carries 0.95
    And the history records the resolution in the merged version
