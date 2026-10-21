# Bound to tests/steps/network_component_counts.py and run by tests/test_features.py.
#
# The counts are read off the stored document the network record is built from, so a
# client shows them without loading a component, and the network's model is never built.

Feature: A network counts its components per type

  Scenario Outline: A network and the listing count the components by url token on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the buses north, south are posted to "acme"/"baseline"
    And building a network model is refused from here on
    And network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network counts its components as {"buses": 3, "generators": 1, "loads": 1}
    When the networks of "acme" are listed
    Then the API answers 200
    And every listed network counts its components as {"buses": 3, "generators": 1, "loads": 1}

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A network that holds no component counts none
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the network counts its components as {}

  Scenario Outline: A type stored in another casing counts under its url token on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" stored with components typed Bus, bus, BUS, Generator
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network counts its components as {"buses": 3, "generators": 1}

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A type the framework does not declare is left out of the counts
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" stored with components typed Bus, Widget
    When the networks of "acme" are listed
    Then the API answers 200
    And every listed network counts its components as {"buses": 1}

  Scenario: A network on a framework this deployment does not register counts none
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline", stored on the unregistered framework "nobody" with components typed Bus, Generator
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network counts its components as {}
