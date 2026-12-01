# Bound to steps in component_batches.py, component_items.py,
# component_deletes.py, component_referrers.py, component_references.py, network_versions.py
# and network_descriptions.py, and run by tests/test_features.py.
#
# A batch applies an ordered list of create, update and delete operations to one network
# and saves once: all of them or none, with the references checked after the last one.

Feature: Several component edits in one version

  Scenario Outline: A bus and a generator on it land as one write on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    And the network writes the warehouse takes are counted
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "p_nom": 100.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers "Bus b", "Generator g"
    And the write answers no warnings
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    And the warehouse took 1 network write
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds <versions> versions

    Examples:
      | backend     | versions |
      | versioned   | 2        |
      | unversioned | 1        |

  Scenario: A batch create writes a curve in its body
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "capital_cost": {"0": 0.0, "500": 4.0}}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And network "baseline" of project "acme" holds a capital_cost curve on generator "g" through (0.0, 0.0) and (500.0, 4.0)

  Scenario: A batch is titled with the count of its operations
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b"}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "edit 2 components"

  Scenario: A batch of one operation is titled in the singular
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "edit 1 component"

  Scenario: A batch saves the title and description it is given
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {"title": "Add the north bus", "description": "For the 2030 run", "operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "Add the north bus"
    And the version body is described as "For the 2030 run"

  Scenario Outline: A batch without a description is described by its request note
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {<fields>"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "<title>"
    And the version body is described by its request note

    Examples:
      | fields                                  | title            |
      |                                         | edit 1 component |
      | "title": "Add b", "description": null,  | Add b            |
      | "title": "Add b", "description": "",    | Add b            |
      | "title": "Add b", "description": "  ",  | Add b            |

  Scenario Outline: A blank title is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"title": <title>, "operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "body.title"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

    Examples:
      | title |
      | ""    |
      | "   " |

  # A version keeps the first line of its title, so a title with a line break would be
  # saved as a different one. A Gherkin cell reads "\\" as one backslash, which leaves
  # "\n" for the JSON to read.
  Scenario Outline: A title with a line break is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"title": <title>, "operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "body.title"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

    Examples:
      | title                 |
      | "line one\\nline two" |
      | "line one\\rline two" |
      | "line one\\n"         |

  Scenario: A failing operation writes nothing, and the refusal names it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "p_nom": "lots"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "operations[2].p_nom"
    And the problem detail starts with "operations[2]"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
    When "buses/b" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 50.0

  Scenario Outline: A refused operation is located at the field that names the cause
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, <operation>]} is sent as a batch to "acme"/"baseline"
    Then the API answers <status>
    And the problem is a "<slug>"
    And the refusal locates "<location>"

    Examples:
      | operation                                                                                              | status | slug                         | location                   |
      | {"op": "create", "type": "buses", "name": "zone_1"}                                                    | 409    | component-exists             | operations[1].name         |
      | {"op": "update", "type": "buses", "name": "b", "body": {"name": "zone_1"}}                             | 409    | component-exists             | operations[1].name         |
      | {"op": "update", "type": "buses", "name": "nowhere", "body": {}}                                       | 404    | component-not-found          | operations[1].name         |
      | {"op": "delete", "type": "buses", "name": "nowhere"}                                                   | 404    | component-not-found          | operations[1].name         |
      | {"op": "create", "type": "widgets", "name": "w"}                                                       | 422    | unknown-component-type       | operations[1].type         |
      | {"op": "create", "type": "buses", "name": ".."}                                                        | 422    | component-name-reserved      | operations[1].name         |
      | {"op": "create", "type": "buses", "name": "c", "body": {"component_type": "Generator"}}                | 422    | component-type-mismatch      | operations[1].component_type |
      | {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "p_max_pu": [0.5, 0.6]}}      | 422    | invalid-component-attributes | operations[1].p_max_pu     |
      | {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "capital_cost": {"0": 0.0, "0.0": 1.0}}} | 422 | invalid-component-attributes | operations[1].capital_cost |
      | {"op": "update", "type": "generators", "name": "gas", "body": {"bus": null}}                           | 422    | invalid-component-attributes | operations[1].bus          |
      | {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "marginal_cost": true}}     | 422    | invalid-component-attributes | operations[1].marginal_cost |
      | {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": NaN}}                          | 422    | invalid-component-attributes | operations[1].p_nom        |
      | {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "capital_cost": {"0": true, "1": 2.0}}} | 422 | invalid-component-attributes | operations[1].capital_cost |
      | {"op": "update", "type": "generators", "name": "gas", "body": {"capital_cost": {"0": true, "1": 2.0}}}  | 422    | invalid-component-attributes | operations[1].capital_cost |
      | {"op": "delete", "type": "buses", "name": "b", "body": {}}                                          | 422    | validation-failed            | body.operations.1          |

  Scenario Outline: A batch <op> reports a refused number together with the model's refusals
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}, <operation>]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates <locations> in that order
    And the problem detail reads "<detail>"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

    Examples:
      | op     | operation                                                                                                     | locations                                                         | detail                                                                                                                                                            |
      | create | {"op": "create", "type": "generators", "name": "g", "body": {"foo": 1, "capital_cost": {"0": true, "1": 2.0}}} | "operations[1].bus", "operations[1].foo", "operations[1].capital_cost" | operations[1]: invalid attributes for Generator 'g': bus - Field required, foo - Extra inputs are not permitted, capital_cost - breakpoint 0: a boolean is not a number |
      | update | {"op": "update", "type": "generators", "name": "gas", "body": {"foo": 1, "capital_cost": true}}               | "operations[1].foo", "operations[1].capital_cost"                   | operations[1]: invalid attributes for Generator 'gas': foo - Extra inputs are not permitted, capital_cost - a boolean is not a number                                |
      | update sending a raw Infinity | {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom_max": Infinity, "capital_cost": true}} | "operations[1].capital_cost", "operations[1].p_nom_max"         | operations[1]: invalid attributes for Generator 'gas': capital_cost - a boolean is not a number, p_nom_max - a number is finite; NaN and the infinities are sent as strings |

  Scenario: An empty batch is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"operations": []} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "body.operations"
    And the refusal says "List should have at least 1 item after validation, not 0"

  Scenario: An operation may name a component a later operation creates
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "b"}}, {"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    When "generators/g" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "bus" as "b"

  Scenario: A required reference the batch leaves naming nothing is refused at the operation that wrote it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[1].bus"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A curve the batch leaves unsolvable is refused at the operation that wrote it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b", "p_nom": 100, "marginal_cost": {"0": 0.0, "0.5": 50.0}}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[1].marginal_cost"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  # A location joins type, name and attribute with dots, so a name holding a dot must be
  # moved by its fields, not by splitting the location.
  Scenario: A problem of a component with a dot in its name is refused at the operation that wrote it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "create", "type": "generators", "name": "g.1", "body": {"bus": "b", "p_nom": 100, "marginal_cost": {"0": 0.0, "0.5": 50.0}}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[1].marginal_cost"

  Scenario: A value problem of a component the batch did not write keeps its own location
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And generator "g" of "acme"/"baseline" holds a marginal_cost curve that does not reach 1
    When {"operations": [{"op": "create", "type": "buses", "name": "north"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Generator.g.marginal_cost"

  Scenario: The server log names each problem of a refused batch
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And the server log is captured at INFO
    When {"operations": [{"op": "create", "type": "generators", "name": "wind", "body": {"bus": "ghost"}}, {"op": "create", "type": "generators", "name": "solar", "body": {"bus": "shadow"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the server log names "ghost"
    And the server log names "shadow"

  Scenario: A batch fixes a network whose generator names a missing bus
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And generator "g" of "acme"/"baseline" names the missing bus "gone"
    When {"operations": [{"op": "create", "type": "buses", "name": "north"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Generator.g.bus"
    When {"operations": [{"op": "create", "type": "buses", "name": "north"}, {"op": "update", "type": "generators", "name": "g", "body": {"bus": "north"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write answers no warnings
    When "generators/g" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "bus" as "north"

  Scenario: A bus is deleted together with what requires it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [{"op": "delete", "type": "buses", "name": "zone_1"}, {"op": "delete", "type": "generators", "name": "gas"}, {"op": "delete", "type": "loads", "name": "demand"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers nothing, nothing, nothing
    When "buses/zone_1" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: A delete the rest of the batch leaves required is refused at the delete
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "delete", "type": "generators", "name": "gas"}, {"op": "delete", "type": "buses", "name": "zone_1"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 409
    And the problem is a "component-has-referrers"
    And the refusal lists the referrers "Load.demand.bus"
    And the problem detail starts with "operations[1]"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A rename and a component on the new name land together
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [{"op": "update", "type": "buses", "name": "zone_1", "body": {"name": "north"}}, {"op": "create", "type": "generators", "name": "wind", "body": {"bus": "north"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers "Bus north", "Generator wind"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "bus" as "north"

  Scenario: A batch that changes nothing writes nothing, even with a stale If-Match
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "stale"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "current"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline", if it is still at version "stale"
    Then the API answers 200
    And the network body is at version "current"
    And the ETag names the version the body reports

  Scenario: A batch that creates a component and deletes it again writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "delete", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the network body is at version "before"

  Scenario: A batch whose later update undoes an earlier one writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 30.0}}, {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the network body is at version "before"

  Scenario: A batch with a stale If-Match is refused, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 30.0}}]} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 40.0

  Scenario: A stale If-Match is answered before an operation's refusal
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "missing", "body": {"marginal_cost": 30.0}}]} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: A required reference left naming nothing is answered 422 whatever If-Match names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}]} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[0].bus"

  Scenario: A delete with cascade takes what requires the component, and the batch lists what it removed
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    And "acme"/"baseline" holds bus "b" and what refers to it
    When {"operations": [{"op": "delete", "type": "buses", "name": "b", "cascade": true}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers nothing
    And the write removed "buses/b", "generators/g", "lines/ln", "links/l", "loads/d"
    When the version the body reports is remembered as "cascaded"
    And version "cascaded" of network "baseline" of "acme" is read
    Then the version body is titled "edit 1 component"
    When "generators/g" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component
    When "shapes/s" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A batch delete with cascade removes what the item delete with cascade removes
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And "acme"/"baseline" holds bus "b" and what refers to it
    And project "acme" holds network "twin"
    And "acme"/"twin" holds bus "b" and what refers to it
    When "buses/b" of "acme"/"baseline" is deleted with cascade
    And the components the write removed are remembered
    And {"operations": [{"op": "delete", "type": "buses", "name": "b", "cascade": true}]} is sent as a batch to "acme"/"twin"
    Then the API answers 200
    And the write removed the remembered components

  Scenario: A batch delete with cascade takes a component that requires a component it takes
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "chain_fw" where meter "m" requires generator "g", which requires bus "b"
    When {"operations": [{"op": "delete", "type": "buses", "name": "b", "cascade": true}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write removed "buses/b", "generators/g", "meters/m"
    When "meters/m" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: Every delete is listed in removed, in operation order, each cascade after its target
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And "acme"/"baseline" holds bus "b" and what refers to it
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"operations": [{"op": "delete", "type": "carriers", "name": "wind"}, {"op": "delete", "type": "buses", "name": "b", "cascade": true}, {"op": "delete", "type": "buses", "name": "x"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers nothing, nothing, nothing
    And the write removed "carriers/wind", "buses/b", "generators/g", "lines/ln", "links/l", "loads/d", "buses/x"

  Scenario: A batch with no delete removes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write removed nothing

  Scenario: A cascade does not take a referrer an earlier operation moved off the component
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [{"op": "create", "type": "buses", "name": "zone_2"}, {"op": "update", "type": "generators", "name": "gas", "body": {"bus": "zone_2"}}, {"op": "delete", "type": "buses", "name": "zone_1", "cascade": true}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write removed "buses/zone_1", "loads/demand"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "bus" as "zone_2"

  Scenario: A later operation on a component a cascade removed is not found, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "delete", "type": "buses", "name": "zone_1", "cascade": true}, {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 404
    And the problem is a "component-not-found"
    And the refusal locates "operations[1].name"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
    When "loads/demand" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A cascade the rest of the batch refuses removes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "delete", "type": "buses", "name": "zone_1", "cascade": true}, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
    When "buses/zone_1" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario Outline: cascade on a <op> is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"operations": [<operation>]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "body.operations.0"

    Examples:
      | op     | operation                                                                                     |
      | create | {"op": "create", "type": "buses", "name": "b", "cascade": true}                               |
      | update | {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 1.0}, "cascade": true} |
