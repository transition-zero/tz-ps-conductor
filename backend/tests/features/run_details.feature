# Bound to tests/steps/run_details.py and run by tests/test_features.py.
#
# The stub solver finishes each run before the submission answers, so a run read after
# polling holds every time it will ever hold.

Feature: A run says when it happened, why it failed, and what it found

  Scenario: A successful run reports its times, its objective and its solve time
    Given a running API whose solver reports an objective of "1500.0" in 2.5 seconds
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run was submitted, started and finished in that order
    And the run reports an objective of 1500.0 and a solve time of 2.5 seconds
    And the run reports no failure reason
    And the run is listed as it reads

  # The submission's own read is the one the outcome lands after, so the submission sees
  # the run as it was before its outcome, and every later read sees the outcome.
  Scenario: A run read while its outcome is recorded reports the run at one moment
    Given a running API whose solver reports an objective of 1500.0 in 2.5 seconds, on a run store that records each outcome just after a run read answers
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    Then the submission reads the run as running
    And the run reports no objective and no solve time
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reports an objective of 1500.0 and a solve time of 2.5 seconds

  # SQLite stores a NaN REAL as NULL, which is why the run store keeps the objective as text.
  Scenario Outline: An objective no number can hold is reported as its sentinel
    Given a running API whose solver reports an objective of "<objective>" in 2.5 seconds
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reports an objective of "<objective>"

    Examples:
      | objective |
      | Infinity  |
      | NaN       |

  Scenario: A solve time no number can hold costs the measurements, not the outcome
    Given a running API whose solver reports a solve time too large for a float
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reports no objective and no solve time

  Scenario: An infeasible run reports when it finished and why it failed
    Given a running API whose solver refuses the model as "infeasible"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed
    And the run was submitted, started and finished in that order
    And the run reports failure reason "infeasible" and error "no feasible dispatch"
    And the run reports no objective and no solve time
    And the run is listed as it reads

  # The worker resolves the solver before it marks the run running, so a run whose solver
  # is not installed never starts.
  Scenario: A run whose solver is not installed reports why, and when it finished
    Given a running API whose solver is not installed
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed
    And the run was submitted and finished, and never started
    And the run reports failure reason "solver_not_provisioned" and error "the pypsa solver runtime is not installed"
    And the run reports no objective and no solve time

  Scenario: A run that succeeded before runs kept their times still reads
    Given a running API on a run store holding runs recorded before runs kept their times
    When the run recorded as "succeeded" is fetched
    Then the API answers 200
    And the run succeeded
    And the run reports the times it was recorded with, and no start
    And the run reports no objective and no solve time
    And the run reports no failure reason

  Scenario: A run that failed before runs kept their times still reads
    Given a running API on a run store holding runs recorded before runs kept their times
    When the run recorded as "failed" is fetched
    Then the API answers 200
    And the run failed
    And the run reports no start and no finish
    And the run reports failure reason "infeasible" and error "no feasible dispatch"
    And the run reports no objective and no solve time
