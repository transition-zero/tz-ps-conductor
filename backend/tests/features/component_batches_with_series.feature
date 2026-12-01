# Bound to steps in component_batches_with_series.py, component_batches.py,
# component_items.py, series_patch.py, series_items.py, network_versions.py and
# write_preconditions.py, and run by tests/test_features.py.
#
# `POST …/components:batch` also takes a multipart form: a `batch` part, the JSON a batch
# takes alone, then an optional `series` part, the body `PATCH …/series` takes. Both are
# written as one version. The series part names each component as the batch leaves it.
#
# The network is the dispatch network of series_patch.feature: bus "zone_1", load "demand"
# and generator "gas", over the two timesteps "t0" and "t1".

Feature: Components and their series in one request

  Scenario Outline: Components the batch creates, renames and deletes, and their series, land as one write on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network writes the warehouse takes are counted
    When the network's versions are counted
    And {"operations": [{"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1", "p_nom": 50.0}}, {"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}, {"op": "delete", "type": "generators", "name": "gas"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}, "loads": {"p_set": {"city": [30.0, 20.0]}}}
    Then the API answers 200
    And the batch answers "Generator solar", "Load city", nothing
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    And the warehouse took 1 network write
    And the network holds <versions>
    And the generators series p_max_pu of "solar" reads 0.25 then 0.75
    And the loads series p_set of "city" reads 30.0 then 20.0

    Examples:
      | backend     | versions                             |
      | versioned   | one version more than were counted   |
      | unversioned | as many versions as were counted     |

  Scenario Outline: A series of a component the batch deletes is refused, and nothing is written, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [{"op": "delete", "type": "generators", "name": "gas"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}}
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Generator.gas.p_max_pu"
    And the network is still at the version that was remembered
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 50.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A series named by the name the batch renames away from is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": [30.0, 20.0]}}}
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Load.demand.p_set"
    And the network is still at the version that was remembered

  Scenario: A series carried by a renamed component is replaced under its new name
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"city": [10.0, 5.0]}}}
    Then the API answers 200
    And the loads series p_set of "city" reads 10.0 then 5.0

  Scenario Outline: A value that replaces a series the request removes is written in its place, as one write, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's versions are counted
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the network holds <versions>
    And the load body for "demand" carries a p_set of 5
    When the series item "loads/p_set/demand" is read
    Then the API answers 404
    And the problem is a "series-not-found"

    Examples:
      | backend     | versions                           |
      | versioned   | one version more than were counted |
      | unversioned | as many versions as were counted   |

  Scenario Outline: A value for a series the request <fate> is refused, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series <series>
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "operations[0].p_set"
    And the refusal says "remove the series in the same request or leave out the value"
    And the network is still at the version that was remembered

    Examples:
      | fate   | series                                            |
      | keeps  | {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}} |
      | writes | {"loads": {"p_set": {"demand": [1.0, 2.0]}}}      |

  Scenario: Every value for a series the request keeps is located
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a q_set of 3.0 then 2.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0, "q_set": 1.0}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}}
    Then the API answers 422
    And the refusal locates "operations[0].p_set", "operations[0].q_set" in that order

  Scenario: A value for a series the request keeps is answered 412 under a stale If-Match
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the current version of network "baseline" of "acme" is remembered as "before"
    And a q_set of 3.0 then 2.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}}, if it is still at version "before"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: A value for a series the request keeps is answered 412 when another writer lands while the series part is read
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the current version of network "baseline" of "acme" is remembered as "read"
    And another writer deletes generator "gas" of "acme"/"baseline" once, as the series change starts
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"q_set": {"demand": [1.0, 2.0]}}}, if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario: A value the batch sets and then clears leaves only the removal
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}, {"op": "update", "type": "loads", "name": "demand", "body": {"p_set": null}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the load body for "demand" carries no p_set
    When the series item "loads/p_set/demand" is read
    Then the API answers 404

  Scenario: A value set before a rename replaces the series removed under the new name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}, {"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"city": null}}}
    Then the API answers 200
    And the load body for "city" carries a p_set of 5
    When the series item "loads/p_set/city" is read
    Then the API answers 404
    And the problem is a "series-not-found"

  Scenario: A removal under a name the batch gives another component does not answer for the renamed one
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}, {"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}, {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1"}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "operations[0].p_set"
    And the network is still at the version that was remembered

  Scenario: A value set for a component the batch then deletes goes with it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}, {"op": "delete", "type": "loads", "name": "demand"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}}
    Then the API answers 200
    When "loads/demand" of "acme"/"baseline" is looked up in its type's list
    Then the type's list holds no such component

  Scenario: A value a component the batch makes again sets replaces the series removed under its name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}, {"op": "delete", "type": "loads", "name": "demand"}, {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 7.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the load body for "demand" carries a p_set of 7
    When the series item "loads/p_set/demand" is read
    Then the API answers 404

  Scenario: A value an update sets on a component the batch made again replaces the series removed under its name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "delete", "type": "loads", "name": "demand"}, {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1"}}, {"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 7.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the load body for "demand" carries a p_set of 7
    When the series item "loads/p_set/demand" is read
    Then the API answers 404

  Scenario: A text value a component the batch made again sets replaces the series removed under its name
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Tech" at "techs" with a text or series field "mode"
    And project "acme" holds network "baseline" on "stub-fw" over 2 timesteps with tech "ccgt"
    When the series item "techs/mode/ccgt" is put as [0.5, 1.0]
    And {"operations": [{"op": "delete", "type": "techs", "name": "ccgt"}, {"op": "create", "type": "techs", "name": "ccgt", "body": {"mode": "baseload"}}]} is sent as a batch to "acme"/"baseline" with the series {"techs": {"mode": {"ccgt": null}}}
    Then the API answers 200
    When "techs/ccgt" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "mode" as "baseload"
    When the series item "techs/mode/ccgt" is read
    Then the API answers 404

  Scenario Outline: A request that replaced a series, sent again, changes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    And the network's versions are counted
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the network holds as many versions as were counted
    And the load body for "demand" carries a p_set of 5

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A request sent again after another writer landed is a conflict, not a change that writes nothing
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    And another writer deletes generator "gas" of "acme"/"baseline" once, as the series change starts
    And {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"p_set": 5.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 409
    And the problem is a "version-conflict"

  Scenario: A value for a series of an attribute the framework does not declare replaces it when the batch makes its component again
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Tech" at "techs" with a text or series field "mode"
    And project "acme" holds network "baseline" on "stub-fw" over 2 timesteps with tech "ccgt"
    When the series item "techs/custom/ccgt" is put as [0.5, 1.0]
    Then the API answers 200
    When {"operations": [{"op": "delete", "type": "techs", "name": "ccgt"}, {"op": "create", "type": "techs", "name": "ccgt", "body": {"custom": "baseload"}}]} is sent as a batch to "acme"/"baseline" with the series {"techs": {"custom": {"ccgt": null}}}
    Then the API answers 200
    When "techs/ccgt" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "custom" as "baseload"
    When the series item "techs/custom/ccgt" is read
    Then the API answers 404

  Scenario: A value a created component sets stays when the request removes a series under its name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "loads", "name": "city", "body": {"bus": "zone_1", "p_set": 7.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"city": null}}}
    Then the API answers 200
    And the load body for "city" carries a p_set of 7

  Scenario: A text value replaces the series the request removes
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Tech" at "techs" with a text or series field "mode"
    And project "acme" holds network "baseline" on "stub-fw" over 2 timesteps with tech "ccgt"
    When the series item "techs/mode/ccgt" is put as [0.5, 1.0]
    And {"operations": [{"op": "update", "type": "techs", "name": "ccgt", "body": {"mode": "baseload"}}]} is sent as a batch to "acme"/"baseline" with the series {"techs": {"mode": {"ccgt": null}}}
    Then the API answers 200
    When "techs/ccgt" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "mode" as "baseload"
    When the series item "techs/mode/ccgt" is read
    Then the API answers 404

  Scenario: A removal in a request that sets no value for its attribute drops the value too
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"q_set": 1.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": null}}}
    Then the API answers 200
    And the load body for "demand" carries no p_set

  Scenario: A removal under a renamed component's new name drops the value it carries
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"city": null}}}
    Then the API answers 200
    And the load body for "city" carries no p_set

  Scenario: A stale If-Match refuses the whole request
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "before"
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": [10.0, 5.0]}}}, if it is still at version "before"
    Then the API answers 412
    And the problem is a "precondition-failed"
    And the network is still at the version that was remembered

  Scenario: A series refused under a stale If-Match is answered 412, so the client reads first
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "before"
    And a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And {"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"ghost": [10.0, 5.0]}}}, if it is still at version "before"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario Outline: A request that changes nothing writes no version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And the network's current version is remembered
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 50.0}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": [30.0, 20.0]}}}
    Then the API answers 200
    And the body reports the version that was remembered
    And the network is still at the version that was remembered

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A form without a series part is a batch alone
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a form batch to "acme"/"baseline"
    Then the API answers 200
    And the batch answers "Bus b"
    And the version the body reports is the current version of network "baseline" of "acme"

  Scenario: Parts sent as files are read as parts sent as fields are
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1"}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}} as files
    Then the API answers 200
    And the generators series p_max_pu of "solar" reads 0.25 then 0.75

  Scenario: A batch titled and described in its part titles and describes the version
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"title": "Add solar", "description": "With its profile", "operations": [{"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1"}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}}
    And the version the body reports is remembered as "written"
    And version "written" of network "baseline" of "acme" is read
    Then the version body is titled "Add solar"
    And the version body is described as "With its profile"

  Scenario: A refused operation is located as the batch locates it, and no series is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}, {"op": "update", "type": "buses", "name": "nowhere", "body": {}}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": [10.0, 5.0]}}}
    Then the API answers 404
    And the problem is a "component-not-found"
    And the refusal locates "operations[1].name"
    And the problem detail starts with "operations[1]"
    And the network is still at the version that was remembered

  Scenario: A series part that is not a series change is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [{"op": "create", "type": "buses", "name": "b"}]} is sent as a batch to "acme"/"baseline" with the series [1.0, 2.0]
    Then the API answers 422
    And the problem is a "malformed-series-change"
    And the network is still at the version that was remembered

  Scenario Outline: A form the route cannot read is refused at the part that fails: <form>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When a form <form> is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "<location>"
    And the network is still at the version that was remembered

    Examples:
      | form                                         | location                  |
      | with no batch part                            | body.batch                |
      | whose series part comes before its batch part | body.series              |
      | whose batch part is not JSON                 | body.batch                |
      | whose batch part holds no operations         | body.batch.operations     |
      | whose batch part has a blank title           | body.batch.title          |

  Scenario Outline: A components change the network no longer fits is 409 version-conflict on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And another writer deletes generator "gas" of "acme"/"baseline" just before each series write
    When {"operations": [{"op": "delete", "type": "generators", "name": "gas"}]} is sent as a batch to "acme"/"baseline" with the series {"loads": {"p_set": {"demand": [10.0, 5.0]}}}
    Then the API answers 409
    And the problem is a "version-conflict"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A request under an If-Match that loses to another writer is answered 412, as the JSON batch is: <refusal>
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And another writer deletes generator "gas" of "acme"/"baseline" just before each series write
    When the current version of network "baseline" of "acme" is remembered as "before"
    And <batch> is sent as a batch to "acme"/"baseline" with the series <series>, if it is still at version "before"
    Then the API answers 412
    And the problem is a "precondition-failed"

    Examples:
      | refusal                    | batch                                                                   | series                                             |
      | a components change refused | {"operations": [{"op": "delete", "type": "generators", "name": "gas"}]} | {"loads": {"p_set": {"demand": [10.0, 5.0]}}}       |
      | a series refused            | {"operations": [{"op": "create", "type": "buses", "name": "b"}]}        | {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}}  |
