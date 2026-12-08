# Bound to tests/steps/workflow_runs.py and run by tests/test_features.py.
#
# The proving network and the raise-gas and raise-each workflows are the ones that
# workflow_loops_and_conditions.feature describes. A run up to a step key stops after the
# step, the pass or the loop that the key names.

Feature: Running a workflow up to a step

  Scenario: A run up to pass 2 of a loop over a list ends stopped after pass 2
    Given the proving network with 30 MW of gas
    When the raise-each workflow runs up to "raise-each/2"
    Then the workflow run ends "stopped"
    And the step "raise-each" reads "stopped"
    And the passes of "raise-each" have these rows
      | pass | status     | item |
      | 1    | infeasible | 20.0 |
      | 2    | infeasible | 20.0 |
    And the step "raise-each/3/solve" did not run

  Scenario: A run up to a step before a loop ends stopped after that step
    Given the proving network with 30 MW of gas
    When the raise-gas workflow runs up to "check-gas"
    Then the workflow run ends "stopped"
    And the steps of the run are "load" and "check-gas"
    And each step of the run reads "succeeded"
