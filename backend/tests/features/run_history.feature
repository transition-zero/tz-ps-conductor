# Bound to tests/steps/run_history.py and run by tests/test_features.py.
#
# The sweep takes the time, so a scenario moves the clock without patching one: the store
# writes finished_at from the wall clock, so no test can make a month-old run through the
# port. A server that keeps the latest run needs no clock at all, because it deletes an
# earlier run as soon as a later run of the same workflow ends.

Feature: Keeping the runs of a workflow for one month

  Background:
    Given a running API against an empty warehouse

  Scenario: Only the latest run of a workflow stays
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing reads
      | run    | name      | project | status    | note |
      | second | raise-gas | Demo    | succeeded |      |

  Scenario: A run the sweep deleted reads as a run that never existed
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    When the server sweeps
    And workflow run "first" is read
    Then the API answers 404
    And the problem is a "workflow-run-not-found"

  Scenario: A failed later run still replaces the earlier run
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "failed"
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing reads
      | run    | name      | project | status | note |
      | second | raise-gas | Demo    | failed |      |

  Scenario Outline: The earlier run stays while the later run is still going
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" <starting>
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds 2 runs

    Examples:
      | starting  |
      | is queued |
      | starts    |

  Scenario: A server that keeps every run holds both until they are one month old
    Given the server keeps every run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    When the server sweeps 29 days after workflow run "second" finished
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds 2 runs

  Scenario: A server that keeps every run deletes both at one month old
    Given the server keeps every run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    When the server sweeps one second past 30 days after workflow run "second" finished
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds no run

  Scenario: The latest run of each workflow stays, not the latest of the project
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    And workflow run "other" of "price-check" in project "Demo" is queued
    And workflow run "other" starts
    And workflow run "other" ends "succeeded"
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds 2 runs

  Scenario: A run that names no workflow is kept by its age alone
    Given the server keeps only the latest run of each workflow
    And workflow run "nameless" is recorded with no project and no workflow name
    And workflow run "nameless" starts
    And workflow run "nameless" ends "succeeded"
    When the server sweeps
    And the workflow runs of project "Demo" are listed with "limit=50&offset=0"
    Then the API answers 200
    And the run listing reports 0 runs in total, at limit 50 and offset 0
    And workflow run "nameless" is still held

  Scenario: Every version a deleted run saved stays, with the step that wrote it
    Given the server keeps only the latest run of each workflow
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "first" saved a version of network "one-bus"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    And workflow run "second" saved a version of network "two-bus"
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds 1 runs
    And network "one-bus" still holds the version that workflow run "first" saved
    And network "two-bus" still holds the version that workflow run "second" saved

  Scenario: The latest run of a workflow a second process ran stays
    Given the server keeps only the latest run of each workflow
    And 2 runs of "raise-gas" ran in a second process
    When the server sweeps
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds 1 runs
    And the second process's run 1 is gone
    And the second process's run 2 is held

  Scenario: A network run is never deleted, however its idempotency key reads
    Given the server keeps only the latest run of each workflow
    And a network run submitted under the idempotency key "workflow:a1b2:solve"
    And workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "succeeded"
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    And workflow run "second" ends "succeeded"
    When the server sweeps 31 days after workflow run "second" finished
    Then the network run is still held
