Feature: Removing a component
  A component is removed only while no other component needs it. A component that only
  names it, as a generator names its carrier, does not stop the removal: the removal warns
  that the name now points at nothing. Removed with what needs it, the component takes
  every component that needs it in the same version.

  Scenario: A generator that nothing needs is removed in a new version
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller removes generator "gas"
    Then generator "gas" is no longer in the network
    And the removal makes one new version of the network
    And the removal warns of nothing

  Scenario: A bus that a generator and a link need is not removed, and both are named
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds bus "x"
    And the network holds bus "y"
    And the network holds generator "g" on bus "b"
    And the network holds link "l" from bus "x" to bus "y" and bus "b"
    When the modeller removes bus "b"
    Then the removal is refused because generator "g" and link "l" need it
    And the removal makes no new version of the network
    And the network holds bus "b"

  Scenario: A bus a link needs at two of its ports is not removed, and the link is named once
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds bus "x"
    And the network holds link "l" from bus "b" to bus "x" and bus "b"
    When the modeller removes bus "b"
    Then the removal is refused because link "l" needs it
    And the network holds bus "b"

  Scenario: A carrier a generator names is removed, with a warning
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds carrier "wind"
    And the network holds generator "g" on bus "b" with carrier "wind"
    When the modeller removes carrier "wind"
    Then carrier "wind" is no longer in the network
    And the removal warns that the carrier of generator "g" names nothing

  Scenario: A bus a shape is drawn for is removed, with a warning
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds shape "s" drawn for bus "b"
    When the modeller removes bus "b"
    Then bus "b" is no longer in the network
    And the removal warns that the idx of shape "s" names nothing

  Scenario: A shape drawn for a line does not stop the removal of a bus of the same name
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds bus "x"
    And the network holds bus "y"
    And the network holds line "b" from bus "x" to bus "y"
    And the network holds shape "s" drawn for line "b"
    When the modeller removes bus "b"
    Then bus "b" is no longer in the network
    And the network holds line "b"
    And the network holds shape "s"
    And the removal warns of nothing

  Scenario: Once its generator and load are removed, a bus is removed
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    When the modeller removes generator "gas"
    And the modeller removes load "demand"
    And the modeller removes bus "zone_1"
    Then bus "zone_1" is no longer in the network
    And the removal warns of nothing

  Scenario: A generator the network does not hold is not removed, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller removes generator "wind"
    Then the removal is refused because the network does not hold it
    And the removal makes no new version of the network

  Scenario: A load is not removed by the name of a generator
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller removes load "gas"
    Then the removal is refused because the network does not hold it
    And the network holds generator "gas"

  Scenario: A removal from the version read is saved
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the modeller has read the network
    When the modeller removes generator "gas"
    Then generator "gas" is no longer in the network

  Scenario: A removal from an old version is refused
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller removes load "demand"
    Then the removal is refused because the network changed since it was read
    And the network holds load "demand"

  Scenario: A bus removed with what needs it takes that in one version, and keeps what only names it
    Given a project with an empty network
    And the network holds carrier "wind"
    And the network holds bus "b"
    And the network holds bus "x"
    And the network holds generator "g" on bus "b" with carrier "wind"
    And the network holds load "d" on bus "b"
    And the network holds line "ln" from bus "x" to bus "b"
    And the network holds shape "s" drawn for bus "b"
    When the modeller removes bus "b" with what needs it
    Then bus "b" is no longer in the network
    And generator "g" is no longer in the network
    And load "d" is no longer in the network
    And line "ln" is no longer in the network
    And the removal makes one new version of the network
    And the network holds carrier "wind"
    And the network holds shape "s"
    And the removal warns that the idx of shape "s" names nothing

  Scenario: A removal with what needs it from an old version removes nothing
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller removes bus "zone_1" with what needs it
    Then the removal is refused because the network changed since it was read
    And the network holds bus "zone_1"
    And the network holds load "demand"
