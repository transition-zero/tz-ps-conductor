# Bound to tests/steps/workflow_calculate.py, with wordings from workflow_constraints.py and
# workflow_runs.py, and run by tests/test_features.py.
#
# The wind network of workflow_custom_constraints.feature. With the custom constraint
# "gas-cap" at 1800 MWh of gas, its solve builds 50 MW of wind, and the gas gives 1800 MWh of
# the 2400 MWh that the load takes. The run page reads a run's measures from the version that
# the run wrote.

Feature: The calculate step of a workflow

  Scenario Outline: A calculate step gives the number that the derived value gives on the network that the run saved
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the calculation workflow runs to its end, which solves the wind network, calculates '<expression>' and saves the solved network
    Then the workflow run ends "succeeded"
    And the step "calculate" gives <number>
    And the step "calculate" gives what the derived value '<expression>' gives on the saved version of the wind network

    Examples:
      | expression                                        | number |
      | sum(Generator[carrier="wind"].p_nom)              | 50     |
      | sum(Generator[carrier="gas"].p) / sum(Load.p_set) | 0.75   |

  Scenario: A calculate step whose expression gives no value fails the run, and names the expression
    Given the wind network with no custom constraint
    When the calculation workflow runs to its end, which solves the wind network, calculates 'Generator["coal"].p_nom' and saves the solved network
    Then the workflow run ends "failed"
    And the step "calculate" failed with "ExpressionGapError", with a message that names "coal"
    And the step "save" did not run

  Scenario: A calculate step reads a measure of the solve before it
    Given the wind network with no custom constraint
    When the calculation workflow runs to its end, which solves the wind network, calculates 'sum(supply(Generator))' and saves the solved network
    Then the workflow run ends "succeeded"
    And the step "calculate" gives 2400

  Scenario: A calculate step gives the number that the run page gives for a measure of the same network solved as a run
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the calculation workflow runs to its end, which solves the wind network, calculates 'sum(supply(Generator[carrier="wind"]))' and saves the solved network
    And the wind network is solved outside a workflow
    Then the workflow run ends "succeeded"
    And the step "calculate" gives 600
    And the step "calculate" gives what the derived value 'sum(supply(Generator[carrier="wind"]))' gives on the version that the solve outside a workflow wrote
