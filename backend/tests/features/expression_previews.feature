# Bound to tests/steps/derived_value_results.py, with wordings from run_measures.py,
# series_patch.py and api_lifecycle.py, and run by tests/test_features.py.
#
# The two-bus network of run_measures.feature, over "t0" and "t1": wind at north runs at
# its 20 MW and the gas at north at 20 MW, and the gas at south stays off.

Feature: Preview what a reference in an expression reads

  Scenario: A derived value's preview shows the first values of an output
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "Generator[carrier=\"gas\"].p" is previewed as a derived value
    Then the API answers 200
    And the preview matches 2 components: "gas_north, gas_south"
    And the preview holds "gas_north: 20 then 20, gas_south: 0 then 0" over "components, time"

  Scenario: A constraint's preview shows the values of an input
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "Generator.marginal_cost" is previewed as a constraint
    Then the API answers 200
    And the preview holds "gas_north: 50 then 50, gas_south: 60 then 60, wind_north: 0 then 0" over "components, time"

  Scenario: A constraint's preview of a variable shows the components it matches, with no value
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "Generator[bus=\"north\"].p" is previewed as a constraint
    Then the API answers 200
    And the preview matches 2 components: "gas_north, wind_north"
    And the preview has no value

  Scenario: A measure's selection previews as the components it matches
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "supply(Generator[carrier=\"wind\"])" is previewed as a derived value
    Then the API answers 200
    And the preview matches 1 components: "wind_north"
    And the preview has no value

  Scenario: A preview shows only the first components and timesteps it is asked for
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "Generator.p" is previewed as a derived value with a limit of 1
    Then the API answers 200
    And the preview names the timesteps "t0"
    And the preview matches 3 components: "gas_north"
    And the preview holds "gas_north: 20" over "components, time"

  Scenario: A derived value's preview of an output before any solve shows no value
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When "Generator.p" is previewed as a derived value
    Then the API answers 200
    And the preview has no value

  Scenario Outline: A preview of what its mode refuses answers the refusal: <case>
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When "<reference>" is previewed as a <mode>
    Then the API answers 200
    And the preview is refused from <position> to <end> with "<message>"

    Examples:
      | case                | reference          | mode          | position | end      | message                                                    |
      | a result            | Bus.marginal_price | constraint    | 4        | 18       | `Bus.marginal_price` is a result, which a constraint can't use. |
      | an unknown attribute | Generator.p_nim   | derived value | 10       | 15       | `Generator.p_nim` is not an attribute.                     |
      | text that is not one | Generator.        | derived value | 10       | 10       | Expected an attribute, but found the end.                  |
      | a window            | sum(Generator.p, over=day) | derived value | 22 | 25     | A window such as `over=day` works only in a constraint.    |
