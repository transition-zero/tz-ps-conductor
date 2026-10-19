# Bound to steps in component_references.py, component_updates.py, component_batches.py and
# network_file_uploads.py, and run by tests/test_features.py.
#
# A capacity, or a bound on one, below zero is saved, as PyPSA allows, and reported as a
# warning.

Feature: Negative capacities on write and import

  Scenario Outline: A create setting <attribute> below zero is saved, with a warning naming the value
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "<type>", "name": "x", "bus": "b", "<attribute>": -900.0} is sent to "<segment>" of "acme"/"baseline"
    Then the API answers 201
    And the write warns "negative-capacity" at "<type>.x.<attribute>"
    And the write's warning names "-900.0 is below zero"

    Examples:
      | type      | segment    | attribute |
      | Generator | generators | p_nom     |
      | Generator | generators | p_nom_min |
      | Generator | generators | p_nom_max |
      | Generator | generators | p_nom_set |
      | Store     | stores     | e_nom     |
      | Store     | stores     | e_nom_mod |

  Scenario: A Carrier setting max_growth below zero is saved, with a warning naming the value
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind", "max_growth": -900.0} is sent to "carriers" of "acme"/"baseline"
    Then the API answers 201
    And the write warns "negative-capacity" at "Carrier.wind.max_growth"
    And the write's warning names "-900.0 is below zero"

  Scenario: A patch setting a capacity below zero is saved, with a warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -5.0}
    Then the API answers 200
    And the write warns "negative-capacity" at "Generator.gas.p_nom"

  Scenario: A capacity of zero is saved with no warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": 0.0}
    Then the API answers 200
    And the write answers no warnings

  Scenario: A negative attribute that is not a capacity is saved with no warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": -5.0}
    Then the API answers 200
    And the write answers no warnings

  Scenario: A write that leaves a component alone does not repeat its warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -5.0}
    And {"component_type": "Carrier", "name": "wind"} is sent to "carriers" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A patch that changes nothing does not repeat the warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -5.0}
    And "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -5.0}
    Then the API answers 200
    And the write answers no warnings

  Scenario: A batch update that changes nothing does not repeat the warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -5.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": -5.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write answers no warnings

  Scenario: The warning names the value as saved, at full precision
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": -900.0001}
    Then the API answers 200
    And the write's warning names "-900.0001"

  Scenario: A batch warns for each component it leaves with a negative capacity
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "p_nom": -1.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write warns "negative-capacity" at "Generator.g.p_nom"

  Scenario: A file holding a negative capacity imports with a warning naming it
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "negative-capacity.nc" is uploaded to project "acme" as network "iberia" on framework "pypsa"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "negative-capacity.nc"
    And the import's only warning is located at "Generator.g0.p_nom" and names "-900.0 is below zero"
    And generator "g0" of network "iberia" of "acme" holds no "p_max_pu" and p_nom -900
