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

  # The frontend names no framework, so its frameworks page shows what these reads answer.
  Scenario: The frameworks API describes Sienna for the unchanged frontend
    Given Composer has the Sienna framework installed
    When a client lists the frameworks and reads each Sienna component type
    Then Sienna appears with its version and component type count
    And each component type lists its attributes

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

  # operation_cost is a choice of cost objects, so it is held as its canonical JSON.
  Scenario: An attribute edit saves a new version
    Given a saved Sienna network with a thermal generator
    When the modeller sets the generator's variable cost to 25 and saves
    Then a new version of the network holds a variable cost of 25
    And the previous version still holds a variable cost of 20

  # A series sits in the family series[name=<series>], beside the constant it scales.
  Scenario: A series edit on the network's time axis saves
    Given a saved Sienna network whose loads carry a demand series
    When the modeller patches one load's demand series for the whole time axis and saves
    Then the saved version reads back the patched series
    And the other loads' series are unchanged

  Scenario: A carried type's references are known without being a component type
    Given Composer has the Sienna framework installed
    And a Sienna network holding a carried ThermalMultiStart that references an ACBus
    When a client lists the framework's component types
    Then "ThermalMultiStart" is not among them
    But validate() reports the carried ThermalMultiStart when its bus is missing

  Scenario: A component created in Composer gets its Sienna id when it is added
    Given a saved Sienna network whose highest Sienna id is 40
    When the modeller adds a ThermalStandard "gas-new" at an existing bus and saves
    Then the saved "gas-new" has Sienna id 41
    And validate() reports no problem on the Sienna network

  Scenario: An imported Sienna id cannot be edited
    Given a saved Sienna network with a generator whose Sienna id is 7
    When the modeller sets the generator's Sienna id to 8
    Then the edit is refused and names the id as read-only
    And the generator's Sienna id is still 7

  Scenario: An imported Sienna id cannot be cleared
    Given a saved Sienna network with a generator whose Sienna id is 7
    When the modeller clears the generator's Sienna id
    Then the edit is refused and names the id as read-only
    And the generator's Sienna id is still 7

  Scenario: A Sienna id cannot be set on a component created in Composer
    Given a saved Sienna network with a ThermalStandard "gas-9" added in Composer
    When the modeller sets the Sienna id of "gas-9" to 99
    Then the edit of "gas-9" is refused and names the id as read-only
    And "gas-9" keeps the Sienna id it was given when it was added

  Scenario: A component replaced in Composer keeps its Sienna id
    Given a saved Sienna network with a generator whose Sienna id is 7
    When the modeller replaces the generator with add_or_replace_component and saves
    Then the generator's Sienna id is still 7

  Scenario: A merge patch that sets a Sienna id is refused at that attribute
    Given a saved Sienna network with a ThermalStandard "gas-1" whose Sienna id is 7, served over HTTP
    When a client sends a merge patch for "gas-1" that sets its Sienna id to 8
    Then the response is 422 "invalid-component-attributes" with an error entry at the Sienna id
    And the Sienna description of ThermalStandard marks "id" as read-only
    And "gas-1" still has Sienna id 7

  Scenario: A component added after a restore gets an id the network has never given
    Given a saved Sienna network whose highest Sienna id is 40
    And a later version in which the modeller added a ThermalStandard "gas-a", which got Sienna id 41
    When the modeller restores the first version, adds a ThermalStandard "gas-b" and saves
    Then the saved "gas-b" has Sienna id 42
    And in every version of the network, Sienna id 41 belongs to "gas-a" alone

  Scenario: An output attribute cannot be written outside a solve
    Given a saved Sienna network with a thermal generator
    When the modeller sets the generator's active_power_dispatch series
    Then the edit is refused and names active_power_dispatch as an output
