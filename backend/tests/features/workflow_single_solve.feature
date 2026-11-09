# Bound to tests/steps/workflow_runs.py and run by tests/test_features.py.
#
# The proving network and the one-solve workflow are the ones that
# workflow_infeasibility_diagnostics.feature describes. With 110 MW of gas the solve is
# feasible, and the objective is 1480 MWh at 50 EUR/MWh.

Feature: A workflow with one load, one solve and one save

  Scenario: A workflow with one load, one solve and one save runs
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    Then the workflow run ends "succeeded"
    And the steps of the run are "load", "solve" and "save"
    And each step of the run reads "succeeded"
    And the objective of the step "solve" is 74000.0 EUR
    And the current version of the proving network has the status "succeeded" and an objective of 74000.0 EUR, and the run's step "save" wrote it
