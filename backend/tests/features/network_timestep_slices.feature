# Bound to tests/steps/network_timestep_slices.py, with wordings from series_reads.py,
# series_patch.py, network_timesteps.py, network_versions.py, write_preconditions.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# The read network of series_reads.feature: loads "demand" and "spare" and generators
# "gas" and "wind", each series different at every position, and "demand" holding
# "Infinity" at index 1 and "NaN" at index 2. Over 600 timesteps its series sit in
# parquet, over 3 in the document. The long slice keeps 598 labels, more than the 512 a
# document holds, and skips one in the middle, so a cut that only shifts fails.

Feature: Slicing a network's time axis

  Scenario Outline: A slice cuts every series at the kept timesteps, over <count> timesteps on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over <count> timesteps
    When every series of the read network is written
    And the network's current version is remembered
    And the timesteps of the network are sliced to keep <keep>
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the ETag names the version the body reports
    And the body reports status "not_run"
    When the series of the read network are read
    Then the read holds every series as written, cut to the kept timesteps
    And the read's timesteps are the kept labels

    Examples:
      | backend     | count | keep                           |
      | versioned   | 3     | ["t0", "t2"]                   |
      | versioned   | 3     | ["t1"]                         |
      | versioned   | 600   | every label but "t0" and "t300" |
      | versioned   | 600   | every third label              |
      | unversioned | 3     | ["t0", "t2"]                   |
      | unversioned | 600   | every label but "t0" and "t300" |
      | unversioned | 600   | every third label              |

  Scenario: A slice is one version, titled as one
    Given a running API against an empty versioned warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the network's current version is remembered
    And the timesteps of the network are sliced to keep ["t0", "t2"]
    And the version the body reports is remembered as "sliced"
    And version "sliced" of network "baseline" of "acme" is read
    Then the version body is titled "slice timesteps"
    And the version "sliced" is the child of the version that was remembered

  Scenario Outline: A network holding no series is sliced the same way on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the timesteps of the network are sliced to keep ["t1"]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports the timesteps ["t1"]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Once sliced the network has no results until it is solved again, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the timesteps of the network are sliced to keep ["t1"]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports status "not_run" and no metadata from a solve
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the snapshots are "t1"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: An edit after a slice does not bring the results from before it back
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the timesteps of the network are sliced to keep ["t1"]
    And a p_set of 25.0 is uploaded for load "demand"
    Then the API answers 200
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"

  Scenario: The results from before a slice stay readable by their version
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the timesteps of the network are sliced to keep ["t1"]
    And the results of the version the run authored are fetched by version
    Then the API answers 200
    And the snapshots are "t0", "t1"

  Scenario Outline: The labels a network holds are kept as they are, writing nothing, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the network's current version is remembered
    And the timesteps of the network are sliced to keep ["t0", "t1", "t2"]
    Then the API answers 200
    And the body names the version that was remembered
    And the ETag names the version the body reports
    And the network is still at the version that was remembered

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A slice the axis cannot take is refused, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the network's current version is remembered
    And the timesteps of the network are sent the slice <body>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal is located at "<location>"
    And the network is still at the version that was remembered

    Examples:
      | case                  | body                              | location    |
      | a label not on it     | {"keep": ["t0", "t9"]}            | body.keep.1 |
      | labels out of order   | {"keep": ["t2", "t0"]}            | body.keep.1 |
      | a repeated label      | {"keep": ["t0", "t0"]}            | body.keep   |
      | nothing kept          | {"keep": []}                      | body.keep   |
      | no keep               | {}                                | body.keep   |
      | another member        | {"keep": ["t0"], "timesteps": []} | body.timesteps |

  Scenario Outline: A slice with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And every series of the read network is written
    And the timesteps of the network are sliced to keep ["t0"] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the network reports the timesteps ["t0", "t1", "t2"]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A slice with a current If-Match is written
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the current version of network "baseline" of "acme" is remembered as "read"
    And the timesteps of the network are sliced to keep ["t0"] if it is still at version "read"
    Then the API answers 200

  Scenario: A refused slice with a stale If-Match answers 412, so the client reads again first
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And every series of the read network is written
    And the timesteps of the network are sliced to keep ["t9"] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: Slicing the axis of a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the timesteps of network "ghost" of "acme" are sliced to keep ["a"]
    Then the API answers 404
    And the problem is a "network-not-found"
