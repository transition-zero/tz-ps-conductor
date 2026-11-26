# Only the library starts a workflow run: the API reads runs and starts none.
@python_only
Feature: Custom constraints in a workflow
  The wind network is one bus with a flat load of 100 MW for 24 hours, a gas generator of
  150 MW at 60 EUR/MWh, and wind that the solve can build at 1000 EUR/MW. The wind profile
  is above zero in each hour and gives 12 MWh for each MW built. A MW of wind saves 720 EUR
  of gas, so with no cap the gas meets the whole load, 2400 MWh. A cap of 1800 MWh of gas
  builds 50 MW of wind, and a cap of 900 MWh builds 125 MW. The one-solve workflow loads
  the network, solves it and saves the solved network as a new version.

  Scenario: A workflow solve applies the custom constraint of its network, as a network solve does
    Given a project with the wind network
    And the network holds the constraints
      | name    | expression                              |
      | gas-cap | sum(Generator[carrier="gas"].p) <= 1800 |
    When the modeller runs the one-solve workflow to its end
    And the modeller solves the network
    Then the workflow run ends "succeeded"
    And the run succeeds
    And the solve of the step "solve" gives the objective, the wind capacity and the hourly gas dispatch of the network's current version
    And the solve of the step "solve" gives 1800 MWh of gas

  Scenario: A workflow adds a custom constraint and halves its bound, and its solve applies the halved bound
    Given a project with the wind network
    When the modeller runs the cap-gas workflow to its end, which adds "gas-cap" with a bound of 1800 and scales the bound by 0.5
    Then the workflow run ends "succeeded"
    And the network holds the constraints
      | name    | expression                             |
      | gas-cap | sum(Generator[carrier="gas"].p) <= 900 |
    And the current version of the network gives 900 MWh of gas

  Scenario: A workflow removes a custom constraint, and its solve runs without it
    Given a project with the wind network
    And the network holds the constraints
      | name    | expression                              |
      | gas-cap | sum(Generator[carrier="gas"].p) <= 1800 |
    When the modeller runs the uncap workflow to its end, which removes "gas-cap"
    Then the workflow run ends "succeeded"
    And the network holds no custom constraints
    And the current version of the network gives 2400 MWh of gas

  Scenario: A constraint step fails the run when the network does not hold the constraint that it names
    Given a project with the wind network
    And the network holds the constraints
      | name    | expression                              |
      | gas-cap | sum(Generator[carrier="gas"].p) <= 1800 |
    When the modeller runs the uncap workflow to its end, which removes "coal-cap"
    Then the workflow run ends "failed"
    And the step "uncap" failed with "ConstraintNotFoundError", with a message that names "coal-cap"
    And the step "solve" did not run
