# Bound to tests/steps/network_building.py and run by tests/test_features.py.

Feature: Building a network with one name per component operation

  Scenario: A chain of building calls continues on the network
    Given an empty PyPSA network "n"
    When net.set_timesteps(["t0", "t1", "t2"]).add_component("Bus", "a").add_component("Generator", "wind", bus="a", p_nom=100.0) runs
    Then the chain's result is network "n" itself
    And network "n" has the timesteps "t0", "t1" and "t2"
    And network "n" holds bus "a" and generator "wind" on bus "a" with a p_nom of 100.0

  Scenario Outline: An add given <form> returns the network
    Given an empty PyPSA network "n"
    When <call> runs
    Then the call returns network "n"
    And network "n" holds bus "a" with a v_nom of 110.0

    Examples:
      | form              | call                                      |
      | a type and a name | add_component("Bus", "a", v_nom=110.0)    |
      | a built model     | add_component(Bus(name="a", v_nom=110.0)) |

  Scenario Outline: A replace given <form> returns the network
    Given a PyPSA network "n" holding bus "a" with a v_nom of 110.0
    When <call> runs
    Then the call returns network "n"
    And network "n" holds one bus, "a", with a v_nom of 400.0

    Examples:
      | form              | call                                                 |
      | a type and a name | add_or_replace_component("Bus", "a", v_nom=400.0)    |
      | a built model     | add_or_replace_component(Bus(name="a", v_nom=400.0)) |

  Scenario Outline: A removal given <form> hands back the removed component
    Given a PyPSA network "n" holding bus "a"
    When <call> runs
    Then the call hands back bus "a"
    And network "n" no longer holds bus "a"

    Examples:
      | form              | call                               |
      | a type and a name | remove_component("Bus", "a")       |
      | a built model     | remove_component(the held bus "a") |

  Scenario Outline: A removal if present, given <form>, answers nothing when the bus is absent
    Given an empty PyPSA network "n"
    When <call> runs
    Then the call answers None
    And network "n" still holds no components

    Examples:
      | form              | call                                       |
      | a type and a name | remove_component_if_present("Bus", "a")    |
      | a built model     | remove_component_if_present(Bus(name="a")) |

  Scenario: A removal of a component the network does not hold is refused
    Given an empty PyPSA network "n"
    When remove_component("Bus", "a") runs
    Then the call raises ComponentNotFoundError naming "a"

  Scenario Outline: <method> given a built model and a keyword attribute is refused
    Given an empty PyPSA network "n"
    When <method>(Bus(name="a"), v_nom=110.0) runs
    Then the call raises TypeError
    And network "n" holds no bus "a"

    Examples:
      | method                   |
      | add_component            |
      | add_or_replace_component |

  Scenario: The type and the name are positional-only
    Given an empty PyPSA network "n"
    When add_component(component_type="Bus", name="a") runs
    Then the call raises TypeError
    And network "n" holds no bus "a"

  Scenario: set_timesteps takes a pandas DatetimeIndex and returns the network
    Given an empty PyPSA network "n"
    When set_timesteps(pd.date_range("2025-01-01", periods=3, freq="h")) runs
    Then the call returns network "n"
    And network "n" has the timesteps "2025-01-01 00:00:00", "2025-01-01 01:00:00" and "2025-01-01 02:00:00"

  Scenario: Assigning the timesteps still sets them
    Given an empty PyPSA network "n"
    When net.timesteps = ("t0", "t1", "t2") runs
    Then network "n" has the timesteps "t0", "t1" and "t2"

  Scenario: An add still demands a required field
    Given an empty PyPSA network "n"
    When add_component("Transformer", "t1", bus0="zone_1") runs
    Then the call raises InvalidComponentAttributesError naming "bus1"
    And network "n" holds no transformer "t1"

  Scenario: An add accepts a reference that does not resolve yet
    Given an empty PyPSA network "n"
    When add_component("Transformer", "t1", bus0="zone_1", bus1="zone_2") runs
    Then network "n" holds transformer "t1" with bus0 "zone_1" and bus1 "zone_2"
    And network "n" holds no bus

  Scenario: Adding a component the network already holds is refused
    Given a PyPSA network "n" holding bus "a" with a v_nom of 110.0
    When add_component("Bus", "a", v_nom=400.0) runs
    Then the call raises DuplicateComponentError naming "a"
    And bus "a" still has a v_nom of 110.0

  Scenario Outline: <method> given <keyword> as a keyword is refused
    Given an empty PyPSA network "n"
    When <method>("Bus", "a", <keyword>=<value>) runs
    Then the call raises TypeError
    And network "n" holds no bus

    Examples:
      | method                   | keyword        | value       |
      | add_component            | name           | "b"         |
      | add_component            | component_type | "Generator" |
      | add_or_replace_component | name           | "b"         |
      | add_component            | unmapped       | {"x": 1}    |

  Scenario: A removal by type and name answers as it did for an undeclared type
    Given an empty PyPSA network "n"
    When remove_component_if_present("Widget", "w") runs
    Then the call answers nothing
    When remove_component("Widget", "w") runs
    Then the call raises ComponentNotFoundError, not UnknownComponentTypeError
