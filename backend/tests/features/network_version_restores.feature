# Bound to tests/steps/network_version_restores.py, with steps from api_lifecycle.py,
# network_versions.py, network_version_comparisons.py, component_batches.py,
# component_items.py, network_descriptions.py, network_timestep_slices.py, series_patch.py,
# series_reads.py and write_preconditions.py, and run by tests/test_features.py.
#
# A restored version is checked against the old one with the comparison, not field by
# field: a value such as a NaN reads back as null whichever version holds it.

Feature: Restoring an earlier version of a network

  Scenario: An earlier version is restored on top of the current one
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "original"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}, {"op": "delete", "type": "loads", "name": "demand"}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "edited"
    And version "original" of network "baseline" of "acme" is restored if it is still at version "edited"
    Then the API answers 200
    And the ETag names the version the body reports
    And the version body derives from version "edited"
    And the version body was restored from version "original"
    When the version the body reports is remembered as "restored"
    Then the current version of network "baseline" of "acme" is version "restored"
    When versions "original" and "restored" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison finds no difference
    When versions "edited" and "restored" of network "baseline" of "acme" are compared
    Then the comparison of the components is
      """
      {
        "generators": {
          "added": [],
          "removed": [],
          "changed": [{"name": "gas", "fields": [{"field": "p_nom", "from": 150.0, "to": 100.0}]}]
        },
        "loads": {
          "added": [{"name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}}],
          "removed": [],
          "changed": []
        }
      }
      """

  Scenario: A restore brings back the input series of the version it restores
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    Then the API answers 200
    When the current version of network "baseline" of "acme" is remembered as "uploaded"
    And a p_set of 35.0 then 25.0 is uploaded for load "demand"
    Then the API answers 200
    When a p_max_pu of 0.5 then 0.75 is uploaded for generator "gas"
    Then the API answers 200
    When version "uploaded" of network "baseline" of "acme" is restored
    Then the API answers 200
    When the series of network "baseline" of "acme" are read
    Then the API answers 200
    And the read holds exactly "loads.p_set.demand"
    And the read gives load "demand" a p_set of 30 then 20

  Scenario: A run's version on a side branch is restored on top of the current one
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    Given the current version of network "baseline" of "acme" is set aside as "overtaken" by a save from its parent
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And the version the body reports is remembered as "edited"
    And version "overtaken" of network "baseline" of "acme" is restored
    Then the API answers 200
    And the version body derives from version "edited"
    And the body reports status "not_run"
    When the version the body reports is remembered as "restored"
    And versions "overtaken" and "restored" of network "baseline" of "acme" are compared
    Then the API answers 200
    And the comparison finds no difference

  Scenario: A restored version holds no results, and the network reports not_run
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And version "solved" of network "baseline" of "acme" is restored
    Then the API answers 200
    And the body reports status "not_run"
    When the version the body reports is remembered as "restored"
    And network "baseline" of "acme" is fetched
    Then the network reports status "not_run" and no metadata from a solve
    When the results of version "restored" of network "baseline" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"

  # The solved version is restored, so the time axis is the solve's and only the restore
  # stands between the network and those results.
  Scenario: The network's results stop at a restore, and an earlier solve is still read by its version
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And version "solved" of network "baseline" of "acme" is restored
    Then the API answers 200
    When {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}]} is sent as a batch to "acme"/"baseline"
    And the results of network "baseline" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"
    When the results of version "solved" of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results are those of version "solved"

  # The edit after the second solve makes the read walk back past it: a walk that did not
  # stop at the solve would reach the restore beneath it.
  Scenario: The network's results come back once a solve after the restore succeeds
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And version "solved" of network "baseline" of "acme" is restored
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved again"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 120.0}}]} is sent as a batch to "acme"/"baseline"
    And the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results are those of version "solved again"

  # The solve read the restored version, so the restore is beneath it even though the
  # solve's version is now on a side branch.
  Scenario: A solve after the restore still answers once it is overtaken
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the version the run authored is remembered as "solved"
    And {"operations": [{"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}]} is sent as a batch to "acme"/"baseline"
    And version "solved" of network "baseline" of "acme" is restored
    Then the API answers 200
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    Given the current version of network "baseline" of "acme" is set aside as "overtaken" by a save from its parent
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results are those of version "overtaken"

  Scenario: A restored version is titled after the version it restores
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And version "first" of network "baseline" of "acme" is restored
    Then the API answers 200
    And the version body is titled "Restore v1: create network"
    And the version body is described by its request note

  Scenario: A restored version takes the title and description sent
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And version "first" of network "baseline" of "acme" is restored with {"title": "Back to the empty network", "description": "Starting again"}
    Then the API answers 200
    And the version body is titled "Back to the empty network"
    And the version body is described as "Starting again"

  Scenario Outline: A restore titled <case> is refused
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And the current version of network "baseline" of "acme" is remembered as "current"
    And version "first" of network "baseline" of "acme" is restored with <body>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal is located at "body.title"
    And the current version of network "baseline" of "acme" is version "current"

    Examples:
      | case                | body                         |
      | with a blank        | {"title": "  "}              |
      | over two lines      | {"title": "Restore\\nagain"} |

  Scenario Outline: Restoring the current version writes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is restored
    Then the API answers 200
    And the ETag names the version the body reports
    And the version body is version "current"
    And the current version of network "baseline" of "acme" is version "current"
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds <count> versions

    Examples:
      | backend     | count |
      | versioned   | 4     |
      | unversioned | 1     |

  Scenario Outline: Restoring the current version writes nothing whatever a stale If-Match says, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And network "baseline" of "acme" is described as "For the 2030 run"
    And the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is restored if it is still at version "read"
    Then the API answers 200
    And the ETag names the version the body reports
    And the version body is version "current"
    And the current version of network "baseline" of "acme" is version "current"
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds <count> versions

    Examples:
      | backend     | count |
      | versioned   | 5     |
      | unversioned | 1     |

  # An unversioned warehouse holds no version but the current one, whose restore writes
  # nothing, so only a versioned one has a restore to guard.
  Scenario: A restore whose If-Match is stale is refused
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And the current version of network "baseline" of "acme" is remembered as "read"
    And network "baseline" of "acme" is described as "For the 2030 run"
    And the current version of network "baseline" of "acme" is remembered as "current"
    And version "first" of network "baseline" of "acme" is restored if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    And the current version of network "baseline" of "acme" is version "current"

  Scenario Outline: Restoring a version id the network does not hold is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version id "no-such-version" of network "baseline" of "acme" is restored
    Then the API answers 404
    And the problem is a "version-not-found"
    And the current version of network "baseline" of "acme" is version "current"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  # An unversioned warehouse keeps one version, so a version written over is no longer held.
  Scenario: An unversioned warehouse refuses to restore a version it no longer holds
    Given a running API against an empty unversioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is described as "For the 2030 run"
    And the current version of network "baseline" of "acme" is remembered as "after"
    And version "before" of network "baseline" of "acme" is restored
    Then the API answers 404
    And the problem is a "version-not-found"
    And the current version of network "baseline" of "acme" is version "after"

  Scenario: Restoring a version of a network the project does not hold is refused
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When version id "no-such-version" of network "elsewhere" of "acme" is restored
    Then the API answers 404
    And the problem is a "network-not-found"
