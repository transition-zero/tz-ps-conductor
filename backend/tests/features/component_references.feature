# Bound to tests/steps/component_references.py and run by tests/test_features.py.
#
# Every save checks the references of the whole network, by the strength the framework
# declares for each. A required reference that names nothing refuses the write, located as
# type.name.attribute. An advisory one is saved, and reported as a warning.

Feature: References on write

  Scenario: A generator on a missing bus is refused, located at the field, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"component_type": "Generator", "name": "g", "bus": "nowhere"} is sent to "generators" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Generator.g.bus"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A link whose expanded port names a missing bus is refused at that port
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "bus2": "ghost"} is sent to "links" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Link.l.bus2"

  Scenario: A generator naming a missing carrier is saved, with a warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "nope"} is sent to "generators" of "acme"/"baseline"
    Then the API answers 201
    And the write warns "unresolved-advisory-reference" at "Generator.g.carrier"
    When "generators/g" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds it

  Scenario: A generator whose references all resolve is saved with no warnings
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"} is sent to "generators" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: An empty reference is not checked
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": ""} is sent to "generators" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A Shape's idx naming a missing line warns
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Shape", "name": "s", "component": "Line", "idx": "missing"} is sent to "shapes" of "acme"/"baseline"
    Then the API answers 201
    And the write warns "unresolved-advisory-reference" at "Shape.s.idx"

  Scenario: A Shape's idx is resolved against the type its component field holds
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"} is sent to "shapes" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A global constraint's bus naming no bus is saved, with a warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "GlobalConstraint", "name": "co2", "bus": "nowhere"} is sent to "global_constraints" of "acme"/"baseline"
    Then the API answers 201
    And the write warns "unresolved-advisory-reference" at "GlobalConstraint.co2.bus"

  Scenario: A line's type that names a standard type the framework ships is saved
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Line", "name": "l", "bus0": "x", "bus1": "y", "type": "Al/St 240/40 2-bundle 220.0"} is sent to "lines" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A line's type that names a line type the network holds is saved
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "LineType", "name": "own"} is posted to "line_types" of "acme"/"baseline"
    And {"component_type": "Line", "name": "l", "bus0": "x", "bus1": "y", "type": "own"} is sent to "lines" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A line's type that names neither a shipped standard type nor a line type is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Line", "name": "l", "bus0": "x", "bus1": "y", "type": "no such type"} is sent to "lines" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Line.l.type"

  Scenario: A transformer's type that names neither a shipped standard type nor a transformer type is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "x"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "y"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Transformer", "name": "t", "bus0": "x", "bus1": "y", "type": "no such type"} is sent to "transformers" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Transformer.t.type"

  Scenario: A batch update that changes nothing writes nothing, and answers no warnings
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is updated in a batch with {"carrier": "nope"}
    And the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"carrier": "nope"}
    Then the API answers 200
    And the write answers no warnings
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A write unrelated to a required reference that names nothing is refused at that reference
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "nowhere"} below HTTP
    When {"component_type": "Carrier", "name": "wind"} is sent to "carriers" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Generator.orphan.bus"

  Scenario: A delete in a network holding a required reference that names nothing is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "nowhere"} below HTTP
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "loads/demand" of "acme"/"baseline" is deleted
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "Generator.orphan.bus"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"

  Scenario: A batch update that names a missing carrier is saved, with a warning
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is updated in a batch with {"carrier": "nope"}
    Then the API answers 200
    And the write warns "unresolved-advisory-reference" at "Generator.gas.carrier"

  Scenario: A create is not warned of a dangling reference an earlier version already held
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "zone_1", "carrier": "nope"} below HTTP
    When {"component_type": "Carrier", "name": "wind"} is sent to "carriers" of "acme"/"baseline"
    Then the API answers 201
    And the write answers no warnings

  Scenario: A batch update is not warned of a dangling reference an earlier version already held
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "zone_1", "carrier": "nope"} below HTTP
    When "generators/gas" of "acme"/"baseline" is updated in a batch with {"p_nom": 120.0}
    Then the API answers 200
    And the write answers no warnings

  Scenario: A batch update that dangles a reference is warned of that one alone
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "zone_1", "carrier": "nope"} below HTTP
    When "generators/gas" of "acme"/"baseline" is updated in a batch with {"carrier": "missing"}
    Then the API answers 200
    And the write warns "unresolved-advisory-reference" at "Generator.gas.carrier"

  Scenario: A delete is not warned of a dangling reference an earlier version already held
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "zone_1", "carrier": "nope"} below HTTP
    When "loads/demand" of "acme"/"baseline" is deleted
    Then the API answers 200
    And the delete answers no component and no warnings

  Scenario: A batch is not warned of a dangling reference to a component it created and deleted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And network "baseline" of "acme" is given {"component_type": "Generator", "name": "orphan", "bus": "zone_1", "carrier": "nope"} below HTTP
    When {"operations": [{"op": "create", "type": "carriers", "name": "nope"}, {"op": "delete", "type": "carriers", "name": "nope"}, {"op": "create", "type": "carriers", "name": "wind"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the write answers no warnings
