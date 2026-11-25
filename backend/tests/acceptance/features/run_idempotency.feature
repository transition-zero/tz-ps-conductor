Feature: A run submitted with an idempotency key is safe to submit again
  A modeller whose submission may not have arrived submits it again under the same key,
  and gets the first run back instead of a second one. The first run is held solving, so
  the network still holds the version the repeat names.

  Scenario: A submission repeated under its key is the first run
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run with idempotency key "retry-me"
    And the run starts solving
    And the modeller submits a run with idempotency key "retry-me"
    Then the second submission is the first run
    When the modeller cancels the run
    Then the run is cancelled

  Scenario: A repeat naming the default method is the run submitted without one
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run with idempotency key "retry-me"
    And the run starts solving
    And the modeller submits a run with method "optimize" and idempotency key "retry-me"
    Then the second submission is the first run
    When the modeller cancels the run
    Then the run is cancelled

  Scenario: Submissions with no key are separate runs
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    And the modeller submits a run
    Then the second submission is a run of its own

  Scenario: A key used for one network is refused for another
    Given a project with the "single-snapshot dispatch" network
    And the project holds network "expansion"
    When the modeller submits a run with idempotency key "retry-me"
    And the modeller submits a run of network "expansion" with idempotency key "retry-me"
    Then the second submission is refused because its key was used for another run
