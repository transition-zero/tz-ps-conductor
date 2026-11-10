# Bound to tests/steps/run_submission.py and run by tests/test_features.py.
#
# "Waiting in the queue" means the API's runner accepts a run and never executes it, so
# the run stays queued for the whole scenario.

Feature: Submitting a run, reading it back, and what a run that has not finished reports

  Scenario: A run records the network and the version it ran
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    And the saved version of network "baseline" of "acme" is noted
    When a run is submitted for "acme"/"baseline"
    Then the API answers 202
    And the response is served as application/json
    And the run names network "baseline" of "acme" at the noted version
    When the Location header is followed
    Then the API answers 200
    And the response is served as application/json
    And the run names network "baseline" of "acme" at the noted version

  Scenario: A run submitted with no method takes the framework's default method
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    Then the API answers 202
    And the run reads method "optimize"
    When the Location header is followed
    Then the run reads method "optimize"
    And the run is listed with method "optimize"

  Scenario: A run keeps the method it was submitted with
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with method "optimize"
    Then the API answers 202
    And the run reads method "optimize"
    When the Location header is followed
    Then the run reads method "optimize"

  Scenario: A method the network's framework does not declare is refused, and no run starts
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with method "plan"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "unknown-method"
    And no run is listed

  Scenario: A run submitted for an unknown project is refused
    Given a running API whose solver reports generator "gas" with a p of "7"
    When a run submission is attempted for "ghost"/"baseline"
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "project-not-found"
    And the problem title reads "Project not found"
    And the problem detail reads "no project 'ghost'"

  Scenario: A run submitted for an unknown network is refused
    Given a running API whose solver reports generator "gas" with a p of "7"
    And network "baseline" of project "acme" holds the dispatch components
    When a run submission is attempted for "acme"/"absent"
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "network-not-found"
    And the problem title reads "Network not found"

  Scenario: A submitted run is queued before it executes
    Given a running API whose runs wait in the queue
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is fetched
    Then the run is queued

  Scenario: Results asked for before a run ends are refused
    Given a running API whose runs wait in the queue
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's results are read
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "run-unfinished"
    And the problem detail says the run has no results

  Scenario: The results of a run that reported only an objective hold nothing else
    Given a running API whose solver reports an objective of 1.23 and nothing else
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the response is served as application/json
    And the results name the run and an objective of 1.23, with no snapshots, outputs or constraints

  # The completion lands between the two reads a poll makes, so one response must hold
  # the run wholly before it or wholly after it.
  Scenario: A run read as its attempt completes reads one side of the completion
    Given a running API whose runs wait in the queue, on a store that can complete one
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's attempt is set to complete as the next read of it returns
    And the run is fetched
    And the run is fetched
    Then the first read of the run reports it queued, with no output, objective or solve time
    And the second read of the run reports it succeeded, with its output, an objective of 1.23 and a solve time of 0.5

  Scenario: A run attempted again is listed once, at its latest attempt
    Given a running API whose solver reports generator "gas" with a p of "7" and whose runs can be attempted again
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is attempted again
    And the runs are listed
    Then the API answers 200
    And the run listing holds 1 run
    And the listed run is queued
    When the run is fetched
    Then the run is queued

  Scenario: A failure with no detail reports its reason as the error
    Given a running API whose solver refuses the model as "infeasible" without a detail
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed
    And the run reports failure reason "infeasible" and error "infeasible"

  Scenario: The results of a failed run are refused
    Given a running API whose solver refuses the model as "infeasible"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "run-unfinished"

  Scenario: The results of a run that reported no objective are read with none
    Given a running API whose solver reports no objective
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the results report no objective

  Scenario: The network's results from a run that reported no objective are read with none
    Given a running API whose solver reports no objective
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's results without series are read
    Then the API answers 200
    And the results report no objective

  Scenario: An unknown run is refused
    Given a running API whose solver reports generator "gas" with a p of "7"
    When the run "does-not-exist" is fetched
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "run-not-found"
    And the problem detail reads "no run with id 'does-not-exist'"

  Scenario: The results of an unknown run are refused
    Given a running API whose solver reports generator "gas" with a p of "7"
    When the results of the run "does-not-exist" are read
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "run-not-found"
