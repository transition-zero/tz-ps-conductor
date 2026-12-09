# Bound to tests/steps/workflow_branches.py and run by tests/test_features.py.
#
# The proving network is the one that workflow_single_solve.feature uses: a flat load of
# 60 MW with a peak of 100 MW at hour 18, and one gas generator at 50 EUR/MWh. The sweep
# runs one branch for each gas capacity. The peak is 100 MW, so the branch of 90 MW cannot
# meet it and its solve is infeasible, and the three capacities above 100 MW are feasible.

Feature: A workflow that sweeps a capacity over branches, and collects a report

  Scenario: The branches run, and the report holds one row for each
    Given the proving network with 110 MW of gas
    When the gas sweep of 90, 110, 130 and 150 MW runs to its end
    Then the workflow run ends "partially_succeeded"
    And the branches of the run read
      | branch  | gas_mw | status    |
      | sweep/1 | 90.0   | failed    |
      | sweep/2 | 110.0  | succeeded |
      | sweep/3 | 130.0  | succeeded |
      | sweep/4 | 150.0  | succeeded |
    And the branch "sweep/1" failed because its solve was infeasible

  Scenario: The report keeps a row for the branch that failed, with no value
    Given the proving network with 110 MW of gas
    When the gas sweep of 90, 110, 130 and 150 MW runs to its end
    Then the report of "table" holds 4 rows
    And the report row "sweep/1" holds the status "failed" and no value
    And the report row "sweep/2" holds the cost 74000.0 EUR

  Scenario: The report of the run reads back over the HTTP API
    Given a running API against an empty warehouse
    And the proving network with 110 MW of gas
    When the gas sweep of 90, 110, 130 and 150 MW runs to its end
    And the report of "table" of that run is read over the API
    Then the API answers 200
    And the report is served as application/json
    And the report over the API holds 4 rows, and the row "sweep/1" holds no value
