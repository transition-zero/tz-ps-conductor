Feature: Refusing a network that is not consistent
  A required reference of a component that names something must name a component the
  network holds. A save or a solve of a network with a required reference that names
  nothing the network holds is refused, and writes nothing. An advisory reference, such
  as a carrier, may name a component the network does not hold.

  Scenario: A save with a reference to a component that does not exist is refused
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller adds generator "wind" on bus "ghost"
    Then the addition is refused because generator "wind" names bus "ghost", which the network does not hold
    And the network holds no generator "wind"
    And the addition makes no new version of the network

  # Only the library holds a change that is not saved yet, and solves it.
  @python_only
  Scenario: A solve of a network with a reference to a component that does not exist is refused
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller adds generator "wind" on bus "ghost" to the network object and solves it
    Then the solve is refused because generator "wind" names bus "ghost", which the network does not hold
    And the network holds no generator "wind"
    And the solve makes no new version of the network
    And the network is not run
