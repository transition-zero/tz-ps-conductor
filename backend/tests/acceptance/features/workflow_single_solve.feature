# Only the library starts a workflow run: the API reads runs and starts none.
@python_only
Feature: Running a workflow with one load, one solve and one save
  The proving network has one bus, 24 hours, a load of 60 MW that peaks at 100 MW in hour
  18, and one gas generator "gas" at 50 EUR/MWh. The one-solve workflow loads the network,
  solves it and saves the solved network as a new version. With 110 MW of gas the solve is
  feasible. The network uses 1480 MWh in a day, so the objective is 74000 EUR.

  Scenario: A workflow with one load, one solve and one save runs
    Given a project with the proving network with 110 MW of gas
    When the modeller runs the one-solve workflow to its end
    Then the workflow run ends "succeeded"
    And the steps of the run are "load", "solve" and "save"
    And each step of the run reads "succeeded"
    And the objective of the step "solve" is 74000 EUR
    And the current version of the network has the status "succeeded" and an objective of 74000 EUR
    And the run's step "save" wrote the current version of the network
