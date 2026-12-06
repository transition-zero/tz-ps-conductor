# Bound to tests/steps/series_index.py and tests/steps/series_reads.py, and run by
# tests/test_features.py.
#
# The read network is the one series_reads.feature describes. 600 timesteps is past the
# 512 values a stored version keeps in its document, so that network's series are held in
# parquet and the 3-timestep one's in the document; the index reads neither's numbers.

Feature: Listing which series a network holds

  Scenario Outline: The index lists every written series with its length, over <count> timesteps on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over <count> timesteps
    When every series of the read network is written
    Then the API answers 200
    When the series index of the read network is read
    Then the API answers 200
    And the index gives every written series its length
    And the read names the network's current version in its body, not in its ETag

    Examples:
      | backend     | count |
      | versioned   | 3     |
      | versioned   | 600   |
      | unversioned | 3     |
      | unversioned | 600   |

  Scenario: A network with no series lists none
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series index of the read network is read
    Then the API answers 200
    And the read holds exactly ""

  Scenario Outline: The index narrows by type, attribute and component as the read does
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series index of the read network is read with "<query>"
    Then the API answers 200
    And the read holds exactly "<held>"

    Examples:
      | query                                            | held                                                           |
      | type=loads                                       | loads.p_set.demand, loads.p_set.spare                          |
      | attribute=p_set&attribute=p_min_pu               | loads.p_set.demand, loads.p_set.spare, generators.p_min_pu.gas |
      | type=generators&attribute=p_max_pu&component=gas | generators.p_max_pu.gas                                        |
      | component=ghost                                  |                                                                |

  Scenario: An index that names a version is cacheable for good
    Given a running API against an empty unversioned warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the version the write answered is remembered
    And the series index of the read network is read at the remembered version
    Then the API answers 200
    And the response is cacheable for good
    When the series index of the read network is read
    Then the API answers 200
    And the response must be revalidated before it is reused

  Scenario: The index at an earlier version lists that version's series
    Given a running API against an empty versioned warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the version the write answered is remembered
    And the series change {"loads": {"p_set": {"spare": null}}} is sent
    Then the API answers 200
    When the series index of the read network is read
    Then the read holds exactly "loads.p_set.demand, generators.p_max_pu.gas, generators.p_max_pu.wind, generators.p_min_pu.gas"
    When the series index of the read network is read at the remembered version
    Then the API answers 200
    And the index gives every written series its length
    And the read names the remembered version in its body, not in its ETag

  Scenario Outline: The index at a version the network never held is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series index of the read network is read with "version=0123456789abcdef"
    Then the API answers 404
    And the problem is a "version-not-found"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A solved network's index lists its input series and none of its outputs
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the series index of the read network is read
    Then the API answers 200
    And the read holds exactly "loads.p_set.demand"

  Scenario: A url token the framework does not declare is refused by the index
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series index of the read network is read with "type=widgets"
    Then the API answers 422
    And the problem is a "unknown-component-type"

  Scenario: The index of a network that does not exist is refused
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series index of network "ghost" of "acme" is read
    Then the API answers 404
    And the problem is a "network-not-found"
