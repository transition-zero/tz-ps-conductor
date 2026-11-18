Feature: What a run reports about itself
  A run says when it was submitted, started and finished, what the solve found, and why
  it failed when it did.

  Scenario: A run that succeeds reports its times, its objective and its solve time
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run succeeds
    And the run was submitted, started and finished in that order
    And the run reports an objective of 1500 and a solve time
    And the run reports no failure

  Scenario: A run that fails reports its times and why it failed
    Given a project with the "single-snapshot dispatch" network
    And the network's load "demand" demands 300
    When the modeller submits a run
    Then the run fails because the network is infeasible
    And the run was submitted, started and finished in that order
    And the run reports no objective and no solve time
