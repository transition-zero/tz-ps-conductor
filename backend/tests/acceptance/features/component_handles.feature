# Only the library hands the modeller a handle to a component of a network object.
@python_only
Feature: Editing a component through its handle
  In a notebook the modeller takes a handle to a component of the network object they
  hold, and edits the component through it. Setting writes values, setting a curve writes
  curves, and clearing empties values. Each edit answers the handle, so the edits chain,
  and each drops the results the network held. An edit that refuses any value changes
  nothing and names every value it refused. A value that is a curve must be set as a
  curve. A handle refuses to act once its component has left the network object.

  Scenario: A handle reaches a component the network holds
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_nom of 100
    When the modeller takes a handle to generator "wind"
    Then the handle reaches generator "wind" of the network object
    And the handle reads a p_nom of 100

  Scenario: A handle to a component the network does not hold is refused
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller takes a handle to generator "wind"
    Then the handle is refused because the network object does not hold generator "wind"

  Scenario: Edits through a handle chain, and each answers the handle
    Given a project with an empty network over 3 snapshots
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_max_pu of 0.1, 0.4, 0.9
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, sets the p_nom to 120, then sets the capital_cost curve to 0.0:0.0, 500.0:400.0, then clears the p_max_pu
    Then each edit answered the handle
    And the handle reads a p_nom of 120
    And the handle reads a capital_cost curve through 0.0:0.0, 500.0:400.0
    And the handle reads no p_max_pu

  Scenario: A value that varies over time is set through a handle
    Given a project with an empty network over 3 snapshots
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, sets the p_max_pu to 0.2, 0.5, 0.8
    Then the handle reads a p_max_pu of 0.2, 0.5, 0.8

  Scenario: A curve set through a handle is the only value its attribute holds
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the capital_cost curve to 0.0:0.0, 500.0:400.0
    Then the handle reads a capital_cost curve through 0.0:0.0, 500.0:400.0
    And the handle reads no capital_cost

  Scenario Outline: A curve <case> is refused
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the <attribute> curve to <curve>
    Then the edit is refused at the <attribute>
    And the handle reads no <attribute> curve

    Examples:
      | case                                           | attribute    | curve                       |
      | that names a breakpoint twice in two spellings | capital_cost | 0:0.0, 0.0:9.0, 500:4.0     |
      | on a value that takes no curve                 | p_max_pu     | 0.0:0.0, 1.0:1.0            |
      | that is a single value                         | capital_cost | 5                           |
      | whose breakpoint is not a number               | capital_cost | zero:0.0                    |
      | whose breakpoint is infinite                   | capital_cost | 0.0:0.0, inf:1.0            |

  Scenario: A curve set as a value through a handle is refused, and the refusal names setting a curve
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the network's generator "g" holds a capital_cost of 250
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the capital_cost to 0.0:0.0, 500.0:400.0
    Then the edit is refused at the capital_cost, and the refusal names setting a curve
    And the handle reads a capital_cost of 250

  Scenario: A value set over a curve replaces the curve
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the network's generator "g" holds a capital_cost curve through 0.0:0.0, 500.0:400.0
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the capital_cost to 250
    Then the handle reads a capital_cost of 250
    And the handle reads no capital_cost curve

  Scenario: A value that varies over time is cleared
    Given a project with an empty network over 3 snapshots
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_max_pu of 0.1, 0.4, 0.9
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, clears the p_max_pu
    Then the handle reads no p_max_pu

  Scenario: A name the type does not declare is not cleared
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_nom of 100
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, clears the p_nomm
    Then the edit is refused at the p_nomm
    And the handle reads a p_nom of 100

  Scenario Outline: A handle to a component since removed refuses to <edit>
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the modeller holds a handle to generator "wind"
    And the modeller removes generator "wind" from the network object
    When the modeller, through the handle, <edit>
    Then the handle is refused because the network object does not hold generator "wind"
    And the network object holds no generator "wind"

    Examples:
      | edit                                        |
      | sets the p_nom to 120                       |
      | sets the capital_cost curve to 0.0:0.0, 1.0:1.0 |
      | clears the p_nom                            |
      | reads the p_nom                             |
      | reads the capital_cost curve                |
      | reads the component                         |

  Scenario Outline: The network object refuses a curve <added> as a value, and names setting a curve
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller <adds> generator "g" on bus "a" to the network object, with a capital_cost of <value>
    Then the edit is refused at the capital_cost, and the refusal names setting a curve
    And the network object holds no generator "g"

    Examples:
      | added                     | adds               | value                     |
      | added                     | adds               | 0.0:0.0, 500.0:400.0      |
      | added from positions      | adds               | 0:10.0, 1:20.0, 2:30.0    |
      | added in place of another | adds or replaces   | 0.0:0.0, 500.0:400.0      |

  Scenario: An edit through a handle drops the results the network held
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network holds load "demand" on bus "a"
    When the modeller solves the network
    And the modeller takes a handle to generator "wind"
    And the modeller, through the handle, sets the p_nom to 120
    Then the network object holds no results, and generator "wind" holds no p_nom_opt

  Scenario: A value added with the component is cleared
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller adds generator "wind" on bus "a" to the network object, with a p_nom of 100
    And the modeller takes a handle to generator "wind"
    And the modeller, through the handle, clears the p_nom
    Then the handle reads no p_nom

  Scenario: A value the type requires is not cleared
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, clears the bus
    Then the edit is refused at the bus
    And the network object's generator "wind" has a bus of "a"

  Scenario: The value of an extra port is cleared, and its bus kept
    Given a project with an empty network over 3 snapshots
    And the network holds bus "a"
    And the network holds bus "b"
    And the network holds bus "c"
    And the network holds link "l3" from bus "a" to bus "b" and bus "c"
    And the network's link "l3" holds an efficiency2 of 0.9, 0.9, 0.9
    And the modeller holds a handle to link "l3"
    When the modeller, through the handle, clears the efficiency2
    Then the handle reads no efficiency2
    And the network object's link "l3" has a bus2 of "c"

  Scenario: A handle to a component since replaced is refused
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the modeller holds a handle to generator "wind"
    And the modeller adds or replaces generator "wind" on bus "a" to the network object, with a p_nom of 50
    When the modeller, through the handle, sets the p_nom to 120
    Then the handle is refused because the network object does not hold generator "wind"
    And the network object's generator "wind" has a p_nom of 50

  Scenario: A text value and a yes-or-no value are set through a handle
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, sets the carrier to "wind" and the p_nom_extendable to true
    Then the handle reads a carrier of "wind"
    And the handle reads a p_nom_extendable of true

  Scenario: A name the type does not declare is not set
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_nom of 100
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, sets the p_nomm to 120
    Then the edit is refused at the p_nomm
    And the handle reads a p_nom of 100
    And the handle reads no attribute p_nomm

  Scenario: A value set through a handle is the value the component holds
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_nom of 100
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, sets the p_nom to 120
    Then the handle reads a p_nom of 120

  Scenario: Clearing a value the component does not hold changes nothing
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "wind" on bus "a"
    And the network's generator "wind" holds a p_nom of 100
    And the modeller holds a handle to generator "wind"
    When the modeller, through the handle, clears the p_max_pu
    Then each edit answered the handle
    And the handle reads no p_max_pu
    And the handle reads a p_nom of 100

  Scenario Outline: A handle reads the curve of a value that holds <held>
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the network's generator "g" holds a capital_cost <given>
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, reads the capital_cost curve
    Then the handle answered <answer>
    And the handle reads <value>

    Examples:
      | held       | given                                   | answer                                      | value                    |
      | a curve    | curve through 0.0:0.0, 500.0:400.0      | a curve through 0.0:0.0, 500.0:400.0        | no capital_cost          |
      | a constant | of 250                                  | no curve                                    | a capital_cost of 250    |

  Scenario: A handle reads no curve of a value that holds nothing
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, reads the capital_cost curve
    Then the handle answered no curve

  Scenario Outline: <edit> with some values refused changes nothing, and names every refusal
    Given a project with an empty network over 3 snapshots
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the network's generator "g" holds a p_nom of 100
    And the network's generator "g" holds a p_max_pu of 0.1, 0.4, 0.9
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, <edits>
    Then the edit is refused at the <refused>
    And the handle reads a p_nom of 100
    And the handle reads a p_max_pu of 0.1, 0.4, 0.9
    And the handle reads no capital_cost curve

    Examples:
      | edit             | edits                                                                                                                           | refused                        |
      | Setting values   | sets the p_nom to 120 and the p_nomm to 1 and the marginal_cost to 0.0:0.0, 1.0:1.0                                             | p_nomm and the marginal_cost   |
      | Setting curves   | sets the capital_cost curve to 0.0:0.0, 500.0:400.0 and the p_max_pu curve to 0.0:0.0, 1.0:1.0 and the p_nomm curve to 0.0:0.0, 1.0:1.0 | p_max_pu and the p_nomm        |
      | Clearing values  | clears the p_max_pu, the p_nomm and the bus                                                                                     | p_nomm and the bus             |

  Scenario: A value its attribute cannot hold is refused
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the network's generator "g" holds a p_nom of 100
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the p_nom to "abc"
    Then the edit is refused at the p_nom
    And the handle reads a p_nom of 100

  Scenario: A curve that names a breakpoint twice, beside another refusal, is refused at both
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds generator "g" on bus "a"
    And the modeller holds a handle to generator "g"
    When the modeller, through the handle, sets the capital_cost curve to 0:0.0, 0.0:1.0 and the p_nomm curve to 0.0:0.0, 1.0:1.0
    Then the edit is refused at the capital_cost and the p_nomm
