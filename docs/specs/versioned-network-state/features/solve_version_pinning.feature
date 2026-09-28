# Acceptance scenarios for E4 — solve pinning and checkpoint materialisation
# (PRD FR-7). Spec-stage: moves to backend/tests/features/ when E4 starts.
#
# Vocabulary: a checkpoint is a Parquet materialisation of the network's series
# tables at one version, stamped with that version_id, written to the local
# data directory at solve dispatch. Solvers read checkpoints from disk and
# never touch the versioned store. job.version_id (already present on JobModel)
# becomes required for solves from a versioned warehouse.

Feature: Solves are pinned to an immutable version

  Scenario: Dispatch materialises a checkpoint stamped with the version
    Given the reference network at version 15 on branch "high-demand"
    When a solve is dispatched from that branch
    Then a Parquet checkpoint for the s_max_pu series exists in the data directory
    And the checkpoint is stamped with version 15's version_id
    And the job records version 15 as its version_id

  Scenario: The solver reads only checkpoints
    Given a solve dispatched at version 15
    When the solver runs
    Then every input it reads is a file from the data directory
    And no solver component holds a connection to the versioned store

  Scenario: Re-materialising a past solve's inputs is byte-identical
    Given a solve completed at version 15 four weeks ago
    And the checkpoint files were deleted to reclaim space
    When the inputs are re-materialised from version 15
    Then the regenerated Parquet is byte-identical to the original checkpoint

  Scenario: Editing during a running solve does not affect the run
    Given a solve is running against the checkpoint at version 15
    When a save advances the branch to version 16 changing generator "G1" s_max_pu
    Then the running solve's inputs still reflect version 15
    And the completed result records version 15, not 16

  Scenario: A solve from an unversioned warehouse still works
    # The plain JSON adapter has no versions; pinning is a versioned-warehouse
    # capability, not a new precondition on solving in general.
    Given the warehouse kind is configured as JSON
    When a solve is dispatched
    Then the job's version_id is absent
    And the solve completes as it does today
