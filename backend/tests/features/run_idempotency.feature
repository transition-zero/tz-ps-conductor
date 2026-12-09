# Bound to tests/steps/run_submission.py and run by tests/test_features.py.
#
# A replayed submission's body is built fresh, so only the id, the network and the
# Location header are promised to match the first answer's. Runs wait in the queue because
# a solve that finished would have saved a newer version, and a replay then names that one.

Feature: A run submission carrying an idempotency key is safe to retry

  Background:
    Given a running API whose runs wait in the queue
    And network "baseline" of project "acme" holds the dispatch components
    And network "expansion" of project "acme" holds the dispatch components

  Scenario: A replayed key returns the original run
    When a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    And a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    Then the API answers 202
    And the response is served as application/json
    And the second submission names the run, network and Location of the first

  Scenario: A replayed key naming the default method returns the run submitted without one
    When a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    And a run of "acme"/"baseline" naming method "optimize" is submitted with idempotency key "retry-me"
    Then the API answers 202
    And the second submission names the run, network and Location of the first

  Scenario: A replayed key does not queue a second run
    When a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    And a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    And the runs are listed
    Then the API answers 200
    And the response is served as application/json
    And the run listing holds 1 run

  Scenario: Submissions with no key are never deduplicated
    When a run is submitted for "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the runs are listed
    Then the API answers 200
    And the response is served as application/json
    And the run listing holds 2 runs

  Scenario: A key reused for another network is refused
    When a run of "acme"/"baseline" is submitted with idempotency key "retry-me"
    And a run of "acme"/"expansion" is submitted with idempotency key "retry-me"
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "idempotency-conflict"

  Scenario: A blank key is refused, not ignored
    When a run of "acme"/"baseline" is submitted with a blank idempotency key
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
