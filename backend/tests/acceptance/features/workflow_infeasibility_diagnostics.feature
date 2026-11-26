# Only the library starts a workflow run: the API reads runs and starts none.
@python_only
Feature: An infeasible solve in a workflow keeps its reason and its diagnostic output
  The proving network and the raise-gas workflow are the ones that
  workflow_loops_and_conditions.feature describes. With 30 MW of gas, passes 1 to 4 of the
  raise-gas workflow are infeasible, and pass 5 is feasible. The one-solve workflow loads
  the network, solves it and saves it as a new version. Its solve fails on an infeasible
  network.

  Scenario: Each infeasible pass shows its reason and keeps its diagnostic output
    Given a project with the proving network with 30 MW of gas
    When the modeller runs the raise-gas workflow to its end
    Then the solves of passes 1 to 4 read "infeasible", each with a reason that names "infeasible"
    And the output of the solve of each of passes 1 to 4 is a result that is not feasible, with the same reason and no objective
    And the network in the result of each of passes 1 to 4 has the status "infeasible" and the gas of its pass
    And the log of the solve run of each of passes 1 to 4 holds the solver's output, which names "infeasible"
    And the workflow run ends "succeeded"
    And the solves of passes 1 to 4 still read "infeasible" after the step "save" started

  Scenario: An infeasible solve fails the step and the run when the workflow does not continue
    Given a project with the proving network with 30 MW of gas
    When the modeller runs the one-solve workflow to its end
    Then the workflow run ends "failed"
    And the step "solve" failed with "SolveFailedError", with a message that names "infeasible"
    And the step "save" did not run
