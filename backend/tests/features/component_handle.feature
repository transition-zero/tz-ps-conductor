# Bound to tests/steps/component_handle.py and run by tests/test_features.py.

Feature: Editing an existing component through a handle

  Scenario: A handle reaches a component the network holds
    Given a handle network "n"
    And the handle network holds bus "a"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    When the handle call net.get_component_handle("Generator", "wind") is made
    Then the handle's component is the generator "wind" that the network holds
    And that component has a p_nom of 100.0

  Scenario: A handle to a component the network does not hold is refused
    Given a handle network "n"
    And the handle network holds bus "a"
    When the handle call net.get_component_handle("Generator", "wind") is made
    Then the edit is refused with ComponentNotFoundError naming "wind"

  Scenario: Handle edits chain and each returns the handle
    Given a handle network "n"
    And the handle network has 3 timesteps
    And the handle network holds bus "a"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0, p_max_pu=[0.1, 0.4, 0.9]
    When the handle call net.get_component_handle("Generator", "wind").set(p_nom=120.0).set_curve(capital_cost={0.0: 0.0, 500.0: 400.0}).clear("p_max_pu") is made
    Then the chain's result is a handle to generator "wind"
    And the handle's find_value("p_nom") answers 120.0
    And the handle's find_curve("capital_cost") answers a curve through (0.0, 0.0) and (500.0, 400.0)
    And the handle's find_value("p_max_pu") answers None

  Scenario: set writes a series
    Given a handle network "n"
    And the handle network has 3 timesteps
    And the handle network holds generator "wind" with bus="a"
    And a handle to generator "wind"
    When the handle call handle.set(p_max_pu=[0.2, 0.5, 0.8]) is made
    Then the handle's find_value("p_max_pu") answers (0.2, 0.5, 0.8)

  Scenario: set_curve writes a curve without the caller building a Parameter
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.set_curve(capital_cost={0.0: 0.0, 500.0: 400.0}) is made
    Then the handle's find_curve("capital_cost") answers a curve through (0.0, 0.0) and (500.0, 400.0)
    And the handle's find_value("capital_cost") answers None
    And the component's capital_cost field reads None

  Scenario: set_curve refuses a breakpoint written twice in two spellings
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.set_curve(capital_cost={"0": 0.0, "0.0": 9.0, "500": 4.0}) is made
    Then the edit is refused with ValueShapeError naming "capital_cost"
    And the handle's find_curve("capital_cost") answers None

  Scenario: set_curve refuses an attribute that takes no curve
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.set_curve(p_max_pu={0.0: 0.0, 1.0: 1.0}) is made
    Then the edit is refused with ValueShapeError naming "p_max_pu"

  Scenario: set_curve refuses a value that is not a mapping
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.set_curve(capital_cost=5.0) is made
    Then the edit is refused with ValueShapeError naming "capital_cost"
    And the handle's find_curve("capital_cost") answers None

  Scenario: set refuses a mapping
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a", capital_cost=250.0
    And a handle to generator "g"
    When the handle call handle.set(capital_cost={0.0: 0.0, 500.0: 400.0}) is made
    Then the edit is refused with ValueShapeError naming "capital_cost" and "set_curve"
    And the handle's find_value("capital_cost") answers 250.0

  Scenario: set over a curve replaces the curve
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a", capital_cost={0.0: 0.0, 500.0: 400.0}
    And a handle to generator "g"
    When the handle call handle.set(capital_cost=250.0) is made
    Then the handle's find_value("capital_cost") answers 250.0
    And the handle's find_curve("capital_cost") answers None

  Scenario: clear empties an attribute
    Given a handle network "n"
    And the handle network has 3 timesteps
    And the handle network holds generator "wind" with bus="a", p_max_pu=[0.1, 0.4, 0.9]
    And a handle to generator "wind"
    When the handle call handle.clear("p_max_pu") is made
    Then the handle's find_value("p_max_pu") answers None
    And the component's p_max_pu field reads None

  Scenario: clear refuses an attribute the component type does not declare
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    And a handle to generator "wind"
    When the handle call handle.clear("p_nomm") is made
    Then the edit is refused with ValueShapeError naming "p_nomm"
    And the handle's find_value("p_nom") answers 100.0

  Scenario Outline: A handle to a component since removed is refused
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a"
    And a handle to generator "wind"
    And the handle network has since run remove_component("Generator", "wind")
    When the handle call handle.<call> is made
    Then the edit is refused with ComponentNotFoundError naming "wind"
    And the handle network holds no generator "wind"

    Examples:
      | call                                         |
      | set(p_nom=120.0)                             |
      | set_curve(capital_cost={0.0: 0.0, 1.0: 1.0}) |
      | clear("p_nom")                               |
      | find_value("p_nom")                          |
      | find_curve("capital_cost")                   |
      | component                                    |

  Scenario Outline: <method> refuses <value> and names set_curve
    Given a handle network "n"
    And the handle network holds bus "a"
    When the handle call net.<method>("Generator", "g", bus="a", capital_cost=<value>) is made
    Then the edit is refused with ValueShapeError naming "capital_cost" and "set_curve"
    And the handle network holds no generator "g"

    Examples:
      | method                   | value                             |
      | add_component            | {0.0: 0.0, 500.0: 400.0}          |
      | add_component            | pd.Series([10, 20, 30]).to_dict() |
      | add_or_replace_component | {0.0: 0.0, 500.0: 400.0}          |

  Scenario: An edit through a handle drops the results the network held
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a"
    And the handle network holds the results of a successful solve with a p_nom_opt of 80.0 on generator "wind"
    And a handle to generator "wind"
    When the handle call handle.set(p_nom=120.0) is made
    Then the handle network's status reads not_run
    And the handle network's generator "wind" holds no p_nom_opt

  Scenario: clear empties a constant written at the add
    Given a handle network "n"
    And the handle network holds bus "a"
    And the handle network has since run add_component("Generator", "wind", bus="a", p_nom=100.0)
    And a handle to generator "wind"
    When the handle call handle.clear("p_nom") is made
    Then the handle's find_value("p_nom") answers None
    And the component's p_nom field reads None

  Scenario: clear refuses a required field
    Given a handle network "n"
    And the handle network holds bus "a"
    And the handle network holds generator "wind" with bus="a"
    And a handle to generator "wind"
    When the handle call handle.clear("bus") is made
    Then the edit is refused with ValueShapeError naming "bus"
    And the handle network's generator "wind" has bus = "a"

  Scenario: clear empties an expanded port
    Given a handle network "n"
    And the handle network has 3 timesteps
    And the handle network holds link "l3" with bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9]
    And a handle to link "l3"
    When the handle call handle.clear("efficiency2") is made
    Then the handle's find_value("efficiency2") answers None
    And the handle network's link "l3" has bus2 = "c"

  Scenario: A handle to a component since replaced is refused
    Given a handle network "n"
    And the handle network holds bus "a"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    And a handle to generator "wind"
    And the handle network has since run add_or_replace_component("Generator", "wind", bus="a", p_nom=50.0)
    When the handle call handle.set(p_nom=120.0) is made
    Then the edit is refused with ComponentNotFoundError naming "wind"
    And the handle network's generator "wind" has p_nom = 50.0

  Scenario: set writes a text attribute and a yes/no attribute
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a"
    And a handle to generator "wind"
    When the handle call handle.set(carrier="wind", p_nom_extendable=True) is made
    Then the handle's component has a carrier of "wind"
    And the handle's component has a p_nom_extendable of True

  Scenario: set refuses an attribute the component type does not declare
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    And a handle to generator "wind"
    When the handle call handle.set(p_nomm=120.0) is made
    Then the edit is refused with ValueShapeError naming "p_nomm"
    And the handle's find_value("p_nom") answers 100.0
    And the handle's component holds no attribute "p_nomm"

  Scenario: The handle's component reads back a constant that set wrote
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    And a handle to generator "wind"
    When the handle call handle.set(p_nom=120.0) is made
    Then the handle's component has a p_nom of 120.0
    And the handle's find_value("p_nom") answers 120.0

  Scenario: clear on an attribute that holds nothing leaves the component's values unchanged
    Given a handle network "n"
    And the handle network holds generator "wind" with bus="a", p_nom=100.0
    And a handle to generator "wind"
    When the handle call handle.clear("p_max_pu") is made
    Then the edit raised nothing and returned the handle
    And the handle's find_value("p_max_pu") answers None
    And the handle's find_value("p_nom") answers 100.0

  Scenario: find_curve answers the curve an attribute holds
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a", capital_cost={0.0: 0.0, 500.0: 400.0}
    And a handle to generator "g"
    When the handle call handle.find_curve("capital_cost") is made
    Then the handle call answered a curve through (0.0, 0.0) and (500.0, 400.0)
    And the handle's find_value("capital_cost") answers None

  Scenario: find_curve answers nothing for an attribute that holds a constant
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a", capital_cost=250.0
    And a handle to generator "g"
    When the handle call handle.find_curve("capital_cost") is made
    Then the handle call answered None
    And the handle's find_value("capital_cost") answers 250.0

  Scenario: find_curve answers nothing for an attribute that holds nothing
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.find_curve("capital_cost") is made
    Then the handle call answered None

  Scenario Outline: <method> given several attributes, some refused, changes nothing and names every refusal
    Given a handle network "n"
    And the handle network has 3 timesteps
    And the handle network holds bus "a"
    And the handle network holds generator "g" with bus="a", p_nom=100.0, p_max_pu=[0.1, 0.4, 0.9]
    And a handle to generator "g"
    When the handle call handle.<call> is made
    Then the edit is refused with ValueShapeError naming <refused>
    And the refused attributes are exactly <refused>
    And the handle's find_value("p_nom") answers 100.0
    And the handle's find_value("p_max_pu") answers (0.1, 0.4, 0.9)
    And the handle's find_curve("capital_cost") answers None

    Examples:
      | method    | call                                                                                                       | refused                      |
      | set       | set(p_nom=120.0, p_nomm=1.0, marginal_cost={0.0: 0.0, 1.0: 1.0})                                           | "p_nomm" and "marginal_cost" |
      | set_curve | set_curve(capital_cost={0.0: 0.0, 500.0: 400.0}, p_max_pu={0.0: 0.0, 1.0: 1.0}, p_nomm={0.0: 0.0, 1.0: 1.0}) | "p_max_pu" and "p_nomm"      |
      | clear     | clear("p_max_pu", "p_nomm", "bus")                                                                         | "p_nomm" and "bus"           |

  Scenario: set refuses a value the attribute cannot hold
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a", p_nom=100.0
    And a handle to generator "g"
    When the handle call handle.set(p_nom="abc") is made
    Then the edit is refused with ValueShapeError naming "p_nom"
    And the handle's find_value("p_nom") answers 100.0

  Scenario: set_curve refuses a breakpoint that is not a number
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.set_curve(capital_cost={"zero": 0.0}) is made
    Then the edit is refused with ValueShapeError naming "capital_cost"
    And the handle's find_curve("capital_cost") answers None

  Scenario Outline: <case> raises ValueShapeError
    Given a handle network "n"
    And the handle network holds generator "g" with bus="a"
    And a handle to generator "g"
    When the handle call handle.<call> is made
    Then the edit is refused with ValueShapeError naming "capital_cost"

    Examples:
      | case                                              | call                                                                        |
      | a breakpoint written twice                        | set_curve(capital_cost={"0": 0.0, "0.0": 1.0})                              |
      | a breakpoint that is infinite                     | set_curve(capital_cost={0.0: 0.0, math.inf: 1.0})                           |
      | a breakpoint written twice beside another refusal | set_curve(capital_cost={"0": 0.0, "0.0": 1.0}, p_nomm={0.0: 0.0, 1.0: 1.0}) |
