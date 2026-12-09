# Bound to tests/steps/series_patch.py and run by tests/test_features.py.
#
# The network these scenarios build is the dispatch network of api_lifecycle.feature -
# one bus "zone_1", a 30 MW load and a 100 MW generator priced at 50 per MWh - over the
# two timesteps "t0" and "t1". Uploading a p_set of 30 then 20 for the load makes the
# generator follow it, so the objective is 50 * 50 and its dispatch differs between the
# two timesteps.
#
# A solve is how a scenario reads an uploaded series back: a component body never
# carries one, because a series travels in the network-level parameters list.

Feature: Changing per-timestep series with a JSON body

  Scenario: An uploaded series becomes a new version of the network
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    And the change answers a version the network did not hold before

  Scenario: The uploaded network solves, and its dispatch follows the series
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the snapshots are "t0", "t1"
    And generator "gas" reports a p of 30.0 then 20.0

  Scenario: An upload drops the results of the solve before it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports status "not_run" and no metadata from a solve

  Scenario: An upload naming a component the network has not got is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "ghost"
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Load.ghost.p_set"
    And the refusal says "'ghost' is not a component of this network"

  Scenario: An upload naming an attribute that cannot vary is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_nom of 30.0 then 20.0 is uploaded for generator "gas"
    Then the API answers 422
    And the refusal names the series "Generator.gas.p_nom"
    And the refusal says "takes no series for 'p_nom'"

  Scenario: An upload naming an attribute that holds the NUL character is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the network's current version is remembered
    And the series change {"loads": {"p_set\u0000x": {"demand": [30.0, 20.0]}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal says "holds the NUL character"
    And the network is still at the version that was remembered

  Scenario: An upload whose length is not the timestep count is refused, naming both
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 is uploaded for load "demand"
    Then the API answers 422
    And the refusal says "1 value(s) and this network has 2 timestep(s)"

  Scenario: A body in another media type is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand" as "text/csv"
    Then the API answers 415
    And the problem is a "unsupported-media-type"

  Scenario: A change saves the title and description it is given
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}} is sent with "title=Edit%20demand&description=Pasted%20from%20a%20sheet"
    Then the API answers 200
    When the version the body reports is remembered as "written"
    And version "written" of network "baseline" of "acme" is read
    Then the version body is titled "Edit demand"
    And the version body is described as "Pasted from a sheet"

  Scenario Outline: A change left untitled keeps the server's title and request note: "<query>"
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}} is sent with "<query>"
    Then the API answers 200
    When the version the body reports is remembered as "written"
    And version "written" of network "baseline" of "acme" is read
    Then the version body is titled "<title>"
    And the version body is described by its request note

    Examples:
      | query                      | title         |
      |                            | update series |
      | description=%20            | update series |
      | title=Edit&description=    | Edit          |

  Scenario Outline: A change with a blank title or one with a line break is refused: "<query>"
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}} is sent with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "query.title"
    And the network is still at the version that was remembered

    Examples:
      | query               |
      | title=%20           |
      | title=one%0Atwo     |

  Scenario: A refused upload leaves the network as it was and no object behind
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a p_set of 30.0 then 20.0 is uploaded for load "ghost"
    Then the API answers 422
    And the network is still at the version that was remembered
    And the object store holds no staged object

  Scenario: An upload the client abandons part way leaves no object behind
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the client stops sending the body part way through
    Then the API answers 500
    And the network is still at the version that was remembered
    And the object store holds no staged object

  Scenario: An upload that succeeds leaves no object behind either
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    And the object store holds no staged object

  Scenario: A null removes the series, and the solve stops following it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the p_set series of load "demand" is removed with null
    Then the API answers 200
    And the change answers a version the network did not hold before
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p of 0.0 then 0.0

  Scenario: An empty list removes the series the same way
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the p_set series of load "demand" is removed with an empty list
    Then the API answers 200
    And the change answers a version the network did not hold before

  Scenario: A series the body does not name is carried forward
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When a p_max_pu of 1.0 then 1.0 is uploaded for generator "gas"
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p of 30.0 then 20.0

  Scenario: A written series replaces the static value rather than hiding it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    Then the load body for "demand" carries a p_set of 30.0
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    And the load body for "demand" carries no p_set

  Scenario: Removing a series leaves the attribute unset, not back at the static
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the p_set series of load "demand" is removed with null
    Then the API answers 200
    And the load body for "demand" carries no p_set

  Scenario: A network in the unassigned project takes a series change
    Given a running API against an empty warehouse
    And the unassigned project holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded to project "_unassigned" for load "demand"
    Then the API answers 200
    And the change answers a version of network "baseline" in project "_unassigned"

  Scenario: A removal naming a component the network has not got is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the p_set series of load "ghost" is removed with null
    Then the API answers 422
    And the refusal names the series "Load.ghost.p_set"

  Scenario: A url token the framework does not declare is refused, in the caller's spelling
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"widgets": {"p_set": {"demand": null}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "widgets.demand.p_set"

  Scenario: A null inside a series is refused, located on that series
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, null]}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Load.demand.p_set"
    And the refusal says "holds null at timestep index 1"

  Scenario: A series the body names twice is refused, located on that series
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0], "demand": null}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Load.demand.p_set"
    And the refusal says "names this series 2 times"

  Scenario: A change that names no series is refused and writes no version
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series change {} is sent
    Then the API answers 422
    And the problem is a "malformed-series-change"
    And the network is still at the version that was remembered

  Scenario: An empty body is refused and writes no version
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When an empty body is sent as the series change
    Then the API answers 422
    And the problem is a "malformed-series-change"
    And the network is still at the version that was remembered

  Scenario Outline: A value that is not a number is refused, located on that series: <value>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series change {"loads": {"p_set": {"demand": [30.0, <value>]}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Load.demand.p_set"
    And the refusal says "not a number at timestep index 1"
    And the network is still at the version that was remembered

    Examples:
      | value     |
      | true      |
      | false     |
      | "1.5"     |
      | "inf"     |
      | "nan"     |
      | "high"    |
      | [20.0]    |
      | {"a": 1}  |

  Scenario: The three non-finite spellings are taken as numbers
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": ["Infinity", "-Infinity"]}}} is sent
    Then the API answers 200
    When the series change {"loads": {"p_set": {"demand": ["NaN", 1]}}} is sent
    Then the API answers 200

  Scenario: A body that is not a series patch is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": 30.0}}} is sent
    Then the API answers 422
    And the problem is a "malformed-series-change"

  Scenario: A body that is not JSON is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": is sent
    Then the API answers 422
    And the problem is a "malformed-series-change"

  Scenario: A change that writes the values held makes no version and names each series unchanged
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}, "generators": {"p_max_pu": {"gas": [1.0, 0.5]}}} is sent
    Then the API answers 200
    When the network's current version is remembered
    And the network's versions are counted
    And the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}, "generators": {"p_max_pu": {"gas": [1.0, 0.5]}}} is sent
    Then the API answers 200
    And the change answers the remembered version, not created, with its ETag
    And the change names as changed: nothing
    And the change names as unchanged: generators.gas.p_max_pu, loads.demand.p_set
    And the network holds as many versions as were counted

  Scenario: A change where one of several series differs writes one version holding that series
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}, "generators": {"p_max_pu": {"gas": [1.0, 0.5]}}} is sent
    Then the API answers 200
    When the network's current version is remembered
    And the network's versions are counted
    And the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}, "generators": {"p_max_pu": {"gas": [1.0, 0.25]}}} is sent
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the change answers a created version whose parent is the remembered one
    And the change names as changed: generators.gas.p_max_pu
    And the change names as unchanged: loads.demand.p_set
    And the network holds one version more than were counted
    And the generators series p_max_pu of "gas" reads 1.0 then 0.25
    And the loads series p_set of "demand" reads 30.0 then 20.0

  Scenario: Removing a series the component does not hold changes nothing
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the p_max_pu series of generator "gas" is removed with null
    Then the API answers 200
    And the change answers the remembered version, not created, with its ETag
    And the change names as unchanged: generators.gas.p_max_pu

  Scenario: Removing a static value changes the network, though no series was held
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the p_set series of load "demand" is removed with null
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the change names as changed: loads.demand.p_set

  Scenario: Writing a series equal to the static value it replaces is a change
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a p_set of 30.0 then 30.0 is uploaded for load "demand"
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the change names as changed: loads.demand.p_set

  Scenario Outline: A series written again unchanged is unchanged: <series>
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": <series>}}} is sent
    Then the API answers 200
    When the network's current version is remembered
    And the series change {"loads": {"p_set": {"demand": <series>}}} is sent
    Then the API answers 200
    And the change answers the remembered version, not created, with its ETag
    And the change names as unchanged: loads.demand.p_set

    Examples:
      | series                    |
      | ["NaN", 1.0]              |
      | ["Infinity", "-Infinity"] |
      | [0.1, 0.30000000000000004] |

  Scenario Outline: A series that differs in any value is changed: <first> then <second>
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series change {"loads": {"p_set": {"demand": <first>}}} is sent
    Then the API answers 200
    When the network's current version is remembered
    And the series change {"loads": {"p_set": {"demand": <second>}}} is sent
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the change names as changed: loads.demand.p_set

    Examples:
      | first          | second                     |
      | [0.1, 0.3]     | [0.1, 0.30000000000000004] |
      | ["NaN", 1.0]   | [0.0, 1.0]                 |
      | ["Infinity", 1.0] | ["-Infinity", 1.0]      |

  Scenario: A change that changes nothing answers the current version, even at a stale If-Match
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the series change {"loads": {"p_set": {"demand": [30.0, 20.0]}}} is sent at the remembered version
    Then the API answers 200
    And the change names as unchanged: loads.demand.p_set
    And the change answers the network's current version, not created

  Scenario: A change that changes something is refused at a stale If-Match
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the series change {"loads": {"p_set": {"demand": [30.0, 25.0]}}} is sent at the remembered version
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: A change that changes nothing keeps the results of the solve before it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    And the change names as unchanged: loads.demand.p_set
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports status "succeeded"
