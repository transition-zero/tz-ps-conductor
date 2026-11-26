# Bound to tests/steps/draft_expression_checks.py, with wordings from
# pypsa_constraint_check.py, derived_value_results.py, component_items.py,
# network_versions.py, series_patch.py and api_lifecycle.py, and run by
# tests/test_features.py.
#
# A draft is a batch's operations and the version they were made on. `constraints:check`
# and `expressions:preview` given one answer for those operations applied to that version,
# and write nothing. The network is the dispatch network of series_patch.feature: bus
# "zone_1", load "demand" and generator "gas", over the two timesteps "t0" and "t1".
#
# An outline's step holds no `<=`: pytest-bdd would read it as the start of a placeholder.

Feature: Check and preview an expression against a draft

  Scenario: The check against a draft knows a component the draft adds
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And the constraints [{"name": "wind_cap", "expression": "sum(Generator[carrier=\"wind\"].p_nom) <= 80"}] are checked against the network
    Then the API answers 200
    And the response is served as application/json
    And the check warns "No Generator matches all of these filters." from 4 to 35
    When the constraints [{"name": "wind_cap", "expression": "sum(Generator[carrier=\"wind\"].p_nom) <= 80"}] are checked against the draft [{"op": "create", "type": "carriers", "name": "wind"}, {"op": "create", "type": "generators", "name": "wind", "body": {"bus": "zone_1", "carrier": "wind", "p_nom": 50.0}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the check finds no problem and counts 0 variables and 1 constants

  Scenario: A check against a draft writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And the network's current version is remembered
    And the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}] are checked against the draft [{"op": "delete", "type": "generators", "name": "gas"}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the network is still at the version that was remembered
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A check against a draft reads the version the draft was made on
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And {"operations": [{"op": "delete", "type": "generators", "name": "gas"}, {"op": "delete", "type": "loads", "name": "demand"}]} is sent as a batch to "acme"/"baseline"
    And the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}] are checked against the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the check finds no problem and counts 0 variables and 1 constants

  Scenario Outline: A draft whose operations no longer apply is refused as its batch would be: <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And the constraints [{"name": "floor", "expression": "sum(Generator.p_nom) >= 0"}] are checked against the draft <operations> on version "base"
    Then the API answers <status>
    And the response is served as application/problem+json
    And the problem is a "<slug>"
    And the refusal locates "<location>"

    Examples:
      | case                     | operations                                                                     | status | slug                | location           |
      | a component it lacks     | [{"op": "update", "type": "generators", "name": "ghost", "body": {}}]          | 404    | component-not-found | operations[0].name |
      | a component it holds     | [{"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_1"}}] | 409 | component-exists    | operations[0].name |
      | a bus it lacks           | [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}] | 422 | invalid-network-values | operations[0].bus |

  # A derived value that reads a generator's carrier is refused while the generator names
  # no carrier.
  Scenario: A draft that leaves a saved derived value naming nothing is refused for a check as its save is
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}]} is sent as a batch to "acme"/"baseline"
    And the derived values of the network are replaced with [{"name": "co2", "expression": "sum(Generator[\"gas\"].carrier.co2_emissions)"}]
    Then the API answers 200
    And the response is served as application/json
    When the current version of network "baseline" of "acme" is remembered as "base"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-derived-values"
    When the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) >= 0"}] are checked against the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}] on version "base"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-derived-values"

  Scenario: A draft that leaves a saved derived value naming nothing is refused for a preview as its save is
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}]} is sent as a batch to "acme"/"baseline"
    And the derived values of the network are replaced with [{"name": "co2", "expression": "sum(Generator[\"gas\"].carrier.co2_emissions)"}]
    And the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.p_nom" is previewed as a constraint in the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}] on version "base"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-derived-values"

  # A draft carries no constraints, and its save sends the panel's, so the saved ones are
  # not checked against it.
  Scenario: A draft that leaves a saved constraint naming nothing is previewed, though its save without constraints is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    And the current version of network "baseline" of "acme" is remembered as "base"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    When "Generator.p_nom" is previewed as a constraint in the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview matches 1 components: "gas"
    When the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) >= 0"}] are checked against the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the check finds no problem

  Scenario: A draft names a stored version, never the latest
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}] are checked against the draft [] on the version id "@latest"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
    And the refusal locates "body.draft.version_id"

  Scenario: A draft on a version the network does not hold is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}] are checked against the draft [] on the version id "0000000000000000000000000000000000000000"
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "version-not-found"

  Scenario: A preview against a draft matches a component the draft adds
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.marginal_cost" is previewed as a constraint in the draft [{"op": "create", "type": "generators", "name": "wind", "body": {"bus": "zone_1", "marginal_cost": 5.0}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview matches 2 components: "gas, wind"
    And the preview holds "gas: 50 then 50, wind: 5 then 5" over "components, time"

  Scenario: A preview against a draft reads the saved series of a component the draft renames
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_max_pu of 0.25 then 0.75 is uploaded for generator "gas"
    And the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.p_max_pu" is previewed as a constraint in the draft [{"op": "update", "type": "generators", "name": "gas", "body": {"name": "gas_2"}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview holds "gas_2: 0.25 then 0.75" over "components, time"

  Scenario: A preview against a draft reads no series of a component the draft deletes
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_max_pu of 0.25 then 0.75 is uploaded for generator "gas"
    And the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.p_max_pu" is previewed as a constraint in the draft [{"op": "delete", "type": "generators", "name": "gas"}, {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_1", "p_max_pu": 0.5}}] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview holds "gas: 0.5 then 0.5" over "components, time"

  Scenario: A preview against a draft names the version the draft was made on
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline"
    And "Generator.marginal_cost" is previewed as a constraint in the draft [] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview names version "base"
    And the preview holds "gas: 50 then 50" over "components, time"

  Scenario Outline: A preview against a draft whose operations no longer apply is refused as its batch would be: <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.p_nom" is previewed as a constraint in the draft <operations> on version "base"
    Then the API answers <status>
    And the response is served as application/problem+json
    And the problem is a "<slug>"
    And the refusal locates "<location>"

    Examples:
      | case                 | operations                                                                        | status | slug                   | location           |
      | a component it lacks | [{"op": "delete", "type": "generators", "name": "ghost"}]                          | 404    | component-not-found    | operations[0].name |
      | a bus it lacks       | [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}] | 422    | invalid-network-values | operations[0].bus  |

  Scenario: A preview against a draft of a solved network reads no result
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the current version of network "baseline" of "acme" is remembered as "base"
    And "Generator.p" is previewed as a derived value
    Then the API answers 200
    And the response is served as application/json
    And the preview holds "gas_north: 20 then 20, gas_south: 0 then 0, wind_north: 20 then 20" over "components, time"
    When "Generator.p" is previewed as a derived value in the draft [] on version "base"
    Then the API answers 200
    And the response is served as application/json
    And the preview has no value
