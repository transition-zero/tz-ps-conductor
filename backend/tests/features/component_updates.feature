# Bound to tests/steps/component_updates.py and run by tests/test_features.py.
#
# A component is changed with a JSON Merge Patch (RFC 7396) sent as
# application/merge-patch+json. A key the patch leaves out is carried forward, a null
# clears that attribute, and a series is never touched, because a component body never
# shows one. A solve is how a scenario sees that a series survived.

Feature: Changing a component with a merge patch

  Scenario: A patch changes what it names and carries the rest forward
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    Then the API answers 200
    And the component carries "marginal_cost" as 40.0
    And the component carries "p_nom" as 100.0
    And the component carries "bus" as "zone_1"
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries "marginal_cost" as 40.0
    And the component carries "p_nom" as 100.0

  Scenario: A patch keeps the series of the component it changes
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And "loads/demand" of "acme"/"baseline" is patched with {"q_set": 5.0}
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then generator "gas" reports a p of 30.0 then 20.0

  Scenario: A null clears the attribute it names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_nom": null}
    Then the API answers 200
    And the component carries no "p_nom"
    And the component carries "marginal_cost" as 50.0
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries no "p_nom"

  Scenario: A required attribute cannot be cleared
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is patched with {"bus": null}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.bus"
    And the refusal says "required, so it cannot be cleared"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: An expanded port can be set and then cleared
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the sector-coupling components are added to "acme"/"baseline"
    And "links/electrolyser" of "acme"/"baseline" is patched with {"bus3": "zone_1", "efficiency3": 0.1}
    Then the API answers 200
    And the component carries "bus3" as "zone_1"
    And the component carries "efficiency3" as 0.1
    And the component carries "bus2" as "heat"
    When "links/electrolyser" of "acme"/"baseline" is patched with {"bus3": null, "efficiency3": null}
    Then the API answers 200
    And the component carries no "bus3"
    And the component carries no "efficiency3"
    And the component carries "efficiency2" as 0.25

  Scenario: A curve is set by a patch and read back
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"capital_cost": {"0.0": 0.0, "100.0": 1000.0}}
    Then the API answers 200
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries "capital_cost" as {"0.0": 0.0, "100.0": 1000.0}
    When "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 45.0}
    Then the component carries "capital_cost" as {"0.0": 0.0, "100.0": 1000.0}
    When "generators/gas" of "acme"/"baseline" is patched with {"capital_cost": null}
    Then the component carries no "capital_cost"

  Scenario: A change is titled as an update of the component
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    And the version the body reports is remembered as "updated"
    And version "updated" of network "baseline" of "acme" is read
    Then the version body is titled "update generators gas"

  # A second passes first, so a write would move the version id on either backend.
  Scenario Outline: An unchanged patch writes no version, even with a stale If-Match, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "stale"
    And "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "current"
    And the clock passes a whole second
    And "generators/gas" of "acme"/"baseline" is patched, if it is still at version "stale", with {"marginal_cost": 40.0, "p_nom": 100.0}
    Then the API answers 200
    And the network body is at version "current"
    And the ETag names the version the body reports
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds <versions> versions

    Examples:
      | backend     | versions |
      | git-backed  | 5        |
      | file-backed | 1        |

  Scenario Outline: A change with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is patched, if it is still at version "read", with {"marginal_cost": 40.0}
    Then the API answers 200
    When "generators/gas" of "acme"/"baseline" is patched, if it is still at version "read", with {"marginal_cost": 30.0}
    Then the API answers 412
    And the problem is a "precondition-failed"
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries "marginal_cost" as 40.0

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario: A change drops the results of the solve before it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports status "not_run" and no metadata

  Scenario: A series sent in a patch is refused at its attribute
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"p_max_pu": [0.1, 0.2]}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.p_max_pu"

  Scenario: A patch setting a text value that holds the NUL character is refused at its attribute
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"carrier": "gas\u0000"}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.carrier"

  Scenario Outline: A patch naming an attribute that holds a series is refused with <value>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the current version of network "baseline" of "acme" is remembered as "uploaded"
    And "loads/demand" of "acme"/"baseline" is patched with {"p_set": <value>}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.p_set"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "uploaded"

    Examples:
      | value |
      | 25.0  |
      | null  |

  Scenario Outline: A patch with <case> in a numeric attribute is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is patched with {"<attribute>": <value>}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.<attribute>"
    And the problem detail reads "invalid attributes for Generator 'gas': <attribute> - <reason>"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

    Examples:
      | case                 | attribute     | value                 | reason                                                          |
      | a boolean            | p_nom         | true                  | a boolean is not a number                                       |
      | a boolean            | marginal_cost | false                 | a boolean is not a number                                       |
      | NaN                  | p_nom         | NaN                   | a number is finite; NaN and the infinities are sent as strings |
      | Infinity             | p_nom         | Infinity              | a number is finite; NaN and the infinities are sent as strings |
      | -Infinity            | marginal_cost | -Infinity             | a number is finite; NaN and the infinities are sent as strings |
      | a boolean in a curve | capital_cost  | {"0": true, "1": 2.0} | breakpoint 0: a boolean is not a number                         |

  Scenario: A patch reports a refused number together with the model's refusals
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is patched with {"foo": 1, "capital_cost": true}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.foo", "body.capital_cost" in that order
    And the problem detail reads "invalid attributes for Generator 'gas': foo - Extra inputs are not permitted, capital_cost - a boolean is not a number"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A patch that clears the name is refused at its name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"name": null}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.name"
    When "generators/gas" of "acme"/"baseline" is read
    Then the API answers 200

  Scenario: A patch may repeat the component's own name and type
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"name": "gas", "component_type": "Generator", "marginal_cost": 40.0}
    Then the API answers 200
    And the component carries "marginal_cost" as 40.0

  Scenario: A patch naming another component type is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"component_type": "Load"}
    Then the API answers 422
    And the problem is a "component-type-mismatch"

  Scenario: An attribute the type does not declare is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"bus7": "zone_1"}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.bus7"

  Scenario: A patch for a component the network does not hold is not found
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/nowhere" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario: A component named with a slash is patched with the slash left in the path
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "north/south" is posted naming component_type "Bus"
    And "buses/north/south" of "acme"/"baseline" is patched with {"v_nom": 220.0}
    Then the API answers 200
    And the component carries "v_nom" as 220.0

  Scenario: A patch sent as plain JSON is refused as the wrong media type
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched as "application/json" with {"marginal_cost": 40.0}
    Then the API answers 415
    And the problem is a "unsupported-media-type"

  Scenario: A patch that is not JSON is refused as invalid, whatever its media type
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched as "application/json" with {bad
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario Outline: A patch that is not a JSON object is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with <body>
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | body               |
      | [1, 2]             |
      | "marginal_cost"    |
      | {"unmapped": {}}   |
