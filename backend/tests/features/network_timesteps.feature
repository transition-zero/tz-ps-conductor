# Bound to tests/steps/network_timesteps.py, with wordings from series_patch.py,
# series_items.py, network_versions.py, network_descriptions.py, write_preconditions.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# The network is the dispatch network of series_patch.feature over "t0" and "t1": bus
# "zone_1", generator "gas", and load "demand" with a static p_set of 30, so it holds no
# input series until a scenario writes one.

Feature: Replacing a network's time axis

  Scenario Outline: A network holding no series takes the axis <axis> in one new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the timesteps of the network are replaced with <axis>
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the network reports the timesteps <axis>

    Examples:
      | backend     | axis              |
      | versioned   | ["t0", "t1", "t2"] |
      | versioned   | ["t1", "t0"]       |
      | versioned   | ["a", "b"]         |
      | versioned   | ["t0"]             |
      | versioned   | []                 |
      | unversioned | ["t0", "t1", "t2"] |
      | unversioned | ["a", "b"]         |

  Scenario: A series written after a replace is held to the new axis
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the timesteps of the network are replaced with ["a", "b", "c"]
    And the series item "loads/p_set/demand" is put as [1.0, 2.0]
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    When the series item "loads/p_set/demand" is put as [1.0, 2.0, 3.0]
    Then the API answers 200
    When the series item "loads/p_set/demand" is read
    Then the item holds [1.0, 2.0, 3.0] over ["a", "b", "c"]

  Scenario: A replace is titled as one
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the timesteps of the network are replaced with ["a", "b"]
    And the version the body reports is remembered as "replaced"
    And version "replaced" of network "baseline" of "acme" is read
    Then the version body is titled "replace timesteps"

  Scenario: A replace saves the title it is given
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the timesteps of the network are replaced with ["a", "b"] titled "Edit time axis"
    And the version the body reports is remembered as "replaced"
    And version "replaced" of network "baseline" of "acme" is read
    Then the version body is titled "Edit time axis"

  Scenario Outline: The axis a network already holds writes nothing, <held>, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When <setup>
    And the network's current version is remembered
    And the timesteps of the network are replaced with ["t0", "t1"]
    Then the API answers 200
    And the body names the version that was remembered
    And the ETag names the version the body reports
    And the network is still at the version that was remembered

    Examples:
      | backend     | held                  | setup                                                      |
      | versioned   | with no series        | the network's current version is remembered                |
      | versioned   | with a series held    | a p_set of 30.0 then 20.0 is uploaded for load "demand"    |
      | unversioned | with no series        | the network's current version is remembered                |
      | unversioned | with a series held    | a p_set of 30.0 then 20.0 is uploaded for load "demand"    |

  Scenario: Labels that name the held times in another form write nothing while a series is held
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over the timesteps ["2013-01-01T00:00:00", "2013-01-01T01:00:00"]
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And the timesteps of the network are replaced with ["2013-01-01 00:00", "2013-01-01 01:00"]
    Then the API answers 200
    And the body names the version that was remembered
    And the network is still at the version that was remembered

  Scenario Outline: Any change to the axis while a series is held is refused, <change>, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And the timesteps of the network are replaced with <axis>
    Then the API answers 409
    And the problem is a "timesteps-have-series"
    And the refusal names the series "Load.demand.p_set"
    And the network is still at the version that was remembered
    When network "baseline" of "acme" is fetched
    Then the network reports the timesteps ["t0", "t1"]

    Examples:
      | backend     | change     | axis              |
      | versioned   | extending  | ["t0", "t1", "t2"] |
      | versioned   | reordering | ["t1", "t0"]       |
      | versioned   | relabelling | ["a", "b"]        |
      | versioned   | cutting    | ["t0"]             |
      | versioned   | emptying   | []                 |
      | unversioned | extending  | ["t0", "t1", "t2"] |
      | unversioned | relabelling | ["a", "b"]        |

  Scenario: Every series in the way is counted, and the first of them are listed
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps with 25 load series
    When the timesteps of the network are replaced with ["a", "b"]
    Then the API answers 409
    And the problem is a "timesteps-have-series"
    And the refusal lists 20 series, each a load's p_set
    And the problem detail says "25 input series"

  Scenario: Removing the series lets the axis change
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the series item "loads/p_set/demand" is deleted
    And the timesteps of the network are replaced with ["a", "b", "c"]
    Then the API answers 200

  Scenario Outline: A solved network holding no input series takes a new axis, and its results are dropped, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the timesteps of the network are replaced with ["t0", "t1"]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports status "not_run" and no metadata from a solve
    And the network reports the timesteps ["t0", "t1"]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A replace with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And the timesteps of the network are replaced with ["a", "b"] if it is still at version "read"
    Then the API answers 200
    When the timesteps of the network are replaced with ["x", "y"] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the network reports the timesteps ["a", "b"]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A refused replace with a stale If-Match answers 412, so the client reads again first
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the timesteps of the network are replaced with ["a", "b"] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario Outline: A body that is not a set of distinct labels is refused, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the timesteps of the network are sent the body <body>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the network is still at the version that was remembered

    Examples:
      | case             | body                                        |
      | a repeated label | {"timesteps": ["t0", "t1", "t0"]}           |
      | a blank label    | {"timesteps": ["t0", " "]}                  |
      | no timesteps     | {}                                          |
      | a null axis      | {"timesteps": null}                         |
      | a number label   | {"timesteps": ["t0", 1]}                    |
      | another member   | {"timesteps": ["t0"], "description": "x"}   |

  Scenario: Replacing the axis of a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the timesteps of network "ghost" of "acme" are replaced with ["a"]
    Then the API answers 404
    And the problem is a "network-not-found"
