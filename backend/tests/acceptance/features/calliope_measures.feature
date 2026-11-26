Feature: Calliope's measures and the built-ins it provides
  A Calliope run's measures and built-ins come from Calliope's own solve. Its measures group
  and filter by each component's tech and node. A built-in that needs what Calliope does not
  provide, such as a price, is refused when the derived value is saved.

  # The two-region notebook network holds global "global"; nodes "region1" and "region2";
  # supply tech "ccgt", at region1 as tech node "ccgt@region1"; demand tech
  # "demand_power", at region2 as tech node "demand_power@region2", with a demand of 1000
  # in each of 48 hourly snapshots; and transmission tech "ac" from region1 to region2,
  # which has no tech node, so its measures are on the tech.

  @calliope
  Scenario: A Calliope run's built-ins come from its own solve
    Given a project with the Calliope two-region notebook network
    And the network holds the derived values
      | name                  | expression                          |
      | cf                    | capacity_factor(TechNode[techs="ccgt"]) |
      | total_timestep_weight | total_timestep_weight()             |
      | hours                 | hours()                             |
      | objective             | objective()                         |
    When the modeller solves the network
    Then the run succeeds
    When the modeller works out the run's derived values
    Then "cf" works out, for tech node "ccgt@region1", to the capacity factor Calliope reports for tech "ccgt"
    And "total_timestep_weight" works out to 48
    And "hours" works out to 48
    And "objective" works out to the run's objective

  @calliope
  Scenario: A draft is worked out against a Calliope run, and saved nowhere
    Given a project with the Calliope two-region notebook network
    And the network holds the derived value "kept" of "objective()"
    When the modeller solves the network
    Then the run succeeds
    When the modeller drafts derived values against the run
      | name         | expression               |
      | draft_weight | total_timestep_weight()  |
      | broken       | total_timestep_weight(   |
    Then "draft_weight" works out to 48
    And "broken" cannot be worked out at characters 22 to 22: Expected a value, `over=` or `)`, but found the end.
    When the modeller works out the run's derived values
    Then the derived values worked out are "kept"

  # ac, a transmission tech, holds its measures on its tech, which has no one node.
  @calliope
  Scenario: A Calliope run's measures group and filter by each component's tech and node
    Given a project with the Calliope two-region notebook network
    When the modeller solves the network
    Then the run succeeds
    And the run's withdrawal by techs, in each snapshot, has one group for each of "ac, demand_power"
    And the run's supply at node "region1" by techs has one group for each of "ccgt"
    And the run's supply of the tech nodes by nodes has one group for each of "region1"
    And the run's withdrawal of tech "demand_power" by nodes has one group for each of "region2"

  Scenario Outline: A Calliope network refuses a derived value that needs what Calliope does not provide: <case>
    Given a project with an empty Calliope network
    When the modeller sets the derived values
      | name | expression   |
      | x    | <expression> |
    Then derived value "x" is refused at characters <position> to <end>: <message>

    Examples:
      | case         | expression             | position | end | message                                                    |
      | revenue      | revenue()              | 0        | 9   | Calliope has no prices, so `revenue` isn't available.      |
      | market_value | market_value(TechNode) | 0        | 22  | Calliope has no prices, so `market_value` isn't available. |
      | curtailment  | curtailment()          | 0        | 13  | `curtailment` isn't available on Calliope.                 |
      | a price      | Bus.marginal_price     | 0        | 3   | Calliope has no component type `Bus`.                      |
