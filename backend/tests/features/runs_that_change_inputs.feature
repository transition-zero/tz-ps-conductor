# Bound to tests/steps/runs_that_change_inputs.py, with wordings from api_lifecycle.py,
# frameworks_methods.py, network_results_run.py and run_submission.py, and run by
# tests/test_features.py.

Feature: A run whose method writes inputs writes no results

  Scenario Outline: A run that writes inputs leaves a version with no results, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And framework "pypsa" also declares method "fix", which writes inputs
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with method "fix"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results
    When the run's results are read
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "run-wrote-no-results"
    And the problem detail says the run's method wrote no results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
