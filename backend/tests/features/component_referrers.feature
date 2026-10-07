# Bound to tests/steps/component_referrers.py, with steps from component_deletes.py,
# component_items.py, network_versions.py and write_preconditions.py, and run by
# tests/test_features.py.
#
# A client previews what a delete takes with it before it sends one. The read is a verb on
# the network, not on the component's path, because a component name may hold ":" and "/".
# Bus "b" and what refers to it: a generator, a load, a line on bus1, a link on bus1 and
# bus2 (all required), and a shape whose idx names it (advisory).

Feature: Reading a component's referrers

  Scenario: The read lists each required reference, the closure a cascade takes, and each advisory one
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And "acme"/"baseline" holds bus "b" and what refers to it
    When the referrers of "buses/b" of "acme"/"baseline" are read
    Then the API answers 200
    And the read requires "generators/g/bus", "lines/ln/bus1", "links/l/bus1", "links/l/bus2", "loads/d/bus"
    And the read cascades to "generators/g", "lines/ln", "links/l", "loads/d"
    And the read advises "shapes/s/idx"
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"

  Scenario: A delete with cascade removes exactly the closure the read listed
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And "acme"/"baseline" holds bus "b" and what refers to it
    When the referrers of "buses/b" of "acme"/"baseline" are read
    And the cascade the read lists is remembered
    And "buses/b" of "acme"/"baseline" is deleted with cascade
    Then the API answers 200
    And the write removed "buses/b", then the remembered cascade

  Scenario: The cascade takes a component that requires a component the cascade takes
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "chain_fw" where meter "m" requires generator "g", which requires bus "b"
    When the referrers of "buses/b" of "acme"/"baseline" are read
    Then the API answers 200
    And the read requires "generators/g/bus"
    And the read cascades to "generators/g", "meters/m"

  Scenario: A component nothing refers to has no referrers
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the referrers of "generators/gas" of "acme"/"baseline" are read
    Then the API answers 200
    And the read requires nothing
    And the read cascades to nothing
    And the read advises nothing

  Scenario: A carrier is only advised
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Carrier", "name": "wind"} is posted to "carriers" of "acme"/"baseline"
    And {"component_type": "Bus", "name": "b"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"} is posted to "generators" of "acme"/"baseline"
    And the referrers of "carriers/wind" of "acme"/"baseline" are read
    Then the API answers 200
    And the read requires nothing
    And the read cascades to nothing
    And the read advises "generators/g/carrier"

  Scenario: A component whose name holds a colon and a slash is read by its name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Bus", "name": "north/ES3:referrers"} is posted to "buses" of "acme"/"baseline"
    And {"component_type": "Generator", "name": "g", "bus": "north/ES3:referrers"} is posted to "generators" of "acme"/"baseline"
    And the referrers of "buses/north/ES3:referrers" of "acme"/"baseline" are read
    Then the API answers 200
    And the read requires "generators/g/bus"

  Scenario: The read at an earlier version lists that version's referrers
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And "generators/gas" of "acme"/"baseline" is deleted
    And the referrers of "buses/zone_1" of "acme"/"baseline" are read at version "before"
    Then the API answers 200
    And the read requires "generators/gas/bus", "loads/demand/bus"
    And the network body is at version "before"
    And the ETag names the version the body reports

  Scenario: The referrers of a component the network does not hold are not found
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the referrers of "generators/wind" of "acme"/"baseline" are read
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario: A type the framework does not declare is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the referrers of "widgets/w" of "acme"/"baseline" are read
    Then the API answers 422
    And the problem is a "unknown-component-type"

  Scenario: A network on a framework this deployment does not register is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline", stored on the unregistered framework "nobody" with components typed Bus
    When the referrers of "buses/c0" of "acme"/"baseline" are read
    Then the API answers 422
    And the problem is a "unknown-framework"

  Scenario Outline: A read missing its <missing> is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the referrers of "acme"/"baseline" are read with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "query.<missing>"

    Examples:
      | missing | query        |
      | name    | type=buses   |
      | type    | name=zone_1  |
