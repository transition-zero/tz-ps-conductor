# Executable acceptance scenarios for reaching a component by its class, bound to
# tests/steps/typed_component_access.py and run by tests/test_features.py.
#
# Vocabulary: the class form passes a component class (Bus), the type-name form passes
# the string ("Bus"). A component the framework could not parse is stored under its key
# as a plain ComponentModel, which is what the class form declines to match.

Feature: Reaching a component by its class

  Scenario: A component the framework parsed is found by its class
    Given a PyPSA network holding the two-zone example
    When bus "zone_1" is looked up by its class
    Then the lookup finds it
    And the found component carries the class's own attributes

  Scenario Outline: A component stored as a plain model, looked up by <form>
    Given a PyPSA network whose bus "zone_1" is stored as a plain component model
    When bus "zone_1" is looked up by <form>
    Then the lookup <visibility> it

    Examples:
      | form          | visibility    |
      | its class     | does not find |
      | its type name | finds         |

  Scenario: Listing by class returns only the components that parsed
    Given a PyPSA network holding a parsed bus "zone_1" and a plain bus "zone_2"
    When the buses are listed by both forms
    Then the class form lists only "zone_1" and the type-name form lists both

  Scenario: Removing a component stored as a plain model reports it absent
    Given a PyPSA network whose bus "zone_1" is stored as a plain component model
    When bus "zone_1" is removed by its class
    Then the removal reports no such component
    And bus "zone_1" is still attached

  Scenario: A class the framework does not declare is refused, not answered
    Given a PyPSA network holding the two-zone example
    When a component class of another framework is looked up
    Then both forms of the lookup are refused as an invalid component type

  Scenario: A network whose framework is not registered answers instead of refusing
    Given a network on the unregistered framework "acme-fw"
    When a component class of another framework is looked up
    Then both forms answer empty

  Scenario: A component is attached and handed back
    Given an empty PyPSA network
    When bus "zone_1" is attached
    Then the call hands back the component it was given
    And bus "zone_1" is found by its class

  Scenario: Attaching a component already attached is refused
    Given a PyPSA network holding the two-zone example
    When bus "zone_1" is attached
    Then the attach is refused as a duplicate

  Scenario: Detaching by class hands back the stored component
    Given a PyPSA network holding the two-zone example
    When bus "zone_1" is detached by its class
    Then the call hands back the stored component
    And bus "zone_1" is no longer attached

  Scenario Outline: Detaching if present answers nothing when the bus is <state>
    Given a PyPSA network where bus "zone_1" is <state>
    When bus "zone_1" is detached if present
    Then the detach answers nothing

    Examples:
      | state                   |
      | absent                  |
      | stored as a plain model |

  Scenario: Replacing a component hands back the one it displaced
    Given a PyPSA network holding the two-zone example
    When bus "zone_1" is replaced by one with a v_nom of 400
    Then the call hands back the stored component
    And bus "zone_1" is found by its class with a v_nom of 400

  Scenario: Replacing a plain model upgrades it to the parsed class
    Given a PyPSA network whose bus "zone_1" is stored as a plain component model
    When bus "zone_1" is replaced by one with a v_nom of 400
    Then the displaced component is a plain model
    And bus "zone_1" is found by its class with a v_nom of 400
