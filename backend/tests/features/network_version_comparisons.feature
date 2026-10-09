# Bound to tests/steps/network_version_comparisons.py, with steps from api_lifecycle.py,
# network_versions.py, component_batches.py, component_items.py, network_descriptions.py,
# network_component_counts.py and network_timestep_slices.py, and run by
# tests/test_features.py.
#
# A comparison is read off the two versions' stored documents. The first scenario and the
# series one refuse to build a network model or read a series' values once their versions
# are written.

Feature: Comparing two versions of a network

  Scenario: Components added, removed and changed are compared field by field
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0, "marginal_cost": null}}, {"op": "delete", "type": "loads", "name": "demand"}, {"op": "create", "type": "generators", "name": "wind", "body": {"bus": "zone_1", "p_nom": 80.0}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "after"
    And building a network model is refused from here on
    And reading a series' values is refused from here on
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison runs from version "before" to version "after"
    And the comparison of the components is
      """
      {
        "generators": {
          "added": [{"name": "wind", "body": {"bus": "zone_1", "p_nom": 80.0}}],
          "removed": [],
          "changed": [
            {
              "name": "gas",
              "fields": [
                {"field": "marginal_cost", "from": 50.0, "to": null},
                {"field": "p_nom", "from": 100.0, "to": 150.0}
              ]
            }
          ]
        },
        "loads": {
          "added": [],
          "removed": [{"name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}}],
          "changed": []
        }
      }
      """
    And the comparison counts 1 added, 1 removed and 1 changed

  Scenario: A curve and a port family's member are compared as field values
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "power"}, {"op": "create", "type": "buses", "name": "heat"}, {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "power", "capital_cost": {"0": 0.0, "500": 4.0}}}, {"op": "create", "type": "links", "name": "chp", "body": {"bus0": "power", "bus1": "heat"}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "before"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"capital_cost": {"0": 0.0, "500": 5.0}}}, {"op": "update", "type": "links", "name": "chp", "body": {"bus2": "power", "efficiency2": 0.25}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {
        "generators": {
          "added": [],
          "removed": [],
          "changed": [
            {
              "name": "gas",
              "fields": [
                {"field": "capital_cost", "from": {"0.0": 0.0, "500.0": 4.0}, "to": {"0.0": 0.0, "500.0": 5.0}}
              ]
            }
          ]
        },
        "links": {
          "added": [],
          "removed": [],
          "changed": [
            {
              "name": "chp",
              "fields": [
                {"field": "bus2", "from": null, "to": "power"},
                {"field": "efficiency2", "from": null, "to": 0.25}
              ]
            }
          ]
        }
      }
      """

  Scenario: A component added with a curve shows the curve in its body
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "power"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "before"
    And {"operations": [{"op": "create", "type": "generators", "name": "gas", "body": {"bus": "power", "capital_cost": {"0": 0.0, "500": 4.0}}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {
        "generators": {
          "added": [{"name": "gas", "body": {"bus": "power", "capital_cost": {"0.0": 0.0, "500.0": 4.0}}}],
          "removed": [],
          "changed": []
        }
      }
      """

  Scenario: A non-finite value is compared as the sentinel it is stored as
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline"
    When {"operations": [{"op": "create", "type": "buses", "name": "power"}, {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "power", "p_nom_max": "Infinity"}}, {"op": "create", "type": "generators", "name": "coal", "body": {"bus": "power", "p_nom_max": "Infinity"}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "before"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom_max": 500.0, "e_sum_min": "-Infinity"}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {
        "generators": {
          "added": [],
          "removed": [],
          "changed": [
            {
              "name": "gas",
              "fields": [
                {"field": "e_sum_min", "from": null, "to": "-Infinity"},
                {"field": "p_nom_max", "from": "Infinity", "to": 500.0}
              ]
            }
          ]
        }
      }
      """

  Scenario: A type stored in another casing is the same type
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" stored with components typed Bus, bus
    When the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is saved with components typed BUS, Bus, Bus
    And the current version of network "baseline" of "acme" is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {"buses": {"added": [{"name": "c2", "body": {}}], "removed": [], "changed": []}}
      """

  Scenario: A type the framework does not declare is left out
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" stored with components typed Bus, Widget
    When the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is saved with components typed Bus, Widget, Widget
    And the current version of network "baseline" of "acme" is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison finds no difference

  Scenario: Input series are compared by identity and length, and the time axis by its labels
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with generators "gas", "wind" over 600 timesteps
    And a p_max_pu series is written for generators "gas", "wind" of network "baseline" of "acme"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And the timesteps of network "baseline" of "acme" are cut to the first 520
    And the p_max_pu series of generator "wind" is taken out of network "baseline" of "acme"
    And a p_min_pu series is written for generators "gas" of network "baseline" of "acme"
    And the current version of network "baseline" of "acme" is remembered as "after"
    And building a network model is refused from here on
    And reading a series' values is refused from here on
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the series is
      """
      {
        "added": [{"type": "generators", "attribute": "p_min_pu", "component": "gas", "length": 520}],
        "removed": [{"type": "generators", "attribute": "p_max_pu", "component": "wind", "length": 600}],
        "changed": [
          {"type": "generators", "attribute": "p_max_pu", "component": "gas", "from_length": 600, "to_length": 520}
        ]
      }
      """
    And the comparison of the timesteps is
      """
      {
        "changed": true,
        "from": {"count": 600, "first": "t0", "last": "t599"},
        "to": {"count": 520, "first": "t0", "last": "t519"}
      }
      """
    And the comparison of the components is
      """
      {}
      """
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: A timestep relabelled in the middle of the time axis is a change
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" stored with components typed Bus
    When network "baseline" of "acme" is saved over the timesteps "t0", "t1", "t2" with components typed Bus
    And the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is saved over the timesteps "t0", "noon", "t2" with components typed Bus
    And the current version of network "baseline" of "acme" is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the timesteps is
      """
      {
        "changed": true,
        "from": {"count": 3, "first": "t0", "last": "t2"},
        "to": {"count": 3, "first": "t0", "last": "t2"}
      }
      """
    And the comparison of the components is
      """
      {}
      """

  Scenario: A changed description is compared
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is described as "For the 2030 run"
    And the current version of network "baseline" of "acme" is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the description is
      """
      {"changed": true, "from": "", "to": "For the 2030 run"}
      """
    And the comparison counts 0 added, 0 removed and 0 changed

  Scenario: Two versions on sibling branches are compared
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And the current version of network "baseline" of "acme" is set aside as "abandoned" by a save from its parent
    When the current version of network "baseline" of "acme" is remembered as "current"
    And versions "abandoned" and "current" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {
        "loads": {
          "added": [],
          "removed": [{"name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}}],
          "changed": []
        }
      }
      """

  Scenario: A run's version differs from the version it solved only by results, which are left out
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "input"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved"
    And versions "input" and "solved" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison of the components is
      """
      {}
      """
    And the comparison of the series is
      """
      {"added": [], "removed": [], "changed": []}
      """

  Scenario Outline: A version compared with itself has no difference on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And versions "current" and "current" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison runs from version "current" to version "current"
    And the comparison finds no difference

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: A comparison naming a version the network does not hold is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is compared with version id "no-such-version"
    Then the API answers 404
    And the problem is a "version-not-found"

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  # A file-backed warehouse keeps one version, so a version written over is no longer held.
  Scenario: A file-backed warehouse refuses a version it no longer holds
    Given a running API against an empty file-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is described as "For the 2030 run"
    And the current version of network "baseline" of "acme" is remembered as "after"
    And versions "before" and "after" of network "baseline" of "acme" are compared
    Then the API answers 404
    And the problem is a "version-not-found"

  Scenario Outline: A comparison missing <missing> is refused
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the comparison of network "baseline" of "acme" is asked for with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal is located at "query.<missing>"

    Examples:
      | missing | query     |
      | from    | to=abc    |
      | to      | from=abc  |
