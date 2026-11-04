# Bound to tests/steps/run_cancellations.py and run by tests/test_features.py.
#
# "whose solves run until they are stopped" starts tests/support/solve_process_stand_in.py
# in place of each solve process. The dispatch network is the one api_lifecycle.feature
# solves.

Feature: A run is cancelled from the HTTP API

  Scenario: A running solve is cancelled, and its process stops
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's solve process has started
    And the run is cancelled
    Then the API answers 202
    And the answer reads as cancelled
    And the run reads as cancelled
    And the run's solve process stops

  Scenario: A queued run is cancelled before it starts, and no solve starts for it
    Given a running API that solves one run at a time, whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's solve process has started
    And a second run is submitted for "acme"/"baseline"
    And the second run is cancelled
    And the first run is cancelled
    Then the second run reads as cancelled, and never started
    And the second run's workflow is cancelled
    And no solve process starts for the second run

  Scenario: A run cancelled while it waits to retry starts no further attempt
    Given a running API whose solves fail with a transient error, and wait 2 seconds before a retry
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's first attempt has failed
    And the run is cancelled
    Then the run reads as cancelled
    And the run's workflow is cancelled
    And the run made 1 attempt, after the retry wait has passed

  Scenario: A finished run is not cancelled, and its results stay readable
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run is cancelled
    Then the API answers 409
    And the problem is a "run-finished"
    When the run's results are read
    Then the API answers 200

  Scenario: A run that began to write its results is not cancelled, and still reads as running
    Given a running API whose runs stop part way through writing their results
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is cancelled
    Then the API answers 409
    And the problem is a "run-writing-results"
    And the run reads as running

  Scenario: A cancelled run has no results
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is cancelled
    And the run's results are read
    Then the API answers 409
    And the problem is a "run-cancelled"

  Scenario: Cancelling a cancelled run changes nothing
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is cancelled
    And the run is cancelled
    Then the API answers 202
    And the answer reads as cancelled

  Scenario: A restart keeps a cancelled run cancelled
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run's solve process has started
    And the run is cancelled
    And the API restarts
    Then the run reads as cancelled

  Scenario: A submission that repeats a cancelled run's idempotency key answers with that run
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with idempotency key "nightly"
    And the run is cancelled
    And a run is submitted for "acme"/"baseline" with idempotency key "nightly"
    Then the answer names the cancelled run, and reads as cancelled
    And the API holds 1 run

  Scenario: The log of a cancelled run is complete
    Given a running API whose solves run until they are stopped
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is cancelled
    And the run's log is read
    Then the API answers 200
    And the log is complete

  Scenario: A run that does not exist is not found
    Given a running API against an empty warehouse
    When run "does-not-exist" is cancelled
    Then the API answers 404
    And the problem is a "run-not-found"
