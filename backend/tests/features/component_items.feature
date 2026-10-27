# Bound to tests/steps/component_items.py and run by tests/test_features.py.
#
# A component is addressed as /components/{type}/{name}, and the name is the rest of the
# path, so an imported bus named "north/south" is reachable. Every component response
# carries the network's version_id, which a client sends back as If-Match, because the
# SDK cannot read the ETag header.

Feature: One component, and the version every component route answers

  Scenario: A component named with a slash is read at the Location its create answers
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "north/south" is posted naming component_type "Bus"
    Then the API answers 201
    And the Location header reads "/api/projects/acme/networks/baseline/components/buses/north%2Fsouth"
    When the Location header is followed
    Then the API answers 200
    And the component read is bus "north/south"
    And the ETag names the version the body reports

  Scenario: A component named with a slash is read with the slash left in the path
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "north/south" is posted naming component_type "Bus"
    And "buses/north/south" of "acme"/"baseline" is read
    Then the API answers 200
    And the component read is bus "north/south"

  Scenario Outline: A <method> on a component list's URL with a trailing slash is redirected to the list
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/" of "acme"/"baseline" is sent a <method> without following a redirect
    Then the API answers 307
    And the Location header ends "/api/projects/acme/networks/baseline/components/buses"

    Examples:
      | method |
      | GET    |
      | PATCH  |
      | DELETE |

  Scenario: A component the network does not hold is not found
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/nowhere" of "acme"/"baseline" is read
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario: A component named with the NUL character is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "buses/zone%001" of "acme"/"baseline" is read
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "path.component_name"

  Scenario: A component is not found under another type's url token
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/zone_1" of "acme"/"baseline" is read
    Then the API answers 404
    And the problem is a "component-not-found"

  Scenario Outline: A type the framework does not declare is not found by a <method> of a component
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "widgets/w" of "acme"/"baseline" is <action>
    Then the API answers 404
    And the problem is a "component-type-not-found"

    Examples:
      | method | action                           |
      | read   | read                             |
      | patch  | patched with {"marginal_cost": 1} |
      | delete | deleted                          |

  Scenario: A type the framework does not declare is not found by a list
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the "widgets" of "acme"/"baseline" are listed
    Then the API answers 404
    And the problem is a "component-type-not-found"

  Scenario: A type the framework does not declare is not found by a create whose body names a declared one
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When {"component_type": "Bus", "name": "w"} is sent to "widgets" of "acme"/"baseline"
    Then the API answers 404
    And the problem is a "component-type-not-found"

  Scenario Outline: A create answers the version it wrote, the component and no warnings on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_1" is posted naming component_type "Bus"
    Then the API answers 201
    And the create answers bus "zone_1" with no warnings
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A create guarded by the version the previous create answered lands on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_1" is posted naming component_type "Bus"
    And the version the body reports is remembered as "created"
    And bus "zone_2" is added to "acme"/"baseline" if it is still at version "created"
    Then the API answers 201
    When bus "zone_3" is added to "acme"/"baseline" if it is still at version "created"
    Then the API answers 412
    And the problem is a "precondition-failed"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A list of one type carries the version it was read at on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the "buses" of "acme"/"baseline" are listed
    Then the API answers 200
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Every component of a network is listed with an ETag
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When every component of network "baseline" of "acme" is listed
    Then the API answers 200
    And the ETag names the version the body reports

  Scenario: A component read carries the version it was read at
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When "generators/gas" of "acme"/"baseline" is read
    Then the API answers 200
    And the version the body reports is the current version of network "baseline" of "acme"

  Scenario: A series sent in a component body is refused at its attribute
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When generator "solar" on "zone_1" is posted with a p_max_pu of 0.1 then 0.2
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.p_max_pu"
    When "generators/solar" of "acme"/"baseline" is read
    Then the API answers 404

  Scenario Outline: A component may not be named "<name>", which a URL path cannot carry
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "<name>" is posted naming component_type "Bus"
    Then the API answers 422
    And the problem is a "component-name-reserved"
    When the "buses" of "acme"/"baseline" are listed
    Then the listing is empty

    Examples:
      | name |
      | .    |
      | ..   |

  Scenario: A name that only starts with a dot is accepted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named ".hidden" is posted naming component_type "Bus"
    Then the API answers 201
    When "buses/.hidden" of "acme"/"baseline" is read
    Then the API answers 200
