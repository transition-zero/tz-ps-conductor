Feature: Editing several components in one change
  The modeller plans several edits and saves them as one change: all of them in one new
  version, or none of them. The edits apply in the order planned, and what needs what is
  checked against the network as the last edit leaves it.

  Scenario: A bus and a generator on it are added in one change, as one new version
    Given a project with an empty network
    When the modeller plans to add bus "b"
    And the modeller plans to add generator "g" on bus "b"
    And the modeller saves the planned edits as one change
    Then generator "g" is connected to bus "b"
    And the edits make one new version of the network

  Scenario: An edit may name a component a later edit adds
    Given a project with an empty network
    When the modeller plans to add generator "g" on bus "b"
    And the modeller plans to add bus "b"
    And the modeller saves the planned edits as one change
    Then generator "g" is connected to bus "b"

  Scenario: A generator on a bus the network does not hold is refused, and nothing is written
    Given a project with an empty network
    When the modeller plans to add bus "b"
    And the modeller plans to add generator "g" on bus "nowhere"
    And the modeller saves the planned edits as one change
    Then the edits are refused because generator "g" names bus "nowhere", which the network does not hold
    And the edits make no new version of the network
    And bus "b" is no longer in the network

  Scenario: A value its attribute cannot take refuses every edit of the change
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller plans to add bus "b"
    And the modeller plans to change generator "gas" to a marginal_cost of 40
    And the modeller plans to add generator "g" on bus "b" with a p_nom of "lots"
    And the modeller saves the planned edits as one change
    Then the edits are refused because a value is not one its attribute takes
    And the edits make no new version of the network
    And bus "b" is no longer in the network
    And generator "gas" has a marginal_cost of 50

  Scenario: A bus is removed in the same change as what needs it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to remove bus "zone_1"
    And the modeller plans to remove generator "gas"
    And the modeller plans to remove load "demand"
    And the modeller saves the planned edits as one change
    Then bus "zone_1" is no longer in the network
    And generator "gas" is no longer in the network
    And load "demand" is no longer in the network

  Scenario: A removal that the rest of the change leaves needed is refused, naming what needs it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to remove generator "gas"
    And the modeller plans to remove bus "zone_1"
    And the modeller saves the planned edits as one change
    Then the edits are refused because load "demand" needs it
    And the edits make no new version of the network
    And the network holds generator "gas"

  Scenario: A renamed bus and a generator on its new name land together
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller plans to rename bus "zone_1" to "north"
    And the modeller plans to add generator "wind" on bus "north"
    And the modeller saves the planned edits as one change
    Then generator "gas" is connected to bus "north"
    And generator "wind" is connected to bus "north"

  Scenario: A change from an old version is refused, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller plans to change generator "gas" to a marginal_cost of 30
    And the modeller saves the planned edits as one change
    Then the edits are refused because the network changed since it was read
    And the edits make no new version of the network
    And generator "gas" has a marginal_cost of 50

  Scenario: A generator added with a carrier the network does not hold is added, with a warning
    Given a project with an empty network
    And the network holds bus "b"
    When the modeller plans to add generator "g" on bus "b" with a carrier of "wind"
    And the modeller saves the planned edits as one change
    Then the network holds generator "g"
    And the edits warn that the carrier of generator "g" names nothing

  Scenario: A removal with what needs it does not take a component an earlier edit moved away
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to add bus "zone_2"
    And the modeller plans to connect generator "gas" to bus "zone_2"
    And the modeller plans to remove bus "zone_1" with what needs it
    And the modeller saves the planned edits as one change
    Then bus "zone_1" is no longer in the network
    And load "demand" is no longer in the network
    And generator "gas" is connected to bus "zone_2"

  Scenario: An edit of a component that a removal with what needs it took is refused
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to remove bus "zone_1" with what needs it
    And the modeller plans to change generator "gas" to a marginal_cost of 40
    And the modeller saves the planned edits as one change
    Then the edits are refused because the network does not hold it
    And the edits make no new version of the network
    And the network holds load "demand"

  Scenario: A removal with what needs it that the rest of the change refuses removes nothing
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to remove bus "zone_1" with what needs it
    And the modeller plans to add generator "g" on bus "nowhere"
    And the modeller saves the planned edits as one change
    Then the edits are refused because generator "g" names bus "nowhere", which the network does not hold
    And the edits make no new version of the network
    And the network holds bus "zone_1"
    And the network holds load "demand"

  Scenario: Components and their series land in one change
    Given a project with an empty network over 2 hourly snapshots
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller plans to add generator "solar" on bus "zone_1"
    And the modeller plans to rename load "demand" to "city"
    And the modeller plans to remove generator "gas"
    And the modeller plans to set the p_max_pu of generator "solar" to 0.25, 0.75
    And the modeller plans to set the p_set of load "city" to 30, 20
    And the modeller saves the planned edits as one change
    Then the edits make one new version of the network
    And generator "gas" is no longer in the network
    And the p_max_pu series of generator "solar" is 0.25, 0.75
    And the p_set series of load "city" is 30, 20

  Scenario: A series a renamed component holds is replaced under its new name
    Given a project with an empty network over 2 hourly snapshots
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30, 20
    When the modeller plans to rename load "demand" to "city"
    And the modeller plans to set the p_set of load "city" to 10, 5
    And the modeller saves the planned edits as one change
    Then the p_set series of load "city" is 10, 5
