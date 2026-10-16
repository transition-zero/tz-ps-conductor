# Bound to tests/steps/solve_processes.py and run by tests/test_features.py.
#
# Each solve runs in a process of its own, under compute.solve_memory_limit_bytes. A
# solve process needs more than 256 MiB to start, so a limit of 256 MiB fails any solve,
# and a limit of 16 GiB fails none of these. The dispatch network is the one
# api_lifecycle.feature solves.

Feature: Each solve runs in a process of its own, under a memory limit

  Scenario: A solve that goes over its memory limit fails alone, and the API keeps answering
    Given a running API whose solves may use 268435456 bytes
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run reports failure reason "out_of_memory" and error "the solve went over its memory limit of 256.0 MiB"
    And the API answers the next request

  Scenario Outline: The configured limit decides whether a solve fits
    Given a running API whose solves may use <limit> bytes
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run reports status "<status>" and failure reason "<reason>"

    Examples:
      | limit       | status    | reason        |
      | 268435456   | failed    | out_of_memory |
      | 17179869184 | succeeded | none          |

  Scenario: Two solves that run at the same time both finish
    Given a running API whose solves may use 17179869184 bytes
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    Then every run submitted succeeds

  Scenario: The solver's log passes through the solve process
    Given a running API whose solves may use 17179869184 bytes
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's log is read
    Then the log holds lines from the solver

  Scenario: A solve limit at or below the query limit stops the API starting
    Given a deployment whose solves may use 1073741824 bytes and whose queries may use 1073741824 bytes
    When the API is started
    Then the API does not start, and the error names "solve_memory_limit_bytes"
