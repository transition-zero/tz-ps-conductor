# Bound to tests/steps/sienna_components.py and run by tests/test_features.py. The
# framework listing's Then step is framework_description's.

Feature: Sienna components

  Sienna joins as a third framework with thirteen component types, named as Sienna names
  them. Each component keeps its Sienna id, which the network gives when the component is
  added and which no edit may change.

  Scenario: The framework lists with its schema version
    Given Composer has the Sienna framework installed
    When a client lists the frameworks
    Then the listing holds framework "Sienna" at version "0.2.0"
    And its component types are the thirteen economic dispatch needs

  Scenario: An attribute's units convention is part of its description
    Given Composer has the Sienna framework installed
    When a client reads the description of the Sienna component type "ThermalStandard"
    Then "active_power" is listed beside its units attribute "power_units"
    And the description of "active_power" states that a value is natural units or per-unit of the component's base power

  # Schema 0.2.0 puts a branch's two buses on an Arc, which the Line names.
  Scenario: A reference attribute names the type it points at
    Given Composer has the Sienna framework installed
    When a client reads the descriptions of the Sienna component types "Line" and "Arc"
    Then the Line's "arc" is described as a required reference to an Arc
    And the Arc's "from_id" and "to_id" are each described as a required reference to an ACBus
    And a Line whose arc names no bus is reported by validate(), at the arc's "to_id"

  Scenario: A component created in Composer gets its Sienna id when it is added
    Given a saved Sienna network whose highest Sienna id is 40
    When the modeller adds a ThermalStandard "gas-new" at an existing bus and saves
    Then the saved "gas-new" has Sienna id 41
    And validate() reports no problem on the Sienna network

  Scenario: An output attribute cannot be written outside a solve
    Given a saved Sienna network with a thermal generator
    When the modeller sets the generator's active_power_dispatch series
    Then the edit is refused and names active_power_dispatch as an output
