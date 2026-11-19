# Bound to tests/steps/run_logs.py and run by tests/test_features.py.
#
# The solver here runs on its own thread and does only what the scenario tells it, so a
# run can be read while it is still running.

Feature: A run's log is read from a cursor

  Background:
    Given a running API whose solver waits to be told what to write
    And project "acme" holds network "baseline" with the dispatch components

  Scenario: The lines are served while the run is running
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS", "Coefficient ranges" and "Presolving model"
    And the run's log is read
    Then the API answers 200
    And the run still reads as running
    And the log holds "Running HiGHS", "Coefficient ranges" and "Presolving model" from the solver
    And the log is not complete
    And the log shows attempt 1 of the run's job

  Scenario: Before the solver writes, the log is empty and names no attempt
    When a run is submitted for "acme"/"baseline"
    And the run's log is read
    Then the API answers 200
    And the log holds no line
    And the log names no attempt and no cursor
    And the log is not complete

  Scenario: The cursor returns only the lines written after it
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS" and "Presolving model"
    And the run's log is read
    And the solver writes "Iteration 1" and "Iteration 2"
    And the run's log is read from its cursor
    Then the log holds "Iteration 1" and "Iteration 2" from the solver
    And the log's cursor is its last line

  Scenario: A cursor with nothing after it answers no line and keeps its place
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS" and "Presolving model"
    And the run's log is read
    And the run's log is read from its cursor
    Then the log holds no line
    And the log's cursor has not moved

  Scenario: Without a cursor the log answers its last lines
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS", "Coefficient ranges" and "Presolving model"
    And the run's log is read 2 lines at a time
    Then the log holds "Coefficient ranges" and "Presolving model" from the solver

  Scenario: The log is complete once the run has ended and every line is read
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS" and "Model status: Optimal"
    And the run's log is read
    And the solver finishes
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's log is read from its cursor
    Then the log holds no line
    And the log is complete

  Scenario: An ended run's log is not complete while a page is full
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS", "Coefficient ranges" and "Presolving model"
    And the solver finishes
    And the run is polled until it reaches a terminal state
    And the run's log is read from the start 2 lines at a time
    Then the log holds "Running HiGHS" and "Coefficient ranges" from the solver
    And the log is not complete
    When the run's log is read from its cursor 2 lines at a time
    Then the log holds "Presolving model" from the solver
    And the log is complete

  Scenario: A failed run keeps its tail
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS" and "Model status: Infeasible"
    And the solver refuses the model as "infeasible"
    And the run is polled until it reaches a terminal state
    Then the run failed
    When the run's log is read
    Then the log holds "Running HiGHS" and "Model status: Infeasible" from the solver
    And the log is complete

  Scenario: A line the solver writes after its run is cancelled is not kept
    When a run is submitted for "acme"/"baseline"
    And the solver writes "Running HiGHS"
    And the run is cancelled
    And the solver writes "Iteration 1"
    And the run's log is read
    Then the API answers 200
    And the log holds "Running HiGHS" from the solver
    And the log is complete

  # The executor runs a crashed step again at the same attempt, as a durable recovery does.
  Scenario: A recovered attempt starts its log again
    When a run is submitted for "acme"/"baseline"
    And the solver writes "first try"
    And the solver crashes
    And the solver writes "second try"
    And the run's log is read
    Then the log holds a restart note from conductor, then "second try" from the solver
    And the log shows attempt 1 of the run's job
    And the log counts the attempt's restarts as 1

  Scenario: The log of a run that does not exist is not found
    When the log of run "does-not-exist" is read
    Then the API answers 404
    And the problem is a "run-not-found"

  Scenario Outline: A log page outside its bounds is refused
    When a run is submitted for "acme"/"baseline"
    And the run's log is read with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query       |
      | limit=0     |
      | limit=10001 |
      | after=-1    |
