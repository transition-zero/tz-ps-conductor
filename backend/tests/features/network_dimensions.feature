# Bound to tests/steps/network_dimensions.py and run by tests/test_features.py.

Feature: A network holds stochastic scenarios
  A network holds its stochastic scenarios as the dimension "scenario": labels, each with a
  key and a name, and one weight for each label. An attribute holds a plain value, and a
  member for each label whose value differs, stored as "attribute[scenario=key]".

  Background:
    Given a scenarios project "acme"
    And a scenarios network "n" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=100.0, marginal_cost=50.0

  Scenario: A network with stochastic scenarios and members saves and loads again
    Given the scenarios network holds scenarios low "Low gas price" at 0.4 and high "High gas price" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") is made
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("p_max_pu", [0.1, 0.2, 0.3], scenario="low") is made
    And the scenarios network is saved and loaded again
    Then the loaded network holds scenarios low "Low gas price" at 0.4 and high "High gas price" at 0.6
    And the loaded generator "gas" reads marginal_cost as 50.0
    And the loaded generator "gas" reads marginal_cost[scenario=high] as 100.0
    And the loaded generator "gas" reads p_max_pu[scenario=low] as (0.1, 0.2, 0.3)
    And the loaded generator "gas" reads marginal_cost[scenario=low] as None
    And the loaded network equals the one saved

  Scenario: A network with no scenarios loads with none
    When the scenarios network is saved and loaded again
    Then the loaded network holds no dimension

  Scenario: update_dimensions writes the scenarios as a new version
    Given the scenarios network is saved
    When the scenarios call project.update_dimensions("n", scenarios(low=("Low", 0.25), high=("High", 0.75)), title="Add scenarios") is made
    Then the scenarios call answers a new version titled "Add scenarios"
    And the stored network holds scenarios low "Low" at 0.25 and high "High" at 0.75

  Scenario: update_dimensions with a stale expected version is refused
    Given the scenarios network is saved
    When the scenarios call project.update_dimensions("n", scenarios(low=("Low", 0.25), high=("High", 0.75)), title="Add scenarios", expected_version_id="stale") is made
    Then the scenarios call is refused with VersionConflictError
    And the stored network holds no dimension

  Scenario: Weights that do not sum to 1 are refused when they are set
    When the scenarios call net.dimensions = scenarios(low=("Low", 0.4), high=("High", 0.5)) is made
    Then the scenarios call is refused with InvalidDimensionsError naming "scenario.data.weight", "sum to 1"
    And the scenarios network holds no dimension

  Scenario: Weights that do not sum to 1 are refused by update_dimensions
    Given the scenarios network is saved
    When the scenarios call project.update_dimensions("n", scenarios(low=("Low", 0.4), high=("High", 0.5)), title="Add scenarios") is made
    Then the scenarios call is refused with InvalidDimensionsError naming "scenario.data.weight", "sum to 1"
    And the stored network holds no dimension
    And the stored network has 1 version

  Scenario: A member that names an unknown label is refused when it is set
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 80.0, scenario="medium") is made
    Then the scenarios call is refused with ValueShapeError naming "marginal_cost[scenario=medium]", "'medium'"
    And the generator "gas" reads marginal_cost[scenario=medium] as None

  Scenario: A member of a network that holds no scenarios is refused when it is set
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 80.0, scenario="high") is made
    Then the scenarios call is refused with ValueShapeError naming "marginal_cost[scenario=high]", "'scenario'"

  Scenario: A member whose label the scenarios no longer hold is refused at the save
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") was made
    And the scenarios network is saved
    When the scenarios call net.dimensions = scenarios(low=("Low", 0.5), medium=("Medium", 0.5)) is made
    And the scenarios call net.save(title="Drop high") is made
    Then the scenarios call is refused with InvalidNetworkValuesError naming "Generator.gas.marginal_cost[scenario=high]", "'high'"
    And the stored network has 1 version

  Scenario: Removing a label takes effect once its members are cleared
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") was made
    And the scenarios network is saved
    When the scenarios call net.get_component_handle("Generator", "gas").clear("marginal_cost[scenario=high]") is made
    And the scenarios call net.dimensions = scenarios(low=("Low", 1.0)) is made
    And the scenarios network is saved and loaded again
    Then the loaded generator "gas" reads marginal_cost[scenario=high] as None
    And the loaded generator "gas" reads marginal_cost as 50.0

  Scenario: clear_member removes the member of a constant and of a series
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") was made
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 20.0, scenario="low") was made
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("p_max_pu", [0.1, 0.2, 0.3], scenario="low") was made
    And the scenarios network is saved
    When the scenarios call net.get_component_handle("Generator", "gas").clear_member("marginal_cost", scenario="high") is made
    And the scenarios call net.get_component_handle("Generator", "gas").clear_member("p_max_pu", scenario="low") is made
    And the scenarios network is saved and loaded again
    Then the loaded generator "gas" reads marginal_cost[scenario=high] as None
    And the loaded generator "gas" reads p_max_pu[scenario=low] as None
    And the loaded generator "gas" reads marginal_cost[scenario=low] as 20.0
    And the loaded generator "gas" reads marginal_cost as 50.0

  Scenario: clear_member of a member the component does not hold changes no value
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 20.0, scenario="low") was made
    When the scenarios call net.get_component_handle("Generator", "gas").clear_member("marginal_cost", scenario="high") is made
    And the scenarios network is saved and loaded again
    Then the loaded generator "gas" reads marginal_cost[scenario=low] as 20.0
    And the loaded generator "gas" reads marginal_cost as 50.0

  Scenario: clear_member over results drops them
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") was made
    And the scenarios network holds the results of a successful solve
    When the scenarios call net.get_component_handle("Generator", "gas").clear_member("marginal_cost", scenario="high") is made
    Then the scenarios network reports no results

  Scenario: clear_member takes the checks set_member makes of a member's name
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") was made
    When the scenarios call net.get_component_handle("Generator", "gas").clear_member(<arguments>) is made
    Then the scenarios call is refused with ValueShapeError naming <refusal>
    And the generator "gas" reads marginal_cost[scenario=high] as 100.0

    Examples:
      | arguments                          | refusal                                                                                                    |
      | "marginal_cost", scenario="medium" | "marginal_cost[scenario=medium]", "names the label 'medium', which the dimension 'scenario' does not hold" |
      | "marginal_cost", region="north"    | "marginal_cost[region=north]", "names 'region', and a PyPSA network takes no such dimension"               |
      | "marginal_cost"                    | "marginal_cost - needs a label"                                                                            |
      | "nonesuch", scenario="high"        | "nonesuch - is not an attribute of Generator"                                                              |

  Scenario: clear_member of a network that holds no scenarios is refused
    When the scenarios call net.get_component_handle("Generator", "gas").clear_member("marginal_cost", scenario="high") is made
    Then the scenarios call is refused with ValueShapeError naming "marginal_cost[scenario=high]", "names the dimension 'scenario', which the network does not hold"

  Scenario: A member takes the checks of its attribute
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("<attribute>", <value>, scenario="high") is made
    Then the scenarios call is refused with ValueShapeError naming "<attribute>"

    Examples:
      | attribute     | value           |
      | nonesuch      | 1.0             |
      | p_nom         | [1.0, 2.0, 3.0] |
      | marginal_cost | "dear"          |
      | marginal_cost | True            |
      | carrier       | "gas"           |

  Scenario: A series member takes one value for each timestep
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("p_max_pu", [0.1, 0.2], scenario="high") is made
    Then the scenarios call is refused with ValueCountError naming "p_max_pu", "2 values for 3 timesteps"

  Scenario: A member needs a label
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 80.0) is made
    Then the scenarios call is refused with ValueShapeError naming "marginal_cost"

  Scenario: A member written over results drops them
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network holds the results of a successful solve
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 100.0, scenario="high") is made
    Then the scenarios network reports no results

  Scenario: More labels than the limit are refused at the save
    Given the server takes 2 labels in a dimension at most
    And the scenarios call net.dimensions = scenarios(a=("A", 0.25), b=("B", 0.25), c=("C", 0.5)) was made
    When the scenarios call net.save(title="Too many") is made
    Then the scenarios call is refused with InvalidDimensionsError naming "scenario.labels", "3 labels", "2 at most"

  Scenario: A network above a lowered limit still saves an edit that leaves its labels alone
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    And the server takes 1 labels in a dimension at most
    And the scenarios network is loaded again as the one edited
    When the scenarios call net.get_component_handle("Generator", "gas").set(p_nom=120.0) is made
    And the scenarios call net.save(title="Raise the capacity") is made
    Then the stored network has 2 version
    And the stored network holds scenarios low "Low" at 0.4 and high "High" at 0.6

  Scenario: A network above a lowered limit takes no change of its labels
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    And the server takes 1 labels in a dimension at most
    When the scenarios call project.update_dimensions("n", scenarios(low=("Low", 0.5), high=("Higher", 0.5)), title="Rename") is made
    Then the scenarios call is refused with InvalidDimensionsError naming "scenario.labels", "2 labels", "1 at most"
    And the stored network has 1 version

  Scenario: A member whose label is not a key is refused for its label
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 5.0, scenario="High Case") is made
    Then the scenarios call is refused with ValueShapeError naming "names the label 'High Case', which the dimension 'scenario' does not hold"

  Scenario: A member of a dimension the framework does not declare is refused for its dimension
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios call net.get_component_handle("Generator", "gas").set_member("marginal_cost", 5.0, region="north") is made
    Then the scenarios call is refused with ValueShapeError naming "names 'region', and a PyPSA network takes no such dimension"

  Scenario: A series write of a member that names an unknown label is refused
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios call project.write_series("n", {"generators": {"marginal_cost[scenario=nope]": {"gas": [1.0, 2.0, 3.0]}}}, title="Write a member") is made
    Then the scenarios call is refused with SeriesChangeRefusedError naming "marginal_cost[scenario=nope]", "'nope'"
    And the stored network has 1 version

  Scenario: A series write of a member the network holds is saved
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios call project.write_series("n", {"generators": {"marginal_cost[scenario=high]": {"gas": [1.0, 2.0, 3.0]}}}, title="Write a member") is made
    And the scenarios network is loaded again as the one edited
    And the scenarios call net.save(title="Save again") is made
    Then the generator "gas" reads marginal_cost[scenario=high] as (1.0, 2.0, 3.0)

  Scenario: A port family name still reads as before
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network holds bus "b"
    And the scenarios network holds bus "c"
    And the scenarios network holds link "split" with bus0="a", bus1="b", bus2="c", efficiency=0.9, efficiency2=0.5
    When the scenarios call net.get_component_handle("Link", "split").set_member("efficiency2", 0.4, scenario="high") is made
    And the scenarios network is saved and loaded again
    Then the loaded link "split" reads efficiency2 as 0.5
    And the loaded link "split" reads bus2 as "c"
    And the loaded link "split" reads efficiency2[scenario=high] as 0.4
    And the loaded network equals the one saved
