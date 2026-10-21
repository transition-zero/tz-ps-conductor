# Bound to tests/steps/sienna_validation.py and run by tests/test_features.py.

Feature: Sienna validation

  validate() reports Sienna's own rules: a value and its units attribute are stored as the
  document gives them and never converted, a base power is positive where a value is per
  unit of it, a rating is positive, no two components share a Sienna id, and nothing,
  carried or modelled, references a component the network does not hold.

  # power_units governs every power value of a component, its active power limits included.
  Scenario: A zero base power with a per-unit attribute is reported
    Given a Sienna network with a generator whose active power limits are in component base
    When the modeller sets the generator's base power to 0 and validates
    Then validate() reports the generator as needing a positive base power for its per-unit limits

  # Ids are read-only, so two components come to share one only through an import.
  Scenario Outline: Two components sharing a Sienna id are reported
    Given a Sienna network in which <first> and <second> both have Sienna id 12
    When the modeller validates
    Then validate() reports Sienna id 12 as shared, naming both components

    Examples:
      | first                       | second                               |
      | the ThermalStandard "gas-1" | the ThermalStandard "gas-2"          |
      | the ThermalStandard "gas-1" | the carried ThermalMultiStart "ms-1" |

  # Schema 0.2.0 puts a line's buses on its Arc, so the arc is what names the missing bus.
  Scenario: A branch whose bus is deleted is reported
    Given a Sienna network with a line between two buses
    When the modeller deletes one of the buses and validates
    Then validate() reports the line's arc as referencing a missing bus
    And the save is refused until the line is fixed or removed

  Scenario: Deleting a component that carried data references is reported
    Given a Sienna network with a generator that a carried plant association references
    When the modeller deletes the generator and validates
    Then validate() reports the carried plant association as referencing a missing component
    And the save is refused until the generator is restored

  # The list is read from the saved version, which still holds gas-1. Restoring is adding
  # back the component the delete answered, which keeps its Sienna id. An association row
  # has no Sienna id of its own in schema 0.2.0.
  Scenario: The modeller finds and repairs the blocked delete
    Given a Sienna network in which deleting the generator "gas-1" is refused because carried data references it
    When the modeller lists the carried data of the saved network
    Then the list shows the plant association, with no Sienna id, and that it references "gas-1"
    When the modeller restores "gas-1" and saves
    Then the restored network saves without error

  Scenario Outline: A rating that is not positive is reported
    Given a Sienna network with a line rated 100 MW
    When the modeller sets the line's rating to <rating> and validates
    Then validate() reports the line's rating as not positive

    Examples:
      | rating |
      | 0      |
      | -10    |
