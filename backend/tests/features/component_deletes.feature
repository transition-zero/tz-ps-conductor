# Bound to tests/steps/component_deletes.py and run by tests/test_features.py.
#
# A component is deleted by its item path. A delete that would leave a required reference
# naming nothing is refused, listing every referrer as type.name.attribute. An advisory
# referrer, such as a carrier, does not block the delete: it is reported as a warning.
# With cascade=true, everything that requires the component goes with it, in one version.

Feature: Deleting a component

  Scenario: An unreferenced component is deleted, and the body reports the new version
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete answers no component and no warnings
    And the delete removed "generators/gas"
    And the network body is not at version "before"
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: A bus that components require is not deleted, and every referrer is listed
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b"} is posted to "generators" of "acme"/"baseline"
    And {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "bus2": "b"} is posted to "links" of "acme"/"baseline"
    And the current version of network "baseline" of "acme" is remembered as "before"
    And "buses/b" of "acme"/"baseline" is deleted
    Then the API answers 409
    And the problem is a "component-has-referrers"
    And the refusal lists the referrers "Generator.g.bus", "Link.l.bus2"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
    When "buses/b" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A carrier a generator names is deleted, with a warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"} is posted to "generators" of "acme"/"baseline"
    And "carriers/wind" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete warns "unresolved-advisory-reference" at "Generator.g.carrier"
    When "carriers/wind" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: A Shape's idx names a component of the type its component field holds, and does not block a delete
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"} is posted to "shapes" of "acme"/"baseline"
    And "buses/b" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete warns "unresolved-advisory-reference" at "Shape.s.idx"

  Scenario: A Shape naming a component of another type is not a referrer
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Line", "name": "b", "bus0": "x", "bus1": "y"} is posted to "lines" of "acme"/"baseline"
    And {"component_type": "Shape", "name": "s", "component": "Line", "idx": "b"} is posted to "shapes" of "acme"/"baseline"
    And "buses/b" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete answers no component and no warnings

  Scenario: The referrers removed first, the bus is then deleted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is deleted
    And "loads/demand" of "acme"/"baseline" is deleted
    And "buses/zone_1" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete answers no component and no warnings

  Scenario: A component whose name holds a slash is deleted by its path
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "north/south"} is posted to "buses" of "acme"/"baseline"
    And "buses/north/south" of "acme"/"baseline" is deleted
    Then the API answers 200
    When "buses/north%2Fsouth" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: A delete is titled as a delete of the component
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is deleted
    And the version the body reports is remembered as "deleted"
    And version "deleted" of network "baseline" of "acme" is read
    Then the version body is titled "delete generators gas"

  # The client named a component, so one that is not there is not a delete that did nothing.
  Scenario: A component the network does not hold is not found, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/wind" of "acme"/"baseline" is deleted
    Then the API answers 404
    And the problem is a "component-not-found"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A component of another type is not deleted by this type's path
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "loads/gas" of "acme"/"baseline" is deleted
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario Outline: A delete with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And "loads/demand" of "acme"/"baseline" is deleted, if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When "loads/demand" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A stale If-Match is answered before the referrers that would block the delete
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And "buses/zone_1" of "acme"/"baseline" is deleted, if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: A delete with a current If-Match is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is deleted, if it is still at version "read"
    Then the API answers 200
    And the network body is not at version "read"

  Scenario: A bus deleted with cascade takes what requires it, in one version, and keeps what it only advises
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"} is posted to "generators" of "acme"/"baseline"
    And {"component_type": "Load", "name": "d", "bus": "b"} is posted to "loads" of "acme"/"baseline"
    And {"component_type": "Line", "name": "ln", "bus0": "x", "bus1": "b"} is posted to "lines" of "acme"/"baseline"
    And {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"} is posted to "shapes" of "acme"/"baseline"
    And "buses/b" of "acme"/"baseline" is deleted
    Then the API answers 409
    And the problem is a "component-has-referrers"
    When "buses/b" of "acme"/"baseline" is deleted with cascade
    Then the API answers 200
    And the delete removed "buses/b", "generators/g", "lines/ln", "loads/d"
    And the delete warns "unresolved-advisory-reference" at "Shape.s.idx"
    When the version the body reports is remembered as "cascaded"
    And version "cascaded" of network "baseline" of "acme" is read
    Then the version body is titled "delete buses b and 3 referrers"
    When "generators/g" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component
    When "lines/ln" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component
    When "carriers/wind" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it
    When "shapes/s" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A cascade that takes one referrer names it in the singular
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b"} is posted to "generators" of "acme"/"baseline"
    And "buses/b" of "acme"/"baseline" is deleted with cascade
    Then the API answers 200
    And the delete removed "buses/b", "generators/g"
    When the version the body reports is remembered as "cascaded"
    And version "cascaded" of network "baseline" of "acme" is read
    Then the version body is titled "delete buses b and 1 referrer"

  Scenario: A cascade that finds nothing requiring the component is titled as a plain delete
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is deleted with cascade
    Then the API answers 200
    And the delete removed "generators/gas"
    When the version the body reports is remembered as "deleted"
    And version "deleted" of network "baseline" of "acme" is read
    Then the version body is titled "delete generators gas"

  Scenario Outline: A cascade with a stale If-Match removes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And "buses/zone_1" of "acme"/"baseline" is deleted with cascade, if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When "buses/zone_1" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it
    When "loads/demand" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
