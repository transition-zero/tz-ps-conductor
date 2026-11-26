# Only the library starts a workflow run: the API reads runs and starts none.
@python_only
Feature: Running a workflow with a loop or a condition
  The proving network has one bus, 24 hours, a load of 60 MW that peaks at 100 MW in hour
  18, and one gas generator "gas" at 50 EUR/MWh. With 30 MW of gas the first solve is
  infeasible.

  The raise-gas workflow loads the network, checks that it has the generator "gas", and
  then solves in the loop "raise-loop". After each infeasible solve it adds 20 MW to the
  gas. It stops at the first feasible solve, or at its pass limit, 10 unless the modeller
  names another, and saves the feasible network as a new version.

  The price-check workflow sets the gas price to the price the modeller names. If that
  price is more than 50 EUR/MWh, the condition "if-expensive" sets it to 50 again. Then it
  solves. The network uses 1480 MWh in a day, so the objective is 1480 times the price that
  the solve reads.

  Scenario: The passes are infeasible at 30, 50, 70 and 90 MW, then feasible at 110 MW
    Given a project with the proving network with 30 MW of gas
    When the modeller runs the raise-gas workflow to its end
    Then the workflow run ends "succeeded"
    And the solves of the passes read
      | pass | gas | status     |
      | 1    | 30  | infeasible |
      | 2    | 50  | infeasible |
      | 3    | 70  | infeasible |
      | 4    | 90  | infeasible |
      | 5    | 110 | succeeded  |
    And the current version of the network has 110 MW of gas
    And the run's step "save" wrote the current version of the network

  Scenario: With a pass limit of 3, the loop ends as completed, not converged, and keeps its last pass
    Given a project with the proving network with 30 MW of gas
    When the modeller runs the raise-gas workflow to its end with a pass limit of 3
    Then the workflow run ends "not_converged"
    And the step "raise-loop" reads "not_converged"
    And the last pass is pass 3, whose solve reads "infeasible" at 70 MW of gas
    And the step "save" did not run
    And the network has one version only

  Scenario: A network with no gas generator fails at the check, before the first solve
    Given a project with the proving network with 30 MW of gas in a generator called "coal"
    When the modeller runs the raise-gas workflow to its end
    Then the workflow run ends "failed"
    And the step "check-gas" failed with "CheckFailedError"
    And the steps of the run are "load" and "check-gas"

  Scenario Outline: A condition runs one branch and skips the other
    Given a project with the proving network with 110 MW of gas
    When the modeller runs the price-check workflow to its end with a gas price of <price>
    Then the workflow run ends "succeeded"
    And the steps of the run are <steps>
    And the objective of the step "solve" is <objective> EUR

    Examples:
      | price | steps                                       | objective |
      | 80    | "load", "set-price", "cap-gas" and "solve"  | 74000     |
      | 40    | "load", "set-price" and "solve"             | 59200     |
