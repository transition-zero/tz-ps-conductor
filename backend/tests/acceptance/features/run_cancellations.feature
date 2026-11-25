Feature: Cancelling a run
  The modeller cancels a run they no longer need. A cancelled run stays cancelled and
  saves no results, and a run that has ended cannot be cancelled.

  Scenario: A cancelled run has no results
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the modeller cancels the run
    Then the run is cancelled
    And the results of the run are refused because the run was cancelled

  Scenario: Cancelling a cancelled run changes nothing
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the modeller cancels the run
    And the modeller cancels the run
    Then every cancel is accepted
    And the run is cancelled

  Scenario: A run that has succeeded is not cancelled, and its results stay readable
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run succeeds
    When the modeller cancels the run
    Then the cancel is refused because the run has finished
    And the results of the run can be read

  Scenario: A submission repeated under a cancelled run's key is that run
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run with idempotency key "nightly"
    And the modeller cancels the run
    And the modeller submits a run with idempotency key "nightly"
    Then the second submission is the first run
    And the run is cancelled
