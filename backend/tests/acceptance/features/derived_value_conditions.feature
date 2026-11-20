Feature: Conditions and run-level functions in derived values
  A condition counts the snapshots it holds for, or keeps the cells it holds for, and a
  run-level function such as objective() reads the whole run.

  The "three-node" network joins buses "VIC" and "SA" by an extendable link, with a battery
  at bus "VIC battery". Its solve prices "SA" at 32.2, 19.3 and 24.3, "VIC" at 32.2, 21.3
  and 24.3, and "VIC battery" at 28.0, 27.0 and 27.0, so no bus is priced above 100 and five
  bus-snapshots are priced above 25. In the "three-node with gas built" network 10 MW of
  the gas at "VIC" is already built, and its solve holds that capacity's fixed cost of 50
  apart from the objective, so the whole objective is 6993.51.

  Scenario: count gives the snapshots a condition holds for
    Given a project with the "three-node" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name     | expression                                                    |
      | dear     | count(Bus.marginal_price > 100)                               |
      | above_25 | count(Bus.marginal_price > 25, over=time)                     |
      | between  | count(Bus.marginal_price > 20 and not Bus.marginal_price >= 30) |
    And the modeller works out the run's derived values
    Then "dear" works out to 0
    And "above_25" works out to "SA: 1, VIC: 1, VIC battery: 3" over components
    And "between" works out to 6

  Scenario: A one-branch where leaves out the cells its condition does not hold for
    Given a project with the "three-node" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name           | expression                                                 |
      | dear_price     | mean(where(Bus.marginal_price > 100, Bus.marginal_price))  |
      | price_above_25 | mean(where(Bus.marginal_price > 25, Bus.marginal_price))   |
      | filled         | sum(where(Bus.marginal_price > 100, Bus.marginal_price, 0)) |
    And the modeller works out the run's derived values
    Then "dear_price" works out to a gap
    And "price_above_25" works out to 29.272311
    And "filled" works out to 0

  Scenario: objective() is the whole objective, the fixed cost included
    Given a project with the "three-node with gas built" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name     | expression                              |
      | total    | objective()                             |
      | per_hour | objective() / total_timestep_weight()   |
    And the modeller works out the run's derived values
    Then the objective is 6943.51
    And "total" works out to 6993.51
    And "per_hour" works out to 2331.17
