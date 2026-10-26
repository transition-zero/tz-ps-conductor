# Bound to tests/steps/workflow_runs.py and run by tests/test_features.py.
#
# The proving network and the raise-gas workflow are the ones that
# workflow_loops_and_conditions.feature describes. The one-solve workflow loads the
# network, solves it and saves it as a new version. Its solve takes the default
# OnInfeasible.FAIL.

Feature: An infeasible solve in a workflow keeps its reason and its diagnostic output

  Scenario: Each infeasible pass shows its reason and keeps its diagnostic output
    Given the proving network with 30 MW of gas
    When the raise-gas workflow runs to its end
    Then the solves of passes 1 to 4 read "infeasible", each with a reason that names "infeasible"
    And the output of the solve of each of passes 1 to 4 is a result that is not feasible, with the same reason and no objective
    And the network in the result of each of passes 1 to 4 has the status "infeasible" and the gas of its pass
    And the log of the solve run of each of passes 1 to 4 holds the solver's output
    And the solves of passes 1 to 4 still read "infeasible" after the later steps ran and the run ended "succeeded"

  Scenario: An infeasible solve fails the step and the run when the workflow does not continue
    Given the proving network with 30 MW of gas
    When the one-solve workflow runs to its end
    Then the workflow run ends "failed"
    And the step "solve" failed with "SolveFailedError", with a message that names "infeasible"
    And the step "save" did not run
