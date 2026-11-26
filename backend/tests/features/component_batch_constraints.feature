# Bound to steps in component_batch_constraints.py, component_batches.py,
# component_batches_with_series.py, network_constraints.py, component_items.py,
# series_patch.py, network_versions.py and write_preconditions.py, and run by
# tests/test_features.py.
#
# A batch's `constraints`, when sent, replaces the network's custom constraints in the
# version the batch writes, and is checked after the last operation. The network is the
# dispatch network of series_patch.feature: bus "zone_1", load "demand" and generator "gas",
# over the two timesteps "t0" and "t1".

Feature: Custom constraints in a component batch

  Scenario Outline: Components and constraints land as one write on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network writes the warehouse takes are counted
    When the network's versions are counted
    And {"operations": [{"op": "create", "type": "generators", "name": "wind", "body": {"bus": "zone_1", "p_nom": 50.0}}], "constraints": [{"name": "wind_cap", "expression": "sum(Generator[name=\"wind\"].p_nom) <= 80", "description": "Wind stays small"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    And the batch answers "Generator wind"
    And the version the body reports is the current version of network "baseline" of "acme"
    And the warehouse took 1 network write
    And the network holds <versions>
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "wind_cap", "expression": "sum(Generator[name=\"wind\"].p_nom) <= 80", "description": "Wind stays small"}]

    Examples:
      | backend     | versions                           |
      | versioned   | one version more than were counted |
      | unversioned | as many versions as were counted   |

  Scenario Outline: Constraints alone land as one write on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network writes the warehouse takes are counted
    When {"operations": [], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    And the ETag names the version the body reports
    And the version the body reports is the current version of network "baseline" of "acme"
    And the warehouse took 1 network write
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500", "description": ""}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A batch without constraints keeps the ones the version holds
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500", "description": ""}]

  Scenario: An empty list of constraints removes every constraint
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints []

  Scenario: The constraints a network already holds, and no operation, write nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]
    And the network's current version is remembered
    And {"operations": [], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500", "description": ""}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    And the body names the version that was remembered
    And the network is still at the version that was remembered

  Scenario Outline: A batch is titled for what it changes: <case>
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When <body> is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "<title>"

    Examples:
      | case                       | body                                                                                                                                                                    | title                                     |
      | constraints alone          | {"operations": [], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]}                                                                       | replace constraints                       |
      | components and constraints | {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} | edit 1 component and replace constraints |

  Scenario: A batch that sends the constraints the network holds is titled for its components alone
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "batched"
    And version "batched" of network "baseline" of "acme" is read
    Then the version body is titled "edit 1 component"

  # A constraint that reads a generator's carrier is refused while the generator names a
  # carrier the network does not hold.
  Scenario: The constraints are checked against the network the operations leave
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 200
    And the response is served as application/json
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0", "description": ""}]
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "carrier" as "gas"

  Scenario: A batch whose operations leave a constraint naming nothing is refused at the constraint
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    And the network's current version is remembered
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 17 to 24
    And the network is still at the version that was remembered

  Scenario Outline: A batch's constraints lose to a save that lands while the batch is applied, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the constraints of "acme"/"baseline" become [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400"}] just before the next batch writes
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}], "constraints": [{"name": "mine", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400", "description": ""}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A batch sent with series loses to a save of the constraints that lands while it is applied, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the constraints of "acme"/"baseline" become [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400"}] just before the next batch writes
    When {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400", "description": ""}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A batch sent with the series and constraints it read loses to a save of the constraints that lands meanwhile, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_max_pu of 0.25 then 0.75 is uploaded for generator "gas"
    And the constraints of "acme"/"baseline" become [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400"}] just before the next batch writes
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A batch sent with series loses to a delete that lands while it is applied, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When generator "gas" of "acme"/"baseline" is deleted just before the next batch writes
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A form that changes nothing, sent with the If-Match it read, answers 412 when a save has landed since
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_max_pu of 0.25 then 0.75 is uploaded for generator "gas"
    And the current version of network "baseline" of "acme" is remembered as "read"
    And the constraints of "acme"/"baseline" become [{"name": "theirs", "expression": "sum(Generator.p_nom) <= 400"}] just before the next batch writes
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "read"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"

  Scenario: A batch with constraints whose read another save overtook is refused, though its If-Match names the current version
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "now"
    And the next batch reads version "old" of "acme"/"baseline" as the current one
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline", if it is still at version "now"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 40.0

  Scenario: A form with constraints whose read another save overtook is refused, though its If-Match names the current version
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "now"
    And the next batch reads version "old" of "acme"/"baseline" as the current one
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "now"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 40.0

  Scenario: A required reference left naming nothing is answered 422 whatever If-Match names, with constraints
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}], "constraints": []} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[0].bus"

  Scenario: A form's required reference left naming nothing is answered 422 whatever If-Match names, with constraints
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "read"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[0].bus"

  Scenario: A required reference left naming nothing is answered 422 though another save overtook the batch's read
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And the current version of network "baseline" of "acme" is remembered as "now"
    And the next batch reads version "old" of "acme"/"baseline" as the current one
    And {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}], "constraints": []} is sent as a batch to "acme"/"baseline", if it is still at version "now"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[0].bus"

  Scenario Outline: A form with constraints and an unreadable series loses to a delete that lands after its base is checked, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When generator "gas" of "acme"/"baseline" is deleted after the next form checks its base, before it reads its upload
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": "unreadable"}}}
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A form that changes nothing reports the version it read, though its If-Match was stale before the read
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_max_pu of 0.25 then 0.75 is uploaded for generator "gas"
    And the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "old"
    Then the API answers 200
    And the response is served as application/json
    And the version the body reports is the current version of network "baseline" of "acme"

  Scenario Outline: A batch sent with an unreadable series loses to a delete that lands while it is applied, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When generator "gas" of "acme"/"baseline" is deleted just before the next batch writes
    And {"operations": [], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": "unreadable"}}}
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "version-conflict"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A batch with constraints, sent with an If-Match stale before its read, writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}], "constraints": []} is sent as a batch to "acme"/"baseline", if it is still at version "old"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"
    And the problem detail names version "old" as the If-Match
    And the problem detail names the current version of network "baseline" of "acme" as the one it is at
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "p_nom" as 100.0

  Scenario: A form that would change something, sent with an If-Match stale before its read, writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "old"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}], "constraints": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "old"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"
    And the problem detail names version "old" as the If-Match
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "p_nom" as 100.0

  Scenario: A form without constraints whose series cannot be read is refused as unreadable whatever If-Match names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": "unreadable"}}}, if it is still at version "read"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "malformed-series-change"

  Scenario: A batch without constraints that leaves a held constraint naming nothing is refused at it whatever If-Match names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    And the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}]} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 17 to 24

  Scenario: A form without constraints that leaves a held constraint naming nothing is refused at it whatever If-Match names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": [{"op": "create", "type": "carriers", "name": "gas"}, {"op": "update", "type": "generators", "name": "gas", "body": {"carrier": "gas"}}], "constraints": [{"name": "co2", "expression": "Generator[\"gas\"].carrier.co2_emissions >= 0"}]} is sent as a batch to "acme"/"baseline"
    And the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"carrier": null}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "read"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 17 to 24

  Scenario: A form without constraints whose required reference names nothing answers 412 to a stale If-Match, as before constraints
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [{"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}, if it is still at version "read"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"

  Scenario Outline: A constraint with an error refuses the whole batch, located at the constraint, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}], "constraints": [{"name": "fine", "expression": "sum(Generator.p_nom) >= 5"}, {"name": "broken", "expression": "sum(Generator.p_nom) > 5"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.1.expression" from 21 to 22
    And the refusal says "Use `>=`"
    And the network is still at the version that was remembered
    When "generators/gas" of "acme"/"baseline" is looked up in its type's list
    Then the listed component carries "marginal_cost" as 50.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A stale If-Match is answered before a constraint's refusal
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And "generators/gas" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 40.0}
    And {"operations": [], "constraints": [{"name": "broken", "expression": "sum(Generator.p_nom) > 5"}]} is sent as a batch to "acme"/"baseline", if it is still at version "read"
    Then the API answers 412
    And the response is served as application/problem+json
    And the problem is a "precondition-failed"
    And the problem detail names version "read" as the If-Match

  Scenario: A form with no operation and no constraints is refused as an empty batch
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When {"operations": []} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
    And the refusal locates "body.batch.operations"
    And the refusal says "List should have at least 1 item after validation, not 0"

  Scenario: A framework that takes no constraints refuses a batch that carries some
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "plain-fw" that takes no constraints
    And the network's current version is remembered
    When {"operations": [], "constraints": [{"name": "cap", "expression": "sum(X.x) <= 5"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "constraints-not-supported"
    And the network is still at the version that was remembered

  Scenario Outline: A batch's constraints that are not a set of named constraints are refused, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When <body> is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
    And the refusal locates "<location>"

    Examples:
      | case                     | body                                                                                                                                   | location                     |
      | a name repeated in case  | {"operations": [], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "CAP", "expression": "sum(Load.p_set) >= 1"}]} | body.constraints             |
      | a blank expression       | {"operations": [], "constraints": [{"name": "cap", "expression": ""}]}                                                                 | body.constraints.0.expression |
      | no operation, null list  | {"operations": [], "constraints": null}                                                                                                | body.constraints             |
      | an operation, null list  | {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}], "constraints": null}          | body.constraints             |

  Scenario Outline: Components, their series and constraints land as one write on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network writes the warehouse takes are counted
    When the network's versions are counted
    And {"operations": [{"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1", "p_nom": 50.0}}], "constraints": [{"name": "solar_cap", "expression": "sum(Generator[name=\"solar\"].p_nom) <= 80"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}}
    Then the API answers 200
    And the response is served as application/json
    And the warehouse took 1 network write
    And the network holds <versions>
    And the generators series p_max_pu of "solar" reads 0.25 then 0.75
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "solar_cap", "expression": "sum(Generator[name=\"solar\"].p_nom) <= 80", "description": ""}]

    Examples:
      | backend     | versions                           |
      | versioned   | one version more than were counted |
      | unversioned | as many versions as were counted   |

  Scenario: Constraints and series alone land as one write
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network writes the warehouse takes are counted
    When {"operations": [], "constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 200
    And the response is served as application/json
    And the warehouse took 1 network write
    And the generators series p_max_pu of "gas" reads 0.25 then 0.75
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500", "description": ""}]

  Scenario: A constraint with an error refuses a batch sent with series, and nothing is written
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When {"operations": [], "constraints": [{"name": "broken", "expression": "sum(Generator.p_nom) > 5"}]} is sent as a batch to "acme"/"baseline" with the series {"generators": {"p_max_pu": {"gas": [0.25, 0.75]}}}
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 21 to 22
    And the network is still at the version that was remembered
