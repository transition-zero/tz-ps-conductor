# Bound to tests/steps/pypsa_stochastic_solve.py, with wordings from network_dimensions.py,
# and run by tests/test_features.py.
#
# The gas price network is one bus with a 1 MW load over 4 timesteps. A solar generator is
# available at 0, 0.5, 1 and 0.2 of its capacity, which costs 10 per MW, and its energy
# costs 0.01 per MWh. A gas generator's capacity costs 5 per MW and its energy 60 per MWh.
# Both capacities are extendable. The stochastic scenarios are "low" at 0.4 and "high" at
# 0.6, and gas costs 100 per MWh in "high". PyPSA 1.4.0 solves it to 139.03, with 5 MW of
# solar and 1 MW of gas in both stochastic scenarios.
#
# "PyPSA's" names what a solve of the same network gives when it is built in PyPSA itself,
# with set_scenarios.

Feature: Solving a PyPSA network with stochastic scenarios
  One solve gives one plan that is cheapest on average over the stochastic scenarios, and a
  result for each of them. Every result is a member of its label, and none has a plain
  value.

  Background:
    Given a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios

  Scenario: One solve gives PyPSA's objective, and its capacities, dispatch and prices in each stochastic scenario
    When the scenarios network is solved
    Then the stochastic solve succeeds with an objective of 139.03
    And the solved Generator "solar" reads p_nom_opt[scenario=low] as 5.0
    And the solved Generator "gas" reads p_nom_opt[scenario=high] as 1.0
    And every capacity, dispatch and bus price is PyPSA's in each stochastic scenario

  Scenario: Every result is a member of its label, and none has a plain value
    When the scenarios network is solved
    Then every result of the solved network is a member of "low" or "high"
    And the solved Generator "gas" reads p_nom_opt as None
    And the solved Generator "gas" reads p as None
    And the solved Generator "gas" reads marginal_cost as 60.0
    And the solved Generator "gas" reads marginal_cost[scenario=high] as 100.0

  Scenario: A series that differs in one stochastic scenario changes that scenario's dispatch
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    When the scenarios network is solved
    Then the stochastic solve succeeds with PyPSA's objective
    And every capacity, dispatch and bus price is PyPSA's in each stochastic scenario
    And the dispatch of Generator "solar" differs between "low" and "high"

  Scenario: A constant in one stochastic scenario replaces the series the others share
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    When the scenarios network is solved
    Then the stochastic solve succeeds with PyPSA's objective
    And every capacity, dispatch and bus price is PyPSA's in each stochastic scenario
    And the dispatch of Generator "solar" differs between "low" and "high"

  Scenario: A series in one stochastic scenario replaces the constant the others share
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    When the scenarios network is solved
    Then the stochastic solve succeeds with PyPSA's objective
    And every capacity, dispatch and bus price is PyPSA's in each stochastic scenario
    And the dispatch of Generator "gas" differs between "low" and "high"

  Scenario: A solved network solves again
    Given the scenarios network is solved
    When the solved network is solved again
    Then the stochastic solve succeeds with an objective of 139.03
    And every result of the solved network is a member of "low" or "high"

  Scenario: A solved network whose fixed capacity differs by stochastic scenario solves again
    Given the scenarios call net.add_component("Generator", "peaker", bus="DE", p_nom=0.5, marginal_cost=1.0) was made
    And the scenarios call net.get_component_handle("Generator", "peaker").set_member("p_nom", 0.9, scenario="high") was made
    And the scenarios network is solved
    When the solved network is solved again
    Then the solved Generator "peaker" reads p_nom_opt[scenario=low] as 0.5
    And the solved Generator "peaker" reads p_nom_opt[scenario=high] as 0.9

  Scenario: A solve keeps no measures of a network with stochastic scenarios
    When the scenarios network is solved
    Then the stochastic solve succeeds with an objective of 139.03
    And the solved network holds no measures

  Scenario: A custom constraint on a network with stochastic scenarios is refused with a message
    Given the scenarios call net.constraints = [{"name": "gas_floor", "expression": "sum(Generator.p_nom) >= 2"}] was made
    When the scenarios call net.solve() is made
    Then the scenarios call is refused with MethodNotApplicableError naming "optimize", "stochastic scenarios", "custom constraints"

  Scenario Outline: A method that cannot read stochastic scenarios is refused with a message
    When the scenarios call net.solve(method="<method>") is made
    Then the scenarios call is refused with MethodNotApplicableError naming "<method>", "stochastic scenarios"

    Examples:
      | method                 |
      | pf                     |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |

  Scenario Outline: The methods of a network say which cannot run on stochastic scenarios
    When the scenarios call net.list_method_availability() is made
    Then method "<method>" cannot run, for the reason "no_stochastic_scenarios"
    And method "optimize" can run on the scenarios network

    Examples:
      | method                 |
      | pf                     |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |

  Scenario Outline: A solve that ticks a fix fails with a message
    When the scenarios network is solved with <option> ticked
    Then the stochastic solve fails as invalid, saying "<option> cannot run on a network that holds stochastic scenarios"
    And the stored network keeps no results

    Examples:
      | option                 |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |

  Scenario: A global constraint solves without every shadow price, and the run says so
    Given the gas price network limits its gas energy to 3 MWh with the GlobalConstraint "gas_limit"
    When the scenarios network is solved
    Then the stochastic solve succeeds with PyPSA's objective
    And every capacity, dispatch and bus price is PyPSA's in each stochastic scenario
    And the stochastic run warns "stochastic-shadow-prices-not-reported"
    And the solved GlobalConstraint "gas_limit" reads mu[scenario=low] as None
    And the solved Generator "gas" reads mu_upper[scenario=low] as None
    And the solved network reports no result of a global constraint

  Scenario: A solve with no global constraint reports every shadow price, with no warning
    When the scenarios network is solved
    Then the stochastic run carries no warning
    And the solved Generator "gas" holds a mu_upper for each stochastic scenario

  Scenario Outline: Optimise warns of a value PyPSA does not use for each stochastic scenario
    Given the scenarios call net.add_component("Bus", "FR") was made
    And the scenarios call net.add_component("LineType", "cable", f_nom=50.0, r_per_length=0.1, x_per_length=0.3, i_nom=1.0) was made
    And the scenarios call net.add_component("Line", "tie", bus0="DE", bus1="FR", x=0.1, s_nom=1.0) was made
    And the scenarios call net.get_component_handle("<type>", "<name>").set_member("<attribute>", <value>, scenario="high") was made
    When the scenarios call net.list_method_availability() is made
    Then method "optimize" warns "<warning>", saying "<detail>"
    And method "optimize" warns "<warning>", saying "a value of its own in a stochastic scenario"
    And no detail of a warning of method "optimize" says scenario without stochastic
    And method "optimize" can run on the scenarios network

    Examples:
      | type      | name  | attribute    | value | warning                                | detail                   |
      | Generator | solar | p_nom_max    | 3.0   | capacity_limit_by_stochastic_scenario  | the strictest            |
      | Generator | gas   | p_nom_min    | 2.0   | capacity_limit_by_stochastic_scenario  | the strictest            |
      | Line      | tie   | s_nom_max    | 2.0   | capacity_limit_by_stochastic_scenario  | the strictest            |
      | Line      | tie   | x            | 0.5   | impedance_by_stochastic_scenario       | Low gas price            |
      | Line      | tie   | r            | 0.5   | impedance_by_stochastic_scenario       | Low gas price            |
      | LineType  | cable | x_per_length | 0.5   | standard_type_by_stochastic_scenario   | Low gas price            |

  Scenario: Optimise warns of a dispatch set point that only a stochastic scenario holds
    Given the scenarios call net.get_component_handle("Generator", "gas").set_member("p_set", 0.7, scenario="high") was made
    When the scenarios call net.list_method_availability() is made
    Then method "optimize" warns "dispatch_fixed", saying "p_set"

  Scenario: Optimise carries no such warning while each differing value is used for its own stochastic scenario
    When the scenarios call net.list_method_availability() is made
    Then method "optimize" carries no warning on the scenarios network

  Scenario: A capacity limit that differs holds at its strictest in every stochastic scenario
    Given the gas price Generator "solar" has a p_nom_max of 3.0
    And in "high" the gas price Generator "solar" has a p_nom_max of 2.0
    When the scenarios network is solved
    Then the stochastic solve succeeds with PyPSA's objective
    And the solved Generator "solar" reads p_nom_opt[scenario=low] as 2.0
    And the solved Generator "solar" reads p_nom_opt[scenario=high] as 2.0
