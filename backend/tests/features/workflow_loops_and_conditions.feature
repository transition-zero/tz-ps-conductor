# Bound to tests/steps/workflow_runs.py and run by tests/test_features.py.
#
# The proving network is "short-of-supply" in project "Demo": one bus, 24 hours, a load of
# 60 MW that peaks at 100 MW in hour 18, and one gas generator "gas" at 50 EUR/MWh. With
# 30 MW of gas the first solve is infeasible.
#
# The raise-gas workflow is the design's sample. It loads the network, checks that it has
# the generator "gas", and then solves in the loop "raise-loop". After each infeasible
# solve it adds step_mw (20) to the gas. It stops at the first feasible solve, or at the
# pass limit max_passes (10), and saves the feasible network as a new version.
#
# The raise-each workflow loads the network and lists the amounts 20, 20, 40 and 20 MW. Then
# it runs the loop over a list "raise-each", one pass for each amount. Each pass solves the
# network of the pass before it, and adds its amount to the gas.
#
# The price-check workflow sets the gas price to the variable gas_price. If gas_price is
# more than 50, the condition "if-expensive" sets it to 50 again. Then it solves. The
# network uses 1480 MWh in a day, so the objective is 1480 times the price that the solve
# reads.

Feature: Running a workflow with a loop or a condition

  Scenario: The passes are infeasible at 30, 50, 70 and 90 MW, then feasible at 110 MW
    Given the proving network with 30 MW of gas
    When the raise-gas workflow runs to its end
    Then the workflow run ends "succeeded"
    And the solves of the passes read "infeasible" at 30, 50, 70 and 90 MW of gas, then "succeeded" at 110 MW
    And the current version of the proving network has 110 MW of gas, and the run's step "save" wrote it

  Scenario: With a pass limit of 3, the loop ends as completed, not converged, and keeps its last pass
    Given the proving network with 30 MW of gas
    When the raise-gas workflow runs to its end with a pass limit of 3
    Then the workflow run ends "not_converged"
    And the step "raise-loop" reads "not_converged"
    And the last pass is pass 3, whose solve reads "infeasible" at 70 MW of gas
    And the step "save" did not run
    And the proving network has one version only

  Scenario: Each pass of a loop over a list reads its item and the network of the pass before it
    Given the proving network with 30 MW of gas
    When the raise-each workflow runs to its end
    Then the workflow run ends "succeeded"
    And the step "raise-each" reads "succeeded"
    And the solves of the passes of "raise-each" read 30, 50, 70 and 110 MW of gas
    And the passes of "raise-each" have these rows
      | pass | status     | item |
      | 1    | infeasible | 20.0 |
      | 2    | infeasible | 20.0 |
      | 3    | infeasible | 40.0 |
      | 4    | succeeded  | 20.0 |
    And the status of each pass of the run is the status of its row

  Scenario: A network with no gas generator fails at the check, before the first solve
    Given the proving network with 30 MW of gas in a generator called "coal"
    When the raise-gas workflow runs to its end
    Then the workflow run ends "failed"
    And the step "check-gas" failed with "CheckFailedError"
    And the steps of the run are "load" and "check-gas"

  Scenario Outline: A condition runs one branch and skips the other
    Given the proving network with 110 MW of gas
    When the price-check workflow runs to its end with a gas price of <price>
    Then the workflow run ends "succeeded"
    And the steps of the run are <steps>
    And the objective of the step "solve" is <objective> EUR

    Examples:
      | price | steps                                       | objective |
      | 80.0  | "load", "set-price", "cap-gas" and "solve"  | 74000.0   |
      | 40.0  | "load", "set-price" and "solve"             | 59200.0   |
