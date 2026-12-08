# Bound to tests/steps/output_series_reads.py, series_patch.py, series_reads.py,
# component_writes_without_series.py and api_lifecycle.py, and run by tests/test_features.py.
#
# The solved network is the dispatch network over 2 timesteps, with a p_set uploaded for
# its load and solved by the real solver. The gapped network is solved by a stub solver
# that reports generator "gas" a p of 30.0 then NaN over "now" and "later", which
# `GET …/results` leaves out whole and the output reads keep.

Feature: Reading the output series a solve wrote

  Scenario Outline: Paged output reads give the series results gives, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the network's results are read and remembered
    And the output series are read one timestep at a time
    Then every page answers 200 and names the network's current version in its body
    And the pages joined hold exactly the series the results hold
    When the output index is read
    Then the API answers 200
    And the output index lists exactly the series the results hold, each 2 long
    When the series of the read network are read
    Then the read holds exactly "loads.p_set.demand"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A series holding a value that is not a finite number is read whole
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output series are read with "type=generators&attribute=p"
    Then the API answers 200
    And the output read's timesteps are "now, later"
    And the output read gives generators "gas" a p of [30.0, "NaN"]
    When the output series item "generators/p/gas" is read
    Then the API answers 200
    And the output item holds [30.0, "NaN"]
    When the output CSV of generators "gas" p is downloaded at the current version
    Then the API answers 200
    And the answer is a CSV attachment named "generators-p.csv"
    And the file's header is "timestep,gas [MW]"
    And the file's rows are "now,30, later,NaN"

  Scenario Outline: The output <read> of a network no solve wrote is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the output <read> is requested
    Then the API answers 409
    And the problem is a "network-not-solved"

    Examples:
      | read                                |
      | series                              |
      | index                               |
      | series item "generators/p/gas"      |
      | CSV of generators "gas" p           |

  Scenario Outline: The output <read> of a network no solve wrote is refused, star or not
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the output <read> is requested, naming a star
    Then the API answers 409
    And the problem is a "network-not-solved"

    # The CSV read takes no If-None-Match, so it has no star row of its own.
    Examples:
      | read                                |
      | series                              |
      | index                               |
      | series item "generators/p/gas"      |

  Scenario Outline: With no version, the output <read> answers the current version, which an edit leaves unsolved
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's current version is remembered
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the output <read> is requested
    Then the API answers 409
    And the problem is a "network-not-solved"
    When the output <read> is requested at the remembered version
    Then the API answers 200
    And the read names the remembered version in its body, not in its ETag

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |

  Scenario Outline: An output <read> revalidated with the ETag it was served answers 304
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output <read> is requested
    Then the API answers 200
    When the response is kept as the earlier output read
    And the output <read> is requested, naming the earlier ETag
    Then the API answers 304
    And the response carries no body

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |

  Scenario: An output read revalidated after a new solve answers the new version
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output series is requested
    Then the API answers 200
    When the response is kept as the earlier output read
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output series is requested, naming the earlier ETag
    Then the API answers 200

  Scenario Outline: A read that names a version is cacheable for good: <read>
    Given a running API against an empty unversioned warehouse whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's current version is remembered
    And the output <read> is requested at the remembered version
    Then the API answers 200
    And the response is cacheable for good
    When the response is kept as the earlier output read
    And the output <read> is requested at the remembered version, naming the earlier ETag
    Then the API answers 304
    And the response is cacheable for good
    When the output <read> is requested
    Then the API answers 200
    And the response must be revalidated before it is reused

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |

  # PostgreSQL numbers a network's versions from 1 again once it is deleted and created
  # again, so there the URL of an earlier read answers the new network; git does not.
  Scenario Outline: A version id a recreated network gives again was never cacheable for good: <read>
    Given a running API against an empty versioned warehouse whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's current version is remembered
    And the output <read> is requested at the remembered version
    And the response is kept as the earlier output read
    And network "baseline" of "acme" is deleted
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output <read> is requested at the remembered version, naming the earlier ETag
    Then the earlier output read was cacheable for good only if its version id was not given again

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |

  # PostgreSQL reads @latest as the current version and git refuses it, so this holds
  # whatever the status: no answer to @latest is cacheable for good.
  Scenario Outline: A read that names @latest is not cacheable for good: <read>
    Given a running API against an empty versioned warehouse whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output <read> is requested at version "@latest"
    Then the response is not cacheable for good

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |

  Scenario: The output CSV gives no column to a component that holds no output series
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    And the network also holds generator "idle" on bus "zone_1"
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output CSV of generators "gas, idle" p is downloaded at the current version
    Then the API answers 200
    And the file's header is "timestep,gas [MW]"

  Scenario: The output CSV names the version it was written at
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the network's current version is remembered
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the output CSV of generators "gas" p is requested at the remembered version
    Then the API answers 200
    And the ETag names the remembered version
    And the file's rows are "now,30, later,NaN"

  Scenario Outline: An output series item no solve wrote is not found: <path>
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And a full load of a network is refused from here on
    And the output series item "<path>" is read
    Then the API answers 404
    And the problem is a "<problem>"

    Examples:
      | path               | problem                  |
      | generators/q/gas   | series-not-found         |
      | loads/p/demand     | series-not-found         |
      | generators/p/ghost | component-not-found      |
      | widgets/p/gas      | component-type-not-found |

  Scenario: A held output series item is read without a full load of the network
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And a full load of a network is refused from here on
    And the output series item "generators/p/gas" is read
    Then the API answers 200
    And the output item holds [30.0, "NaN"]

  Scenario Outline: The output <read> at a version the network never held is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the output <read> is requested at version "0123456789abcdef"
    Then the API answers 404
    And the problem is a "version-not-found"

    Examples:
      | backend     | read                           |
      | versioned   | series                         |
      | versioned   | index                          |
      | versioned   | series item "generators/p/gas" |
      | versioned   | CSV of generators "gas" p      |
      | unversioned | series                         |
      | unversioned | CSV of generators "gas" p      |

  Scenario Outline: The output <read> of a network that does not exist is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the output <read> of network "ghost" is requested
    Then the API answers 404
    And the problem is a "network-not-found"

    Examples:
      | read                           |
      | series                         |
      | index                          |
      | series item "generators/p/gas" |
      | CSV of generators "gas" p      |

  Scenario Outline: A url token the framework does not declare is refused by the output <read>
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output <read> is requested with "type=widgets"
    Then the API answers 422
    And the problem is a "unknown-component-type"

    Examples:
      | read   |
      | series |
      | index  |

  Scenario: An output read leaves no object behind
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the output series are read with "type=generators"
    Then the API answers 200
    And the object store holds no staged object
