# Bound to tests/steps/derived_value_check.py, with wordings from series_patch.py,
# network_constraints.py and api_lifecycle.py, and run by tests/test_features.py.
#
# The network is the dispatch network of series_patch.feature over "t0" and "t1": bus
# "zone_1", generator "gas" and load "demand", on PyPSA.

Feature: Checking a network's derived values as they are typed

  Scenario: A derived values check reports what a save would refuse, with its position, and writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the derived values [{"name": "fine", "expression": "sum(supply(Generator))"}, {"name": "shape", "expression": "supply(Generator.p)"}] are checked against the network
    Then the API answers 200
    And the derived values check reports
      """
      {
        "derived_values": [
          {"name": "fine", "problems": [], "unit": "MWh"},
          {
            "name": "shape",
            "problems": [
              {"severity": "error", "message": "`supply` takes components, or nothing for all of them.", "position": 0, "end": 19}
            ],
            "unit": null
          }
        ]
      }
      """
    And the network is still at the version that was remembered

  Scenario Outline: A derived values check refuses what a save refuses, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values [{"name": "broken", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the derived values check refuses "<message>" from <position> to <end>

    Examples:
      | case                      | expression             | position | end      | message                                                         |
      | a comparison              | sum(Generator.p) <= 5  | 17       | 19       | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | a condition outside count | sum(Generator.p > 1)   | 4        | 19       | A condition can be used only inside `count`, `mean` or `where`. |
      | where with no value       | where(Generator.p > 1) | 0        | 22       | `where` takes a condition and one or two values.                |

  Scenario: A filter that matches nothing is a warning on a derived values check
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values [{"name": "solar", "expression": "sum(Generator[carrier=\"solar\"].p)"}] are checked against the network
    Then the API answers 200
    And the derived values check warns "No Generator matches all of these filters." from 4 to 32

  Scenario: A derived values check of an empty list finds nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values [] are checked against the network
    Then the API answers 200
    And the derived values check reports
      """
      {"derived_values": []}
      """

  Scenario: A derived values check of a list holding a name twice is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values [{"name": "out", "expression": "sum(Generator.p)"}, {"name": "OUT", "expression": "capex()"}] are checked against the network
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario: A derived values check on a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the derived values [] are checked against network "ghost" of "acme"
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario: A derived values check accepts an input held only as a series, as a save does
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 10.0 then 20.0 is uploaded for generator "gas"
    And the derived values [{"name": "set", "expression": "sum(Generator.p_set)"}] are checked against the network
    Then the API answers 200
    And the derived values check reports
      """
      {"derived_values": [{"name": "set", "problems": [], "unit": null}]}
      """
    When the derived values of the network are replaced with [{"name": "set", "expression": "sum(Generator.p_set)"}]
    Then the API answers 200
