# Executable acceptance scenarios for looking a component up by its class, bound to
# tests/steps/typed_component_access.py and run by tests/test_features.py.
#
# Vocabulary: the class form passes a component class (Bus), the type-name form passes
# the string ("Bus"). A component the framework could not parse is stored under its key
# as a plain ComponentModel, which is what the class form declines to match.

Feature: Looking a component up by its class

  Scenario Outline: A component stored as a plain model, looked up by <form>
    Given a PyPSA network whose bus "zone_1" is stored as a plain component model
    When bus "zone_1" is looked up by <form>
    Then the lookup <visibility> it

    Examples:
      | form          | visibility    |
      | its class     | does not find |
      | its type name | finds         |

  Scenario: Removing a component stored as a plain model reports it absent
    Given a PyPSA network whose bus "zone_1" is stored as a plain component model
    When bus "zone_1" is removed by its class
    Then the removal reports no such component
    And bus "zone_1" is still attached

  Scenario: A class the framework does not declare is refused, not answered
    Given a PyPSA network holding the two-zone example
    When a component class of another framework is looked up
    Then both forms of the lookup are refused as an invalid component type
