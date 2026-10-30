# Bound to tests/steps/sienna_validation.py and run by tests/test_features.py.

Feature: Sienna validation

  validate() reports Sienna's own rules: a value and its units attribute are stored as the
  document gives them and never converted, a base power is positive where a value is per
  unit of it, a rating is positive, no two components share a Sienna id, and nothing,
  carried or modelled, references a component the network does not hold.

  Scenario: A value outside its limits is reported before a run
    Given a Sienna network with a generator whose active power limits are 50 to 400 MW in natural units
    When the modeller sets the generator's active power to 450 MW and validates
    Then validate() reports the active power as outside its limits, "450 MW" against "50 to 400 MW"
    And a run submitted for the network is refused, naming the generator

  # An OFFLINE unit produces nothing, so 0 MW below its minimum is its normal state.
  Scenario Outline: A unit at 0 MW below its minimum is reported only when it is not OFFLINE
    Given a Sienna network with a generator whose active power limits are 50 to 400 MW in natural units
    When the modeller sets the generator's status to <status> and its active power to 0 MW and validates
    Then <outcome>

    Examples:
      | status  | outcome                                                                                 |
      | OFFLINE | the Sienna network validates without a problem                                          |
      | ONLINE  | validate() reports the active power as outside its limits, "0 MW" against "50 to 400 MW" |

  # Schema 0.2.0 has one power_units per component, governing both the value and its
  # limits, so the two are never in different conventions on one component. A per-unit
  # value is compared in MW, base_power times the stored number, which the report states.
  Scenario Outline: Values and limits in different conventions are compared in MW
    Given a Sienna network with a generator of base power 100 MW whose active power limits are 0.5 to 4.0 in component base
    When the modeller sets the generator's active power to <power> per unit and validates
    Then <outcome>
    And the stored active power is still <power> and its units attribute is still component base

    Examples:
      | power | outcome                                                                                     |
      | 3.0   | the Sienna network validates without a problem                                              |
      | 4.5   | validate() reports the active power as outside its limits, "450 MW" against "50 to 400 MW" |

  # A reference is stored by name, and a missing id has none, so it takes the placeholder
  # id-<the id>, which validate() reports as a component the network does not hold.
  Scenario Outline: A reference to an id the document does not model imports and is reported
    Given a Sienna document whose ThermalStandard "gas-1" has bus <bus>, which <why>
    When the document is imported and the modeller validates
    Then the import succeeds with "gas-1" holding bus "<placeholder>"
    And validate() reports that "gas-1" names ACBus "<placeholder>", which the network does not hold

    Examples:
      | bus | why                      | placeholder |
      | 999 | no item of it holds      | id-999      |
      | 2   | is the id of a LoadZone  | id-2        |

  Scenario: Limits whose minimum exceeds their maximum are reported
    Given a Sienna network with a generator whose active power limits are 50 to 400 MW in natural units
    When the modeller sets the limits to 400 to 50 MW and validates
    Then validate() reports the generator's active power limits as unordered
    And validate() reports no limits comparison for that generator

  # base_power is required, so an edit cannot clear it; an add or a document can leave it out.
  Scenario: A per-unit value without a base power is reported, and nothing else
    Given a Sienna network with a generator whose active power limits are in component base
    When the generator holds no base power and the modeller validates
    Then validate() reports the generator as needing a base power for its per-unit limits
    And validate() reports no limits comparison for that generator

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
    Given a Sienna network whose save is refused after the generator "gas-1" is deleted, because carried data references it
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
