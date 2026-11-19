Feature: Preview what a reference in an expression reads
  While the modeller writes a derived value or a constraint, a preview shows what one
  reference reads on the network: the components it matches, and their first values
  where the mode can read them. A constraint reads inputs only. A derived value also
  reads outputs, from the version that holds the network's results.

  The "two-bus" network holds generators "wind_north" of 20 MW at a marginal cost of 0 and
  "gas_north" of 100 MW at 50 at bus "north", and "gas_south" of 100 MW at 60 at bus
  "south". In each of its two snapshots the wind supplies 20 and the gas at north 20, and
  the gas at south stays off.

  Scenario: A derived value's preview shows the first values of an output
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "Generator[carrier="gas"].p" as a derived value
    Then the preview matches 2 components and shows "gas_north, gas_south"
    And the preview holds "gas_north: 20 then 20, gas_south: 0 then 0" over components and time

  Scenario: A derived value's preview reads its output from the solved version after an edit
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller changes generator "gas_north" to a marginal_cost of 70
    And the modeller previews "Generator[carrier="gas"].p" as a derived value
    Then the preview holds "gas_north: 20 then 20, gas_south: 0 then 0" over components and time

  Scenario: A constraint's preview shows the values of an input
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "Generator.marginal_cost" as a constraint
    Then the preview holds "gas_north: 50 then 50, gas_south: 60 then 60, wind_north: 0 then 0" over components and time

  Scenario: A constraint's preview of a variable shows the components it matches, with no value
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "Generator[bus="north"].p" as a constraint
    Then the preview matches 2 components and shows "gas_north, wind_north"
    And the preview holds no value

  Scenario: A measure's selection previews as the components it matches
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "supply(Generator[carrier="wind"])" as a derived value
    Then the preview matches 1 components and shows "wind_north"
    And the preview holds no value

  Scenario: A preview shows only the first components and snapshots it is asked for
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "Generator.p" as a derived value, showing at most 1
    Then the preview covers the first 1 snapshots of the network
    And the preview matches 3 components and shows "gas_north"
    And the preview holds "gas_north: 20" over components and time

  Scenario: A derived value's preview of an output before any solve holds no value
    Given a project with the "two-bus" network
    When the modeller previews "Generator.p" as a derived value
    Then the preview holds no value

  Scenario Outline: A preview of what its mode refuses answers the refusal: <case>
    Given a project with the "two-bus" network
    When the modeller solves the network
    And the modeller previews "<reference>" as a <mode>
    Then the preview is refused at characters <position> to <end>: <message>

    Examples:
      | case                 | reference          | mode          | position | end | message                                                         |
      | a result             | Bus.marginal_price | constraint    | 4        | 18  | `Bus.marginal_price` is a result, which a constraint can't use. |
      | an unknown attribute | Generator.p_nim    | derived value | 10       | 15  | `Generator.p_nim` is not an attribute.                          |
      | text that is not one | Generator.         | derived value | 10       | 10  | Expected an attribute, but found the end.                       |
