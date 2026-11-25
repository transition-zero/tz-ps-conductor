# Bound to tests/steps/network_derived_values.py, with wordings from series_patch.py,
# network_versions.py, network_version_comparisons.py, network_version_restores.py,
# network_timesteps.py, network_constraints.py, pypsa_constraint_solve.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# The network is the dispatch network that series_patch.py builds over "t0" and "t1", or the
# dispatch network of api_lifecycle.feature, whose objective is 1500.

Feature: A network's derived values

  Scenario Outline: A network takes a list of derived values in one new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the derived values of the network are replaced with [{"name": "gas_out", "expression": "sum(supply(Generator[\"gas\"]))", "unit": "MWh", "description": "Gas over the horizon"}, {"name": "price", "expression": "Bus.marginal_price"}]
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the network reports the derived values [{"name": "gas_out", "expression": "sum(supply(Generator[\"gas\"]))", "unit": "MWh", "description": "Gas over the horizon"}, {"name": "price", "expression": "Bus.marginal_price", "unit": "", "description": ""}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A network created without derived values reports none
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When network "baseline" of "acme" is fetched
    Then the network reports the derived values []

  Scenario: A replace of the derived values is titled as one
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}]
    And the version the body reports is remembered as "replaced"
    And version "replaced" of network "baseline" of "acme" is read
    Then the version body is titled "replace derived values"

  Scenario: A replace of the derived values saves the title it is given
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}] titled "Add custom statistic out"
    And the version the body reports is remembered as "replaced"
    And version "replaced" of network "baseline" of "acme" is read
    Then the version body is titled "Add custom statistic out"

  Scenario Outline: The derived values a network already holds write nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}]
    And the network's current version is remembered
    And the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)", "unit": "", "description": ""}]
    Then the API answers 200
    And the body names the version that was remembered
    And the network is still at the version that was remembered

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A replace of the derived values with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And the derived values of the network are replaced with [{"name": "first", "expression": "sum(Generator.p)"}] if it is still at version "read"
    Then the API answers 200
    When the derived values of the network are replaced with [{"name": "second", "expression": "sum(Generator.p)"}] if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the network reports the derived values [{"name": "first", "expression": "sum(Generator.p)", "unit": "", "description": ""}]

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A solved network keeps its results through a change of its derived values on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}]
    And the version the body reports is remembered as "derived"
    And network "baseline" of "acme" is fetched
    Then the network reports status "succeeded"
    And the network reports an objective of 1500.0 in its metadata
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results name the version remembered as "derived"
    And the objective is 1500.0
    And generator "gas" reports a p of 30.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A change of the derived values keeps a solve's run values
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the constraints of the network are replaced with [{"name": "gas_floor", "expression": "Generator.p_nom >= 40"}]
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results report the constraints [{"name": "gas_floor", "value": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 40.0, "values": null}]}, "slack": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 0.0, "values": null}]}, "dual": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 10.0, "values": null}]}, "binding": {"dimensions": ["components"], "rows": [{"component_type": "Generator", "component": "gas", "total": 1.0, "values": null}]}}]

  Scenario: Derived values added, removed and changed are compared by name
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are replaced with [{"name": "gone", "expression": "sum(Generator.p)"}, {"name": "kept", "expression": "sum(Generator.p)", "unit": "MWh"}, {"name": "same", "expression": "capex()"}]
    And the version the body reports is remembered as "before"
    And the derived values of the network are replaced with [{"name": "same", "expression": "capex()"}, {"name": "kept", "expression": "max(Generator.p)", "unit": "MW"}, {"name": "fresh", "expression": "opex()"}]
    And the version the body reports is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the derived_values is
      """
      {
        "added": [{"name": "fresh", "expression": "opex()", "unit": "", "description": ""}],
        "removed": [{"name": "gone", "expression": "sum(Generator.p)", "unit": "", "description": ""}],
        "changed": [
          {
            "name": "kept",
            "fields": [
              {"field": "expression", "from": "sum(Generator.p)", "to": "max(Generator.p)"},
              {"field": "unit", "from": "MWh", "to": "MW"}
            ]
          }
        ]
      }
      """
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A restore brings back the derived values of the version it restores
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are replaced with [{"name": "out", "expression": "sum(Generator.p)", "unit": "MWh", "description": "kept"}]
    And the version the body reports is remembered as "derived"
    And the derived values of the network are replaced with []
    And version "derived" of network "baseline" of "acme" is restored
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports the derived values [{"name": "out", "expression": "sum(Generator.p)", "unit": "MWh", "description": "kept"}]

  Scenario Outline: A derived value the check refuses is refused at its position, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the derived values of the network are replaced with [{"name": "fine", "expression": "sum(Generator.p)"}, {"name": "broken", "expression": "<expression>"}]
    Then the API answers 422
    And the problem is a "invalid-derived-values"
    And the refusal locates "body.derived_values.1.expression" from <position> to <end>
    And the refusal says "<message>"
    And the problem detail says "broken"
    And the network is still at the version that was remembered

    Examples:
      | case                      | expression                 | position | end      | message                                                    |
      | a comparison              | sum(Generator.p) <= 5      | 17       | 19       | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | an unknown attribute      | Generator.p_nim            | 10       | 15       | Generator.p_nim                                            |
      | a measure of an attribute | supply(Generator.p)        | 0        | 19       | `supply` takes components, or nothing for all of them.     |
      | a condition outside count | sum(Generator.p > 1)       | 4        | 19       | A condition can be used only inside `count`, `mean` or `where`. |
      | where with no value       | where(Generator.p > 1)     | 0        | 22       | `where` takes a condition and one or two values.           |

  Scenario Outline: A list that is not a set of named derived values is refused, <case>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the derived values of the network are sent the body <body>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the network is still at the version that was remembered

    Examples:
      | case                            | body                                                                                                                  |
      | a repeated name                 | {"derived_values": [{"name": "out", "expression": "sum(Generator.p)"}, {"name": "out", "expression": "capex()"}]}     |
      | a name repeated in another case | {"derived_values": [{"name": "out", "expression": "sum(Generator.p)"}, {"name": "OUT", "expression": "capex()"}]}     |
      | a blank name                    | {"derived_values": [{"name": " ", "expression": "sum(Generator.p)"}]}                                                 |
      | a blank expression              | {"derived_values": [{"name": "out", "expression": ""}]}                                                               |
      | another member                  | {"derived_values": [{"name": "out", "expression": "sum(Generator.p)", "kind": "number"}]}                             |
      | no derived values               | {}                                                                                                                    |

  Scenario: A repeated derived value name is refused at the list
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network are sent the body {"derived_values": [{"name": "out", "expression": "sum(Generator.p)"}, {"name": "Out", "expression": "capex()"}]}
    Then the API answers 422
    And the refusal locates "body.derived_values"
    And the refusal says "out"

  Scenario: Replacing the derived values of a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the derived values of network "ghost" of "acme" are replaced with []
    Then the API answers 404
    And the problem is a "network-not-found"
