# Bound to tests/steps/network_required_features.py, with wordings from
# network_dimensions.py and pypsa_stochastic_solve.py, and run by tests/test_features.py.

Feature: A stored network lists the features a reader must know
  A network that holds stochastic scenarios stores the list "requires", which names the
  feature "dimensions". Conductor works the list out at each save from what the network
  holds. A build refuses to load a stored network whose list names a feature the build
  does not have, and the refusal names the feature.

  Background:
    Given a scenarios project "acme"
    And a scenarios network "n" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=100.0, marginal_cost=50.0

  Scenario: A network with stochastic scenarios stores the list
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios network is saved and loaded again
    Then the stored network "n" requires the feature "dimensions"
    And the loaded network equals the one saved

  Scenario: A network with no stochastic scenarios stores no list
    When the scenarios network is saved and loaded again
    Then the stored network "n" requires no feature

  Scenario: Adding stochastic scenarios adds the list
    Given the scenarios network is saved
    When the scenarios call project.update_dimensions("n", scenarios(low=("Low", 0.25), high=("High", 0.75)), title="Add scenarios") is made
    Then the stored network "n" requires the feature "dimensions"

  Scenario: Removing every dimension removes the list at the next save
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios call project.update_dimensions("n", [], title="Drop the scenarios") is made
    Then the stored network "n" requires no feature

  Scenario: An edit of another part keeps the list
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios call project.write_series("n", {"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}}, title="Write a series") is made
    Then the stored network "n" requires the feature "dimensions"

  Scenario: A copy stores the list
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios call project.copy_network("n", to_project="acme", to_name="m") is made
    Then the stored network "m" requires the feature "dimensions"

  Scenario: A network saved under a new name stores the list
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    When the scenarios network is saved under the new name "m"
    Then the stored network "m" requires the feature "dimensions"

  Scenario: A restore of an earlier version stores the list that version had
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    And the scenarios call project.update_dimensions("n", [], title="Drop the scenarios") was made
    When the first version of the scenarios network is restored
    Then the stored network "n" requires the feature "dimensions"
    And the stored network holds scenarios low "Low" at 0.4 and high "High" at 0.6

  Scenario: An import of a network with stochastic scenarios stores the list
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    When the scenarios network is saved as an import
    Then the stored network "n" requires the feature "dimensions"

  Scenario: The version a solve writes stores the list
    Given the gas price network "g" with its stochastic scenarios
    When the scenarios network is solved
    Then the stochastic solve succeeds with an objective of 139.03
    And the results of the stored network "g" require the feature "dimensions"

  Scenario: A caller cannot set the list
    When the scenarios call net.model.requires = ("attachments",) is made
    Then the scenarios call is refused with AttributeError naming "requires"
    And the scenarios network writes no list of features

  Scenario: A network that needs a feature the build lacks is refused, and the refusal names the feature
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And a newer Conductor saved the scenarios network, which needs the features "dimensions", "attachments"
    When the scenarios call project.get_network("n") is made
    Then the scenarios call is refused with UnknownFeatureError naming "network 'acme/n' needs the feature 'attachments', which this version of Conductor does not have"

  Scenario: Every feature the build lacks is named
    Given a newer Conductor saved the scenarios network, which needs the features "snapshot_periods", "dimensions", "attachments"
    When the scenarios call project.get_network("n") is made
    Then the scenarios call is refused with UnknownFeatureError naming "needs the features 'snapshot_periods' and 'attachments'"

  Scenario: Each read that builds the network refuses it
    Given a newer Conductor saved the scenarios network, which needs the features "attachments"
    When the scenarios call <call> is made
    Then the scenarios call is refused with UnknownFeatureError naming "'attachments'"

    Examples:
      | call                                                              |
      | project.get_network("n")                                          |
      | project.get_network_without_series_values("n")                    |
      | project.get_network_no_series("n").results_model                  |
      | project.copy_network("n", to_project="acme", to_name="m")         |

  Scenario: An earlier version that the build can read still loads
    Given the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And the scenarios network is saved
    And a newer Conductor saved the scenarios network, which needs the features "dimensions", "attachments"
    When the scenarios call project.get_network("n", version_id=project.list_versions("n")[0].version_id) is made
    Then the scenarios call answers a network that holds scenarios low "Low" at 0.4 and high "High" at 0.6

  Scenario: A read of the record alone still answers
    Given a newer Conductor saved the scenarios network, which needs the features "attachments"
    When the scenarios call project.get_network_record("n") is made
    Then the scenarios call answers the record of network "n"
