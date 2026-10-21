# Bound to tests/steps/solve_processes.py and run by tests/test_features.py.
#
# Each solve runs in a process of its own, under compute.solve_memory_limit_bytes, which
# counts what the solve adds after it starts. On Linux a thread's stack takes 8 MiB, so a
# solve cannot start one within 4 MiB, and a limit of 16 GiB fails none of these. The
# dispatch network is the one api_lifecycle.feature solves.

Feature: Each solve runs in a process of its own, under a memory limit

  Scenario: A solve that goes over its memory limit fails alone, and the API keeps answering
    Given a running API whose solves may use 4194304 bytes and whose queries may use 1048576 bytes
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run reports failure reason "out_of_memory" and error "the solve went over its memory limit of 4.0 MiB"
    And the API answers the next request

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

  Scenario: A solve process ends every process it started when the process that started it ends
    Given a solve process that has started a child process of its own
    When the process that started the solve process is killed with SIGKILL
    Then the solve process and its child are no longer running

  Scenario: The remedy of a solver that is not provisioned reaches the failure detail through its solve process
    Given a stub solver that is not provisioned, describes the remedy "run provision stub", and solves in a solve process
    When the modeller submits a run
    Then the run fails with failure reason "solver_not_provisioned"
    And the failure detail names "run provision stub"
