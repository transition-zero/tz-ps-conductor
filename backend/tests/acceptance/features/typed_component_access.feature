# Only the library holds a component as an object of its class.
@python_only
Feature: Reaching a component by its class
  In a notebook the modeller can name a component type by its class, such as `Bus`, in
  place of its name. A lookup by class answers the component as an object of that class,
  with its own attributes. Attaching, replacing and detaching by class act on the network
  object the modeller holds: attaching and replacing answer the network object, so the
  calls chain, and detaching answers the component it took. A class the network's
  framework does not declare is refused.

  Scenario: A bus the network holds is found by its class, with its own attributes
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network's bus "zone_1" holds a v_nom of 380
    When the modeller looks up bus "zone_1" by its class
    Then the lookup finds bus "zone_1" as a bus with a v_nom of 380

  Scenario: A class another framework declares is refused
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller looks up and lists components of a class another framework declares
    Then the lookup and the listing are each refused as a type the framework does not declare

  Scenario: A bus is attached by its class, and the network object is answered
    Given a project with an empty network
    When the modeller attaches bus "zone_1" by its class
    Then the network object is answered
    And bus "zone_1" is found by its class

  Scenario: A bus the network already holds is not attached again
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller attaches bus "zone_1" by its class
    Then the attach is refused because the network object already holds bus "zone_1"

  Scenario: Detaching a bus by its class answers the bus the network object held
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller detaches bus "zone_1" by its class
    Then the detach answers the bus "zone_1" the network object held
    And the network object holds no bus "zone_1"

  Scenario: Detaching a bus the network does not hold, if present, answers nothing
    Given a project with an empty network
    When the modeller detaches bus "zone_1" by its class, if present
    Then the detach answers nothing

  Scenario: A bus is replaced by its class, and the network object is answered
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network's bus "zone_1" holds a v_nom of 380
    When the modeller replaces bus "zone_1" by its class, with a v_nom of 400
    Then the network object is answered
    And bus "zone_1" is found by its class, with a v_nom of 400
