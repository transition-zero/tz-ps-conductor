# Bound to tests/steps/series_reads.py and run by tests/test_features.py.
#
# The read network is one bus "zone_1" with loads "demand" and "spare" and generators "gas"
# and "wind". Writing its series gives each load a p_set, each generator a p_max_pu and
# "gas" a p_min_pu as well, so a narrowing by attribute keeps a different set from a
# narrowing by type. The p_set of "demand" holds "Infinity" at index 1 and "NaN" at index 2.
#
# 600 timesteps is past the 512 values a stored version keeps in its document, so that
# network's series are read from parquet and the 3-timestep one's from the document.

Feature: Reading a network's input series

  Scenario Outline: A written series reads back as written, non-finite values included, over <count> timesteps
    Given a running API against an empty warehouse
    And project "acme" holds the read network over <count> timesteps
    When every series of the read network is written
    Then the API answers 200
    When the series of the read network are read
    Then the API answers 200
    And the read holds every series as written
    And the read's timesteps are the network's own
    And the read names the network's current version in its body, not in its ETag

    Examples:
      | count |
      | 3     |
      | 600   |

  Scenario Outline: A read narrows by type, attribute and component over <count> timesteps on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over <count> timesteps
    When every series of the read network is written
    And the series of the read network are read with "<query>"
    Then the API answers 200
    And the read holds exactly "<held>"

    Examples:
      | backend     | count | query                                          | held                                                                 |
      | versioned   | 3     | type=loads                                     | loads.p_set.demand, loads.p_set.spare                                |
      | versioned   | 3     | attribute=p_max_pu                             | generators.p_max_pu.gas, generators.p_max_pu.wind                    |
      | versioned   | 3     | attribute=p_set&attribute=p_min_pu             | loads.p_set.demand, loads.p_set.spare, generators.p_min_pu.gas       |
      | versioned   | 3     | component=demand&component=wind                | loads.p_set.demand, generators.p_max_pu.wind                         |
      | versioned   | 3     | type=generators&attribute=p_max_pu&component=gas | generators.p_max_pu.gas                                            |
      | versioned   | 3     | component=ghost                                |                                                                      |
      | unversioned | 3     | type=loads                                     | loads.p_set.demand, loads.p_set.spare                                |
      | unversioned | 3     | attribute=p_max_pu                             | generators.p_max_pu.gas, generators.p_max_pu.wind                    |
      | unversioned | 3     | attribute=p_set&attribute=p_min_pu             | loads.p_set.demand, loads.p_set.spare, generators.p_min_pu.gas       |
      | unversioned | 3     | component=demand&component=wind                | loads.p_set.demand, generators.p_max_pu.wind                         |
      | unversioned | 3     | type=generators&attribute=p_max_pu&component=gas | generators.p_max_pu.gas                                            |
      | unversioned | 3     | component=ghost                                |                                                                      |
      | versioned   | 600   | attribute=p_set&attribute=p_min_pu             | loads.p_set.demand, loads.p_set.spare, generators.p_min_pu.gas       |
      | versioned   | 600   | type=generators&attribute=p_max_pu&component=gas | generators.p_max_pu.gas                                            |
      | unversioned | 600   | attribute=p_set&attribute=p_min_pu             | loads.p_set.demand, loads.p_set.spare, generators.p_min_pu.gas       |
      | unversioned | 600   | type=generators&attribute=p_max_pu&component=gas | generators.p_max_pu.gas                                            |

  Scenario Outline: A read at the current version names it on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the version the write answered is remembered
    And the series of the read network are read at the remembered version
    Then the API answers 200
    And the read holds every series as written
    And the read names the network's current version in its body, not in its ETag

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A read that names a version is cacheable for good
    Given a running API against an empty unversioned warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the version the write answered is remembered
    And the series of the read network are read at the remembered version
    Then the API answers 200
    And the response is cacheable for good
    When the series of the read network are read
    Then the API answers 200
    And the response must be revalidated before it is reused

  Scenario: A read at an earlier version answers that version's series
    Given a running API against an empty versioned warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the version the write answered is remembered
    And the series change {"loads": {"p_set": {"demand": [7.0, 8.0, 9.0]}}} is sent
    Then the API answers 200
    When the series of the read network are read at the remembered version
    Then the API answers 200
    And the read holds every series as written
    And the read names the remembered version in its body, not in its ETag

  Scenario Outline: A read at a version the network never held is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series of the read network are read with "version=0123456789abcdef"
    Then the API answers 404
    And the problem is a "version-not-found"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A read takes a window of the time axis by index over <count> timesteps
    Given a running API against an empty warehouse
    And project "acme" holds the read network over <count> timesteps
    When every series of the read network is written
    And the series of the read network are read with "offset=1&limit=1"
    Then the API answers 200
    And the read's timesteps are "t1"
    And the read gives load "demand" a p_set of "Infinity"
    And the read gives generator "gas" a p_max_pu of 0.25

    Examples:
      | count |
      | 3     |
      | 600   |

  Scenario: A window past the values a document holds is read from parquet at its own positions
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 600 timesteps
    When every series of the read network is written
    And the series of the read network are read with "offset=599&limit=1"
    Then the API answers 200
    And the read's timesteps are "t599"
    And the read gives load "spare" a p_set of 1198
    And the read gives generator "gas" a p_max_pu of 0.25

  Scenario: A window that starts past the last timestep holds no values
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network are read with "offset=5"
    Then the API answers 200
    And the read's timesteps are empty
    And every series of the read is empty

  Scenario: A solved network's read holds its input series and none of its outputs
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the series of the read network are read
    Then the API answers 200
    And the read holds exactly "loads.p_set.demand"

  Scenario: A url token the framework does not declare is refused
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series of the read network are read with "type=widgets"
    Then the API answers 422
    And the problem is a "unknown-component-type"

  Scenario: A network that does not exist is refused
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the series of network "ghost" of "acme" are read
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario: A read leaves no object behind
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network are read
    Then the API answers 200
    And the object store holds no staged object

  Scenario: A read whose query fails answers a problem, not a truncated body
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And every series query fails
    And the series of the read network are read
    Then the API answers 500
    And the problem is a "internal-error"
    And the object store holds no staged object

  Scenario: A read that fails after its first chunk logs the failure with the request's correlation id
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And every series after the first fails as it is read
    And the series of the read network are read, and the stream breaks
    Then the log names the broken read with the request's correlation id
