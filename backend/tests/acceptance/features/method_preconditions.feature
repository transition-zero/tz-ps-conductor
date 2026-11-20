Feature: A method runs only on a version that meets its preconditions
  A method such as fix_optimal_dispatch starts from the results of the version it runs
  on. The modeller sees which methods can run on a network before submitting one, and a
  method that cannot run is refused with its reason.

  Scenario: A method that needs results is refused on a version that holds none
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with method "fix_optimal_dispatch"
    Then the run is refused because the version holds no results

  Scenario: The methods of a network say which of them can run on its latest version
    Given a project with the "single-snapshot dispatch" network
    Then method "optimize" can run on the network
    And method "fix_optimal_dispatch" cannot run on the network because the version holds no results

  Scenario: Once the network is solved, the method that needs results can run
    Given a project with the "single-snapshot dispatch" network
    And the modeller has solved the network
    Then method "fix_optimal_dispatch" can run on the network
    When the modeller submits a run with method "fix_optimal_dispatch"
    Then the run succeeds
    And the run solves with method "fix_optimal_dispatch"
