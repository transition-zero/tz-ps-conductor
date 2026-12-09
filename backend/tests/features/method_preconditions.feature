# Bound to tests/steps/method_preconditions.py and run by tests/test_features.py. The running
# API, the dispatch network and the status and problem steps are api_lifecycle's, the
# submission with a method is frameworks_methods', and "no run is listed" is solve_options'.

Feature: A method that cannot run on a network's version is refused, with its reason

  Background:
    Given a running API whose solver reports generator "gas" with a p of "7"
    And framework "pypsa" also declares method "refine", which needs results
    And project "acme" holds network "baseline" with the dispatch components

  Scenario: A method that needs results is refused on a version holding none, and no run starts
    When a run is submitted for "acme"/"baseline" with method "refine"
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "method-not-applicable"
    And the problem names method "refine" and reason "has_results"
    And no run is listed

  Scenario: The methods of a network say which of them can run on its latest version
    When the methods of network "baseline" of "acme" are read
    Then the API answers 200
    And the response is served as application/json
    And the methods name the network's latest version
    And network method "optimize" can run
    And network method "refine" cannot run, for reason "has_results"

  Scenario: Optimise on a version holding a generator's set point warns, and can still run
    When generator "must_run" with a p_set of 10 is added to "acme"/"baseline"
    And the methods of network "baseline" of "acme" are read
    Then the API answers 200
    And network method "optimize" can run
    And network method "optimize" warns "dispatch_fixed"
    And network method "pf" carries no warning

  Scenario: Optimise on a version whose only set point is a load's carries no warning
    When the methods of network "baseline" of "acme" are read
    Then network method "optimize" carries no warning

  Scenario: Once the network is solved, the method that needs results can run
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the methods of network "baseline" of "acme" are read
    Then network method "refine" can run
    When a run is submitted for "acme"/"baseline" with method "refine"
    Then the API answers 202
    And the run reads method "refine"

  Scenario: The methods of a network that is not stored are not found
    When the methods of network "absent" of "acme" are read
    Then the API answers 404
    And the problem is a "network-not-found"
