Feature: PyPSA fixes the optimal capacities of a solved version
  Fixing the optimal capacities gives each extendable capacity the optimum the last solve
  found, and stops it being extendable, on a new version with no results. A fix method
  needs a version that holds results, and is refused on one that holds none.

  # The single-snapshot expansion network is one bus "zone_1" with a 30 MW load, and
  # generator "gas", whose capacity the solver builds at 10 per MW, so a solve builds 30 MW.

  Scenario: Fixing the optimal capacities writes the optimum as a fixed capacity and no results
    Given a project with the "single-snapshot expansion" network
    And the modeller has solved the network
    When the modeller submits a run with method "fix_optimal_capacities"
    Then the run succeeds
    And the network names no run as the source of its results
    And the network is not run
    And generator "gas" has a p_nom of 30
    And generator "gas" is not extendable

  @own_server
  Scenario: Fixing the optimal capacities writes the optimum as a fixed capacity and no results, on a JSON warehouse
    Given an empty JSON warehouse
    And a project with the "single-snapshot expansion" network
    And the modeller has solved the network
    When the modeller submits a run with method "fix_optimal_capacities"
    Then the run succeeds
    And the network names no run as the source of its results
    And the network is not run
    And generator "gas" has a p_nom of 30
    And generator "gas" is not extendable

  Scenario Outline: A fix method is refused on a version that holds no results: <method>
    Given a project with the "single-snapshot expansion" network
    When the modeller submits a run with method "<method>"
    Then the run is refused because the version holds no results

    Examples:
      | method                 |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |
