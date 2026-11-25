Feature: A run whose method changes the inputs writes no results
  A method such as fixing the optimal dispatch changes the inputs of the version it runs
  on, so its run saves a version that is not solved, and the run has no results to read.

  Scenario: A run that changes the inputs saves a version with no results
    Given a project with the "single-snapshot dispatch" network
    And the modeller has solved the network
    When the modeller submits a run with method "fix_optimal_dispatch"
    Then the run succeeds
    And the network is not run
    And the results of the run are refused because its method changes the inputs

  @own_server
  Scenario: A run that changes the inputs saves a version with no results, on a JSON warehouse
    Given an empty JSON warehouse
    And a project with the "single-snapshot dispatch" network
    And the modeller has solved the network
    When the modeller submits a run with method "fix_optimal_dispatch"
    Then the run succeeds
    And the network is not run
    And the results of the run are refused because its method changes the inputs
