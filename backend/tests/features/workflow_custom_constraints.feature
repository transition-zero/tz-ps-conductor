# Bound to tests/steps/workflow_constraints.py, with wordings from workflow_runs.py, and run by
# tests/test_features.py.
#
# The wind network is one bus with a flat load of 100 MW for 24 hours, a gas generator of
# 150 MW at 60 EUR/MWh, and wind that the solve can build at 1000 EUR/MW. The wind profile is
# above zero in each hour and gives 12 MWh for each MW built. A MW of wind saves 720 EUR of
# gas, so with no cap the gas meets the whole load, 2400 MWh. A cap of 1800 MWh of gas builds
# 50 MW of wind, and a cap of 900 MWh builds 125 MW.

Feature: Custom constraints in a workflow

  Scenario: A workflow solve applies the custom constraint of its network, as a network solve does
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the one-solve workflow solves the wind network to its end
    And the wind network is solved outside a workflow
    Then the workflow run ends "succeeded"
    And the solve of the workflow gives the objective, the wind capacity and the hourly gas dispatch of the solve outside it
    And the solve of the workflow gives 1800 MWh of gas

  Scenario: A workflow adds a custom constraint and halves its bound, and its solve applies the halved bound
    Given the wind network with no custom constraint
    When the cap-gas workflow runs to its end, which adds "gas-cap" with a bound of 1800 and scales the bound by 0.5
    Then the workflow run ends "succeeded"
    And the saved version of the wind network holds the custom constraint "gas-cap" with a bound of 900, as written
    And the saved version of the wind network has 900 MWh of gas

  Scenario: A workflow removes a custom constraint, and its solve runs without it
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the uncap workflow runs to its end, which removes "gas-cap"
    Then the workflow run ends "succeeded"
    And the saved version of the wind network holds no custom constraint
    And the saved version of the wind network has 2400 MWh of gas

  Scenario: A constraint step fails the run when the network does not hold the constraint that it names
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the uncap workflow runs to its end, which removes "coal-cap"
    Then the workflow run ends "failed"
    And the step "uncap" failed with "ConstraintNotFoundError", with a message that names "coal-cap"
    And the step "solve" did not run
