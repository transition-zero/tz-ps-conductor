# Only the library hands the modeller a network object to build in memory.
@python_only
Feature: Building a network object one call at a time
  In a notebook the modeller builds the network object they hold with one call for each
  change: setting the snapshots, adding a component, adding or replacing one, and removing
  one. A component is named by its type and its name, or given as an object of its class.
  Setting the snapshots, adding and replacing answer the network object, so the calls
  chain. A removal answers the component it took, and a removal if present answers
  nothing when the network object does not hold the component. A call that gives a
  component in two ways at once is refused, and changes nothing.

  Scenario: The calls that build a network object chain
    Given a project with an empty network
    When the modeller, in one chain, sets the snapshots "t0", "t1", "t2", then adds bus "a", then adds generator "wind" on bus "a" with a p_nom of 100
    Then the network object is answered
    And the network object keeps the snapshots "t0", "t1", "t2"
    And the network object's generator "wind" has a bus of "a"
    And the network object's generator "wind" has a p_nom of 100

  Scenario Outline: An add <form> answers the network object
    Given a project with an empty network
    When the modeller <call>
    Then the network object is answered
    And the network object's bus "a" has a v_nom of 110

    Examples:
      | form              | call                                                            |
      | by type and name  | adds bus "a" to the network object, with the v_nom set to 110   |
      | by class          | attaches bus "a" by its class, with a v_nom of 110              |

  Scenario Outline: A replace <form> answers the network object
    Given a project with an empty network
    And the network holds bus "a"
    And the network's bus "a" holds a v_nom of 110
    When the modeller <call>
    Then the network object is answered
    And the network object holds bus "a" and no other bus
    And the network object's bus "a" has a v_nom of 400

    Examples:
      | form              | call                                                                       |
      | by type and name  | adds or replaces bus "a" to the network object, with the v_nom set to 400  |
      | by class          | replaces bus "a" by its class, with a v_nom of 400                         |

  Scenario Outline: A removal by its <form> answers the component the network object held
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller detaches bus "a" by its <form>
    Then the detach answers the bus "a" the network object held
    And the network object holds no bus "a"

    Examples:
      | form          |
      | type and name |
      | class         |

  Scenario Outline: A removal by its <form>, if present, answers nothing when the network object does not hold the bus
    Given a project with an empty network
    When the modeller detaches bus "a" by its <form>, if present
    Then the detach answers nothing
    And the network object holds no components

    Examples:
      | form          |
      | type and name |
      | class         |

  Scenario: A removal of a bus the network object does not hold is refused
    Given a project with an empty network
    When the modeller detaches bus "a" by its type and name
    Then the detach is refused because the network object does not hold bus "a"

  Scenario: A removal of a type the framework does not declare answers as for a component the network object does not hold
    Given a project with an empty network
    When the modeller detaches a component of a type the framework does not declare by its type and name, if present
    Then the detach answers nothing
    When the modeller detaches a component of a type the framework does not declare by its type and name
    Then the detach is refused because the network object does not hold the component

  Scenario Outline: <call> refuses a component given as an object of its class and with a value beside it
    Given a project with an empty network
    When the modeller <call> bus "a" as an object of its class, with a v_nom of 110 given beside the object
    Then the call is refused as one the method does not take
    And the network object holds no bus "a"

    Examples:
      | call     |
      | attaches |
      | replaces |

  Scenario: An add refuses the type and the name given by keyword
    Given a project with an empty network
    When the modeller adds bus "a", giving its type and its name by keyword
    Then the call is refused as one the method does not take
    And the network object holds no bus "a"

  Scenario Outline: An add refuses <keyword> given as an attribute
    Given a project with an empty network
    When the modeller <call> bus "a" to the network object, with the <keyword> given as an attribute
    Then the call is refused as one the method does not take
    And the network object holds no buses

    Examples:
      | call             | keyword        |
      | adds             | name           |
      | adds             | component_type |
      | adds or replaces | name           |
      | adds             | unmapped       |

  Scenario: The snapshots are set from a range of dates, and the network object is answered
    Given a project with an empty network
    When the modeller sets the network object's snapshots to the 3 hours from 2025-01-01 00:00
    Then the network object is answered
    And the network object keeps the snapshots "2025-01-01 00:00:00", "2025-01-01 01:00:00", "2025-01-01 02:00:00"

  Scenario: Assigning the snapshots sets them
    Given a project with an empty network
    When the modeller assigns the network object's snapshots "t0", "t1", "t2"
    Then the network object keeps the snapshots "t0", "t1", "t2"

  Scenario: An add still demands a value the framework requires
    Given a project with an empty network
    When the modeller adds transformer "t1" to the network object, with the bus0 set to "zone_1"
    Then the call is refused because the framework refuses the bus1
    And the network object holds no transformer "t1"

  Scenario: An add takes a bus the network object does not hold yet
    Given a project with an empty network
    When the modeller adds transformer "t1" on buses "zone_1", "zone_2" to the network object
    Then the call lands
    And the network object's transformer "t1" has a bus0 of "zone_1"
    And the network object's transformer "t1" has a bus1 of "zone_2"
    And the network object holds no buses

  Scenario: An add of a component the network object already holds is refused
    Given a project with an empty network
    And the network holds bus "a"
    And the network's bus "a" holds a v_nom of 110
    When the modeller adds bus "a" to the network object, with the v_nom set to 400
    Then the attach is refused because the network object already holds bus "a"
    And the network object's bus "a" has a v_nom of 110
