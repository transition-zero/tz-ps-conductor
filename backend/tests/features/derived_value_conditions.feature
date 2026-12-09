# Bound to tests/steps/derived_value_results.py, with wordings from network_derived_values.py
# and api_lifecycle.py, and run by tests/test_features.py.
#
# The three-node network of the PyPSA solver tests (tz_ps_testing.three_node), over "t0",
# "t1" and "t2". Its solve prices SA at 32.2, 19.3 and 24.3, VIC at 32.2, 21.3 and 24.3,
# and VIC battery at 28.0, 27.0 and 27.0, so no bus is priced above 100 and five bus-hours
# are priced above 25. With 10 MW of gas at VIC already built, PyPSA's objective constant
# is that capacity at its capital cost of 5, 50, and the total objective is 6993.51.

Feature: Conditions and run-level functions in derived values

  Scenario: count gives the hours a condition holds for
    Given a running API against an empty warehouse
    And a succeeded run of the three-node network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "dear", "expression": "count(Bus.marginal_price > 100)"}, {"name": "above_25", "expression": "count(Bus.marginal_price > 25, over=time)"}, {"name": "between", "expression": "count(Bus.marginal_price > 20 and not Bus.marginal_price >= 30)"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "dear" is the number 0
    And derived value "above_25" holds "SA: 1, VIC: 1, VIC battery: 3" over "components"
    And derived value "between" is the number 6

  Scenario: A one-branch where leaves out the cells its condition does not hold for
    Given a running API against an empty warehouse
    And a succeeded run of the three-node network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "dear_price", "expression": "mean(where(Bus.marginal_price > 100, Bus.marginal_price))"}, {"name": "price_above_25", "expression": "mean(where(Bus.marginal_price > 25, Bus.marginal_price))"}, {"name": "filled", "expression": "sum(where(Bus.marginal_price > 100, Bus.marginal_price, 0))"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "dear_price" is a gap
    And derived value "price_above_25" is the number 29.272311
    And derived value "filled" is the number 0

  Scenario: objective() is the total objective, the objective constant included
    Given a running API against an empty warehouse
    And a succeeded run of the three-node network in "acme"/"baseline" with 10 MW of gas at VIC already built, with the objective constant held apart
    When the derived values of the network are replaced with [{"name": "total", "expression": "objective()"}, {"name": "per_hour", "expression": "objective() / total_timestep_weight()"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And the run reports an objective of 6993.51
    And derived value "total" is the number 6993.51
    And derived value "per_hour" is the number 2331.17
