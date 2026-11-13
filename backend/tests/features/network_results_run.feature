# Bound to tests/steps/network_results_run.py, with wordings from api_lifecycle.py,
# network_derived_values.py, network_timesteps.py and network_version_restores.py, and run
# by tests/test_features.py.

Feature: The run a network's results came from

  Scenario Outline: A solved network names the run that solved it, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is fetched
    Then the network names the run as the source of its results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network that was never solved names no run, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A change of the derived values keeps the run the results came from, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network names the run as the source of its results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: An edit of an input leaves the results with no run, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A change of the time axis leaves the results with no run, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the timesteps of the network are sliced to keep ["t1"]
    And network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A restore of a version that was never solved leaves the results with no run
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "unsolved"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When version "unsolved" of network "baseline" of "acme" is restored
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network names no run as the source of its results
