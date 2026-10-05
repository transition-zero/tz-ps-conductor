# Bound to steps in component_updates.py, component_items.py, component_references.py and
# network_versions.py, and run by tests/test_features.py.
#
# A component is renamed by sending a different "name" in its merge patch. Every component
# whose reference names it is rewritten in the same version, and its series follow it.

Feature: Renaming a component

  Scenario: A renamed bus is read under its new name, and what required it names the new name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/zone_1" of "acme"/"baseline" is patched with {"name": "north"}
    Then the API answers 200
    And the component carries "name" as "north"
    And the write answers no warnings
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries "bus" as "north"
    When "loads/demand" of "acme"/"baseline" is read
    Then the component carries "bus" as "north"
    When "buses/north" of "acme"/"baseline" is read
    Then the API answers 200
    When "buses/zone_1" of "acme"/"baseline" is read
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario: An expanded port and a Shape's idx that name the bus are rewritten
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "bus2": "b"} is posted to "links" of "acme"/"baseline"
    And {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"} is posted to "shapes" of "acme"/"baseline"
    And "buses/b" of "acme"/"baseline" is patched with {"name": "c"}
    Then the API answers 200
    And the write answers no warnings
    When "links/l" of "acme"/"baseline" is read
    Then the component carries "bus2" as "c"
    And the component carries "bus0" as "x"
    When "shapes/s" of "acme"/"baseline" is read
    Then the component carries "idx" as "c"

  Scenario: A renamed carrier is still named by the generator that names it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"} is posted to "generators" of "acme"/"baseline"
    And "carriers/wind" of "acme"/"baseline" is patched with {"name": "onshore"}
    Then the API answers 200
    And the write answers no warnings
    When "generators/g" of "acme"/"baseline" is read
    Then the component carries "carrier" as "onshore"

  Scenario: The series of a renamed component and of what names it survive
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And "loads/demand" of "acme"/"baseline" is patched with {"name": "city"}
    And "buses/zone_1" of "acme"/"baseline" is patched with {"name": "north"}
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then generator "gas" reports a p of 30.0 then 20.0

  Scenario: A rename onto a name the type already holds is refused, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"component_type": "Bus", "name": "zone_2"} is posted to "buses" of "acme"/"baseline"
    And the current version of network "baseline" of "acme" is remembered as "before"
    And "buses/zone_1" of "acme"/"baseline" is patched with {"name": "zone_2"}
    Then the API answers 409
    And the problem is a "component-exists"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
    When "generators/gas" of "acme"/"baseline" is read
    Then the component carries "bus" as "zone_1"

  Scenario: A name another type holds is free
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"name": "demand"}
    Then the API answers 200
    And the component carries "name" as "demand"

  Scenario: A rename is titled as a rename of the component
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/zone_1" of "acme"/"baseline" is patched with {"name": "north"}
    And the version the body reports is remembered as "renamed"
    And version "renamed" of network "baseline" of "acme" is read
    Then the version body is titled "rename buses zone_1 to north"

  Scenario: A rename and a change in one patch are one version, titled as both
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is patched with {"name": "coal", "marginal_cost": 40.0}
    Then the API answers 200
    And the component carries "name" as "coal"
    And the component carries "marginal_cost" as 40.0
    And the component carries "p_nom" as 100.0
    When the version the body reports is remembered as "renamed"
    And version "renamed" of network "baseline" of "acme" is read
    Then the version body is titled "rename generators gas to coal and update it"

  Scenario: A component is renamed to a name holding a slash, and read by it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/zone_1" of "acme"/"baseline" is patched with {"name": "north/south"}
    Then the API answers 200
    When "buses/north/south" of "acme"/"baseline" is read
    Then the API answers 200

  Scenario Outline: A rename to a name no path can reach is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/zone_1" of "acme"/"baseline" is patched with {"name": "<name>"}
    Then the API answers 422
    And the problem is a "component-name-reserved"

    Examples:
      | name |
      | .    |
      | ..   |

  Scenario: A rename with a stale If-Match is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is patched with {"marginal_cost": 40.0}
    And "buses/zone_1" of "acme"/"baseline" is patched, if it is still at version "read", with {"name": "north"}
    Then the API answers 412
    And the problem is a "precondition-failed"
    When "buses/zone_1" of "acme"/"baseline" is read
    Then the API answers 200
