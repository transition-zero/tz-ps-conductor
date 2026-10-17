# Bound to tests/steps/network_constraints.py, with wordings from series_patch.py,
# network_versions.py, network_version_comparisons.py, network_version_restores.py,
# network_timesteps.py, component_items.py and api_lifecycle.py, and run by
# tests/test_features.py.
#
# The network is the dispatch network of series_patch.feature over "t0" and "t1".

Feature: A network's custom constraints

  Scenario Outline: A network takes a list of constraints in one new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "gas_cap", "expression": "sum(Generator.p_nom[name=\"gas\"]) <= 500", "description": "Gas stays small"}, {"name": "floor", "expression": "sum(Generator.p_nom) >= 10"}]
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "gas_cap", "expression": "sum(Generator.p_nom[name=\"gas\"]) <= 500", "description": "Gas stays small"}, {"name": "floor", "expression": "sum(Generator.p_nom) >= 10", "description": ""}]

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario: A network created without constraints reports none
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints []

  Scenario: A network is created with its constraints
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "Small"}]
    Then the API answers 201
    And the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "Small"}]
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "Small"}]

  Scenario Outline: A network is not created with constraints a save refuses, <case>
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with the constraints <constraints>
    Then the API answers 422
    And the problem is a "<problem>"
    When network "baseline" of "acme" is fetched
    Then the API answers 404

    Examples:
      | case                     | constraints                                                                                                       | problem             |
      | a strict inequality      | [{"name": "cap", "expression": "sum(Generator.p_nom) > 5"}]                                                       | invalid-constraints |
      | a name repeated in case  | [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "CAP", "expression": "sum(Load.p_set) >= 1"}] | validation-failed   |

  Scenario: A PyPSA network takes constraints
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}]
    Then the API answers 200

  Scenario: A Calliope network refuses constraints at create, at a replace and at a check
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "calliope" framework with the constraints [{"name": "cap", "expression": "sum(flow_cap) <= 5"}]
    Then the API answers 422
    And the problem is a "constraints-not-supported"
    And the problem detail says "Calliope"
    When network "baseline" is created in "acme" on the "calliope" framework
    Then the API answers 201
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(flow_cap) <= 5"}]
    Then the API answers 422
    And the problem is a "constraints-not-supported"
    When the constraints [{"name": "cap", "expression": "sum(flow_cap) <= 5"}] are checked against the network
    Then the API answers 422
    And the problem is a "constraints-not-supported"
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints []

  Scenario: A replace of the constraints is titled as one
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}]
    And the version the body reports is remembered as "replaced"
    And version "replaced" of network "baseline" of "acme" is read
    Then the version body is titled "replace constraints"

  Scenario Outline: The constraints a network already holds write nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}]
    And the network's current version is remembered
    And the clock passes a whole second
    And the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": ""}]
    Then the API answers 200
    And the body names the version that was remembered
    And the ETag names the version the body reports
    And the network is still at the version that was remembered

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: A replace of the constraints with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And the constraints of the network are replaced with [{"name": "first", "expression": "sum(Generator.p_nom) <= 5"}] if it is still at version "read"
    Then the API answers 200
    When the constraints of the network are replaced with [{"name": "second", "expression": "sum(Generator.p_nom) <= 6"}] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "first", "expression": "sum(Generator.p_nom) <= 5", "description": ""}]

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario: An earlier version reports the constraints it held
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "first", "expression": "sum(Generator.p_nom) <= 5"}]
    And the version the body reports is remembered as "first"
    And the constraints of the network are replaced with [{"name": "second", "expression": "sum(Generator.p_nom) <= 6"}]
    And network "baseline" of "acme" is fetched at version "first"
    Then the API answers 200
    And the network reports the constraints [{"name": "first", "expression": "sum(Generator.p_nom) <= 5", "description": ""}]
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "second", "expression": "sum(Generator.p_nom) <= 6", "description": ""}]

  Scenario: Constraints added, removed and changed are compared by name
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "gone", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "kept", "expression": "sum(Generator.p_nom) <= 6", "description": "old"}, {"name": "same", "expression": "sum(Load.p_set) >= 1"}]
    And the version the body reports is remembered as "before"
    And the constraints of the network are replaced with [{"name": "same", "expression": "sum(Load.p_set) >= 1"}, {"name": "kept", "expression": "sum(Generator.p_nom) <= 7", "description": "new"}, {"name": "fresh", "expression": "sum(Generator.p_nom) >= 1"}]
    And the version the body reports is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the constraints is
      """
      {
        "added": [{"name": "fresh", "expression": "sum(Generator.p_nom) >= 1", "description": ""}],
        "removed": [{"name": "gone", "expression": "sum(Generator.p_nom) <= 5", "description": ""}],
        "changed": [
          {
            "name": "kept",
            "fields": [
              {"field": "description", "from": "old", "to": "new"},
              {"field": "expression", "from": "sum(Generator.p_nom) <= 6", "to": "sum(Generator.p_nom) <= 7"}
            ]
          }
        ]
      }
      """
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A restore brings back the constraints of the version it restores
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "kept"}]
    And the version the body reports is remembered as "constrained"
    And the constraints of the network are replaced with []
    And version "constrained" of network "baseline" of "acme" is restored
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "kept"}]

  Scenario Outline: A constraint that does not parse is refused at its position, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "fine", "expression": "sum(Generator.p_nom) >= 5"}, {"name": "broken", "expression": "<expression>"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.1.expression" at position <position>
    And the refusal says "<message>"
    And the problem detail says "broken"
    And the network is still at the version that was remembered

    Examples:
      | case                 | expression                  | position | message                    |
      | a strict inequality  | sum(Generator.p_nom) > 5    | 21       | Use `>=`                   |
      | a missing right side | sum(Generator.p_nom) <=     | 23       | but found the end          |

  Scenario Outline: A list that is not a set of named constraints is refused, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the constraints of the network are sent the body <body>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the network is still at the version that was remembered

    Examples:
      | case             | body                                                                                                                             |
      | a repeated name  | {"constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "cap", "expression": "sum(Load.p_set) >= 1"}]} |
      | a name repeated in another case | {"constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "Cap", "expression": "sum(Load.p_set) >= 1"}]} |
      | a blank name     | {"constraints": [{"name": " ", "expression": "sum(Generator.p_nom) <= 5"}]}                                                      |
      | no expression    | {"constraints": [{"name": "cap"}]}                                                                                               |
      | a blank expression | {"constraints": [{"name": "cap", "expression": ""}]}                                                                           |
      | another member   | {"constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "sense": "<="}]}                                     |
      | no constraints   | {}                                                                                                                               |

  Scenario: A repeated constraint name is refused at the list
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the constraints of the network are sent the body {"constraints": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}, {"name": "cap", "expression": "sum(Load.p_set) >= 1"}]}
    Then the API answers 422
    And the refusal locates "body.constraints"
    And the refusal says "cap"

  Scenario: A framework that does not take constraints refuses them
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "plain-fw" that takes no constraints
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(x) <= 5"}]
    Then the API answers 422
    And the problem is a "constraints-not-supported"
    And the problem detail says "plain-fw"
    And the network is still at the version that was remembered

  Scenario Outline: A solved network takes constraints, and its results are dropped, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports status "not_run" and no metadata

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: The version a run authors keeps the network's constraints, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator.p) <= 500"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored of network "baseline" of "acme" is fetched
    Then the API answers 200
    And the body reports status "succeeded"
    And the network reports the constraints [{"name": "cap", "expression": "sum(Generator.p) <= 500", "description": ""}]

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario: Replacing the constraints of a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the constraints of network "ghost" of "acme" are replaced with []
    Then the API answers 404
    And the problem is a "network-not-found"
