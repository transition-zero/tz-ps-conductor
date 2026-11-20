Feature: Work out a network's derived values from a solve's results
  A derived value works out to one number, a value at each snapshot, a value for each
  component, or both, as its expression gives. A run works out the network's current
  derived values, so a formula edited after the solve shows on the run.

  The "two-bus" network holds generators "wind_north" of 20 MW and the cheaper "gas_north"
  of 100 MW at bus "north", the dearer "gas_south" of 100 MW at bus "south", a load at each
  bus, and link "north_south" of 100 MW from bus "north" to bus "south". In each of its two
  snapshots the wind supplies 20 and the gas at north 20, the gas at south stays off, and
  each bus is priced at the gas at north's 50.

  Scenario: A capacity factor comes back for each component, in its unit
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name | expression                                       | unit |
      | cf   | mean(Generator.p, over=time) / Generator.p_nom   | p.u. |
    And the modeller works out the run's derived values
    Then "cf" works out to "gas_north: 0.2, gas_south: 0, wind_north: 1" over components
    And "cf" works out in "p.u."

  Scenario: A derived value takes the shape its expression gives
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name      | expression                             |
      | total     | sum(Generator.p)                       |
      | hourly    | sum(Generator.p, over=components)      |
      | dispatch  | Generator[carrier="gas"].p             |
      | gas_north | Generator["gas_north"].p               |
    And the modeller works out the run's derived values
    Then the derived values worked out cover each snapshot of the network
    And "total" works out to 80
    And "hourly" works out to 40 then 40 over time
    And "dispatch" works out to "gas_north: 20 then 20, gas_south: 0 then 0" over components and time
    And "gas_north" works out to 20 then 20 over time

  Scenario: A derived value reads a measure, and a reference one step away
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name         | expression                                                                                                     |
      | wind_revenue | sum(supply(Generator[carrier="wind"]) * Generator.bus.marginal_price)                                          |
      | wind_value   | sum(supply(Generator[carrier="wind"]) * Generator.bus.marginal_price) / sum(supply(Generator[carrier="wind"])) |
    And the modeller works out the run's derived values
    Then "wind_revenue" works out to 2000
    And "wind_value" works out to 50

  Scenario: A division by zero is a problem of that derived value only
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name   | expression                                    |
      | per_mw | Generator.p_nom / mean(Generator.p, over=time) |
      | total  | sum(Generator.p)                              |
    And the modeller works out the run's derived values
    Then "per_mw" cannot be worked out at characters 16 to 17: This divides by zero.
    And "total" works out to 80

  Scenario: A run works out the network's derived values as they are now
    Given a project with the "two-bus" network
    When the modeller sets the derived values
      | name  | expression       |
      | total | sum(Generator.p) |
    And the modeller solves the network
    And the modeller adds generator "coal" on bus "north" with a p_nom of 10
    And the modeller sets the derived values
      | name | expression                        |
      | wind | sum(Generator[carrier="wind"].p) |
    And the modeller works out the run's derived values
    Then the derived values worked out are "wind"
    And "wind" works out to 40

  Scenario: A derived value naming a component the run's version lacks is a gap
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller adds generator "coal" on bus "north" with a p_nom of 10
    And the modeller sets the derived values
      | name  | expression                |
      | coal  | Generator["coal"].p_nom   |
      | total | sum(Generator.p)          |
    And the modeller works out the run's derived values
    Then "coal" works out to a gap
    And "total" works out to 80

  Scenario: The network's results work out the derived values of the version that holds them
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name  | expression       |
      | total | sum(Generator.p) |
    And the modeller works out the derived values of the network's results
    Then the derived values worked out are of the network's current version
    And "total" works out to 80

  Scenario: A network that was never solved has no derived values to work out
    Given a project with the "two-bus" network
    When the modeller works out the derived values of the network's results
    Then the derived values cannot be worked out because the network holds no results

  Scenario: A total that sums opposite infinities is not a number, and costs no other value
    Given a project with the "two-bus" network
    When the modeller adds generator "swing" on bus "north" with a p_nom of 1
    And the modeller changes the p_nom_max of generator "swing" to "Infinity"
    And the modeller changes the series, setting the p_max_pu of generator "swing" to 1, 0
    And the modeller solves the network
    And the modeller sets the derived values
      | name  | expression                                                              |
      | swing | Generator["swing"].p_nom_max * (Generator["swing"].p_max_pu - 0.5)      |
      | total | sum(Generator.p)                                                        |
    And the modeller works out the run's derived values
    Then "swing" works out to a total that is not a number
    And "total" works out to 80

  Scenario: Components of different types that share a name are counted apart
    Given a project with the "two-bus" network
    When the modeller adds generator "north_south" on bus "north" with a p_nom of 7
    And the modeller solves the network
    And the modeller sets the derived values
      | name     | expression              |
      | capacity | sum(optimal_capacity()) |
    And the modeller works out the run's derived values
    Then "capacity" works out to 327

  Scenario: A draft is worked out against the run, and saved nowhere
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller sets the derived values
      | name  | expression       |
      | total | sum(Generator.p) |
    And the modeller drafts derived values against the run
      | name  | expression                 | unit |
      | draft | Generator[carrier="wind"].p | MWh  |
    Then the derived values worked out are "draft"
    And "draft" works out in "MWh"
    And "draft" works out to "wind_north: 20 then 20" over components and time
    And the network holds the derived values
      | name  | expression       |
      | total | sum(Generator.p) |

  Scenario Outline: A draft Composer cannot work out answers its problem, as a check does: <case>
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller drafts derived values against the run
      | name  | expression   |
      | draft | <expression> |
    Then "draft" cannot be worked out at characters <position> to <end>: <message>
    When the modeller checks the derived values
      | name  | expression   |
      | draft | <expression> |
    Then the check finds derived value "draft" wrong at characters <position> to <end>: <message>

    Examples:
      | case                      | expression            | position | end | message                                                                    |
      | a comparison              | sum(Generator.p) <= 5 | 17       | 19  | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | a condition outside count | sum(Generator.p > 1)  | 4        | 19  | A condition can be used only inside `count`, `mean` or `where`.            |
