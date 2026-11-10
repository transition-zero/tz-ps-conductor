# Bound to tests/steps/derived_value_results.py, with wordings from network_derived_values.py
# and api_lifecycle.py, and run by tests/test_features.py.
#
# The three-node network of the PyPSA solver tests (tz_ps_testing.three_node), over "t0",
# "t1" and "t2". The solve builds 213.4 MW of solar at SA and nothing at VIC, and keeps the
# 200 MW of gas at SA off. The expected numbers are PyPSA's own statistics for that solve:
# solar's capacity factor 0.4667 and market value 21.43, and the 200 MWh an hour that gas
# could have supplied and did not.

Feature: The built-in derived values

  Scenario: The built-ins give PyPSA's own numbers on the three-node network
    Given a running API against an empty warehouse
    And a succeeded run of the three-node network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "cf", "expression": "capacity_factor(Generator)"}, {"name": "solar_value", "expression": "market_value(Generator[\"sa_solar\"])"}, {"name": "gas_curtailed", "expression": "curtailment(Generator[carrier=\"gas\"])"}, {"name": "curtailed", "expression": "sum(curtailment(Generator))"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "cf" holds "sa_gas: 0, sa_solar: 0.4666667" over "components"
    And derived value "solar_value" is the number 21.428571
    And derived value "gas_curtailed" holds "sa_gas: 200 then 200 then 200, vic_gas: 0 then 0 then 0" over "components, time"
    And derived value "curtailed" is the number 600
