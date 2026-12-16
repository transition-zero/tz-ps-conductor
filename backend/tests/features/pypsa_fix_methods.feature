# Bound to tests/steps/pypsa_fix_methods.py, with wordings from api_lifecycle.py,
# frameworks_methods.py, method_preconditions.py, network_results_run.py, run_submission.py
# and solve_options.py, and run by tests/test_features.py.

Feature: PyPSA fixes the optimal capacities or dispatch of a solved version

  Scenario Outline: Fixing the optimal capacities writes the optimum as a fixed capacity and no results, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the expansion components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And a run is submitted for "acme"/"baseline" with method "fix_optimal_capacities"
    Then the API answers 202
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results
    And the network reports status "not_run" and no metadata from a solve
    And generator "gas" of "acme"/"baseline" holds a p_nom of 30.0 and is not extendable

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A fix method is refused on a version holding no results, and no run starts
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the expansion components
    When a run is submitted for "acme"/"baseline" with method "<method>"
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "method-not-applicable"
    And the problem names method "<method>" and reason "has_results"
    And no run is listed

    Examples:
      | method                 |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |
