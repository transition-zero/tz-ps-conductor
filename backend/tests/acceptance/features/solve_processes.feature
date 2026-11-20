Feature: Runs solve side by side
  Each run solves in a process of its own, so the modeller can submit a second run before
  the first ends.

  Scenario: Two runs submitted together both succeed
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    And the modeller submits a run
    Then every run the modeller submitted succeeds
