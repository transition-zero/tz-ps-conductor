# Bound to tests/steps/run_measures.py and run by tests/test_features.py.
#
# The two-bus network: wind at north supplies 20 MW, the cheaper gas at north the other
# 20 MW, 10 MW of which the link carries to south, where the dearer gas stays off. Over
# two timesteps, gas at north supplies 40 MWh and the wind 40 MWh.

Feature: Query the measures a run computed

  Scenario Outline: A query by carrier and bus sums the component rows on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "supply" is queried by component
    Then the API answers 200
    And the "supply" is in "MWh" over "components, time"
    And generator "gas_north" has a "supply" of 40.0
    When the run's "supply" is queried by "carrier, bus" where "carrier" is "gas"
    Then the API answers 200
    And group "gas, north" has a "supply" of 40.0
    And every "supply" group's "carrier" is "gas"
    And each group's "supply" is the sum of its components' rows

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A branch supplies the bus it delivers into, and withdraws from the one it draws on
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "supply" is queried by "bus" where "component_type" is "Link"
    Then the API answers 200
    And group "south" has a "supply" of 20.0
    And group "north" has a "supply" of 0.0
    When the run's "withdrawal" is queried by "bus" where "component_type" is "Link"
    Then the API answers 200
    And group "north" has a "withdrawal" of 20.0
    And group "south" has a "withdrawal" of 0.0

  Scenario: A unit that did not run supplied nothing, and its group answers zero
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "supply" is queried by "bus" where "carrier" is "gas"
    Then the API answers 200
    And group "south" has a "supply" of 0.0

  Scenario: A query over time answers each group's values per timestep
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "supply" is queried by "carrier" over time
    Then the API answers 200
    And the measures name the timesteps "t0, t1"
    And group "wind" has a "supply" of 20.0 then 20.0

  Scenario: A static measure has no values per timestep
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "installed_capacity" is queried by "carrier" over time
    Then the API answers 200
    And the "installed_capacity" is in "MW" over "components"
    And group "wind" has an "installed_capacity" of 20.0 and no values per timestep

  Scenario: A query naming no measure answers every measure the framework provides
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When every measure of the run is queried
    Then the API answers 200
    And the measures are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"

  Scenario: A PyPSA run's measures are in MW, MWh and currency
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When every measure of the run is queried
    Then the API answers 200
    And the measures are in these units
      | measure            | unit     |
      | optimal_capacity   | MW       |
      | installed_capacity | MW       |
      | optimal_energy_capacity | MWh |
      | installed_energy_capacity | MWh |
      | supply             | MWh      |
      | withdrawal         | MWh      |
      | capex              | currency |
      | opex               | currency |
      | start_up_opex      | currency |
      | shut_down_opex     | currency |
      | revenue            | currency |
      | congestion_rent    | currency |
      | load_weighted_price | currency/MWh |

  Scenario: A measure no framework declares is refused
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the run's "sunshine" is queried by component
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario: The measures of a run that does not exist are not found
    Given a running API against an empty warehouse
    When the measures of run "no-such-run" are queried
    Then the API answers 404
    And the problem is a "run-not-found"

  Scenario Outline: A run's measures stay readable after a save that keeps its results on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the network's current version is remembered
    And the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    And the network is no longer at the version that was remembered
    When the run's "supply" is queried by component
    Then the API answers 200
    And generator "gas_north" has a "supply" of 40.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: The measures and derived values of a run a later run replaced on an unversioned warehouse have expired
    Given a running API against an empty unversioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    And a later succeeded run of "acme"/"baseline"
    When every measure of the run is queried
    Then the API answers 409
    And the problem is a "results-expired"
    When the derived values [{"name": "total", "expression": "sum(Generator.p)"}] are drafted against the run
    Then the API answers 409
    And the problem is a "results-expired"

  Scenario: The measures of a run whose results an unversioned warehouse's later edit dropped have expired
    Given a running API against an empty unversioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And "generators/gas_south" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 65.0}
    And every measure of the run is queried
    Then the API answers 409
    And the problem is a "results-expired"

  Scenario: A run solved before its measures says they are still being computed
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    When every measure of the run is queried
    Then the API answers 200
    And the measures still being computed are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"
    And the "supply" has no rows

  Scenario: A run that holds its measures says none is still being computed
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When every measure of the run is queried
    Then the API answers 200
    And no measure is still being computed

  Scenario: The derived values of a run solved before its measures say which are still being computed
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    When the derived values of the run are calculated
    Then the API answers 200
    And the measures still being computed are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"

  Scenario: A run whose measures could not be worked out says they are unavailable, and why
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that could not work out the run's measures
    When every measure of the run is queried
    Then the API answers 200
    And no measure is still being computed
    And the measures unavailable are "capex, congestion_rent, installed_capacity, installed_energy_capacity, load_weighted_price, opex, optimal_capacity, optimal_energy_capacity, revenue, shut_down_opex, start_up_opex, supply, withdrawal", each for the reason "backfill-failed" saying "the solve process ran out of memory"

  Scenario: A restart tries the measures a backfill could not work out once more
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that could not work out the run's measures
    When the API restarts
    And every measure of the run is queried
    Then the API answers 200
    And no measure is unavailable
    And the measures still being computed are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"

  Scenario: The derived values of a run whose measures could not be worked out say they are unavailable
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that could not work out the run's measures
    When the derived values of the run are calculated
    Then the API answers 200
    And no measure is still being computed
    And the measures unavailable are "capex, congestion_rent, installed_capacity, installed_energy_capacity, load_weighted_price, opex, optimal_capacity, optimal_energy_capacity, revenue, shut_down_opex, start_up_opex, supply, withdrawal", each for the reason "backfill-failed" saying "the solve process ran out of memory"

  Scenario: A measure a backfill adds while the results are read is not reported as done without its rows
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that works out the run's measures while the results are read
    When every measure of the run is queried
    Then the API answers 200
    And the measures still being computed are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"

  Scenario: A measure a backfill adds while the derived values are calculated is not reported as done
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that works out the run's measures while the results are read
    When the derived values of the run are calculated
    Then the API answers 200
    And the measures still being computed are "optimal_capacity, installed_capacity, optimal_energy_capacity, installed_energy_capacity, supply, withdrawal, capex, opex, start_up_opex, shut_down_opex, revenue, congestion_rent, load_weighted_price"

  Scenario: A measure whose failure is recorded while the status is read is in one list only
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline" solved before measures
    And a backfill that could not work out the run's measures
    And the measure failures appear only after the first read of them
    When every measure of the run is queried
    Then the API answers 200
    And no measure is both still being computed and unavailable
