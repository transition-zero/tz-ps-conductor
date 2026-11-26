Feature: The built-in derived values
  A built-in such as capacity_factor, market_value or curtailment gives PyPSA's own
  statistic for the components it is given.

  The "three-node" network joins buses "VIC" and "SA" by an extendable link, with a battery
  at "VIC". Over its three snapshots the solve builds 213.4 MW of solar at "SA", nothing at
  "VIC", and keeps the 200 MW of gas at "SA" off. PyPSA's own statistics for that solve give
  solar a capacity factor of 0.4667 and a market value of 21.43, and the 200 MWh an hour
  that the gas at "SA" could have supplied and did not.

  Scenario: The built-ins give PyPSA's own numbers
    Given a project with the "three-node" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name          | expression                               |
      | cf            | capacity_factor(Generator)               |
      | solar_value   | market_value(Generator["sa_solar"])      |
      | gas_curtailed | curtailment(Generator[carrier="gas"])    |
      | curtailed     | sum(curtailment(Generator))              |
    And the modeller works out the run's derived values
    Then "cf" works out to "sa_gas: 0, sa_solar: 0.4666667" over components
    And "solar_value" works out to 21.428571
    And "gas_curtailed" works out to "sa_gas: 200 then 200 then 200, vic_gas: 0 then 0 then 0" over components and time
    And "curtailed" works out to 600
