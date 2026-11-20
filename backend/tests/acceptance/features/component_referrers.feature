Feature: Seeing what refers to a component
  Before a removal, the modeller can ask what refers to a component: the components that
  need it, the components a removal with what needs it would take, and the components that
  only name it.

  Scenario: The modeller sees what needs a bus, what its removal would take, and what only names it
    Given a project with an empty network
    And the network holds bus "b"
    And the network holds bus "x"
    And the network holds generator "g" on bus "b"
    And the network holds load "d" on bus "b"
    And the network holds line "ln" from bus "x" to bus "b"
    And the network holds link "l" from bus "x" to bus "b" and bus "b"
    And the network holds shape "s" drawn for bus "b"
    When the modeller asks what refers to bus "b"
    Then it is needed by the bus of generator "g", the bus1 of line "ln", the bus1 of link "l", the bus2 of link "l" and the bus of load "d"
    And its removal with what needs it would take generator "g", line "ln", link "l" and load "d"
    And it is named by the idx of shape "s"

  Scenario: Nothing refers to a generator that nothing names
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller asks what refers to generator "gas"
    Then it is needed by nothing
    And its removal with what needs it would take nothing
    And it is named by nothing

  Scenario: A carrier is only named
    Given a project with an empty network
    And the network holds carrier "wind"
    And the network holds bus "b"
    And the network holds generator "g" on bus "b" with carrier "wind"
    When the modeller asks what refers to carrier "wind"
    Then it is needed by nothing
    And its removal with what needs it would take nothing
    And it is named by the carrier of generator "g"
