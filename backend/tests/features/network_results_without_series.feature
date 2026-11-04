# Bound to tests/steps/network_results_without_series.py, with wordings from
# api_lifecycle.py, component_writes_without_series.py and pypsa_constraint_solve.py, and
# run by tests/test_features.py.
#
# The expansion network is one bus with a 30 MW load and a gas generator whose capacity
# costs 10 per MW, so its results hold a p_nom_opt constant, a p series of one value and a
# constraint.

Feature: Reading a version's results without its series

  Scenario Outline: Results without series keep what the whole results hold, a series of one value as a constant, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "sum(Generator[name=\"gas\"].p_nom) >= 40"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the network's results are read and remembered
    And the network's results without series are read
    Then the API answers 200
    And the results without series hold the objective, version, snapshots and constraints the whole results hold
    And the results without series hold exactly the constants and the series of one value the whole results hold, each as a constant
    And generator "gas" reports a p_nom_opt of 40.0
    And generator "gas" reports a p of 30.0 as a constant

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Results without series leave out a series of more than one value
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the network's results are read and remembered
    And the network's results without series are read
    Then the API answers 200
    And the results without series leave out every series of more than one value

  Scenario: Results without series are read without a full load of the network
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And a full load of a network is refused from here on
    And the network's results without series are read
    Then the API answers 200
    And generator "gas" reports a p_nom_opt of 30.0
    And generator "gas" reports a p of 30.0 as a constant

  Scenario: Results without series of a named version name that version, as the whole results do
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's current version is remembered
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's results without series are read at the remembered version
    Then the API answers 200
    And the results without series name the remembered version

  Scenario: Results without series of a network no solve wrote are refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the network's results without series are read
    Then the API answers 409
    And the problem is a "network-not-solved"

  Scenario: Results without series of a version the network never held are refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the network's results without series are read at version "0123456789abcdef"
    Then the API answers 404
    And the problem is a "version-not-found"

  Scenario: Results without series of a network that does not exist are refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the results without series of network "ghost" are read
    Then the API answers 404
    And the problem is a "network-not-found"
