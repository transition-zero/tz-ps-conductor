# Bound to tests/steps/network_copies.py and run by tests/test_features.py.
#
# The baseline network is created with three timesteps and a description, given the
# dispatch components one request each, and then given a load and a generator series, so
# it holds five versions: the create, the bus, the generator, the load and the series.
# Version 4 holds every component and no series, which tells a copy at it from a copy at
# the current version.

Feature: Copying a network under a new name

  Scenario: A copy at the current version holds what the source holds
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When the current version of network "baseline" of "acme" is remembered as "source"
    And network "baseline" of "acme" is copied as "scenario-a"
    Then the API answers 201
    And the Location header reads "/api/projects/acme/networks/scenario-a"
    And the network body names "scenario-a" in project "acme"
    And network "scenario-a" of "acme" holds what network "baseline" of "acme" held at version "source"

  Scenario: A copy at a named version holds what the source held then
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When version 4 of network "baseline" of "acme" is remembered as "before-series"
    And network "baseline" of "acme" is copied as "scenario-a" at version "before-series"
    Then the API answers 201
    And network "scenario-a" of "acme" holds what network "baseline" of "acme" held at version "before-series"
    And network "scenario-a" of "acme" holds no series

  Scenario: Copying leaves the source as it was
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When the current version of network "baseline" of "acme" is remembered as "source"
    And network "baseline" of "acme" is copied as "scenario-a"
    Then the API answers 201
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds 5 versions
    And network "baseline" of "acme" is still at version "source"

  Scenario: A copy goes into another project, under a name the source's project already holds
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When project "elsewhere" is created
    And the current version of network "baseline" of "acme" is remembered as "source"
    And network "baseline" of "acme" is copied as "baseline" into "elsewhere"
    Then the API answers 201
    And the Location header reads "/api/projects/elsewhere/networks/baseline"
    And the network body names "baseline" in project "elsewhere"
    And network "baseline" of "elsewhere" holds what network "baseline" of "acme" held at version "source"

  Scenario: A copy goes into the unassigned project
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When the current version of network "baseline" of "acme" is remembered as "source"
    And network "baseline" of "acme" is copied as "loose" into "_unassigned"
    Then the API answers 201
    And the Location header reads "/api/projects/_unassigned/networks/loose"
    And the network body names "loose" in project "_unassigned"
    And network "loose" of "_unassigned" holds what network "baseline" of "acme" held at version "source"

  Scenario: A copy of a solved version holds no results
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is copied as "scenario-a"
    Then the API answers 201
    And the network reports status "not_run" and no metadata from a solve
    When the results of network "scenario-a" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200

  Scenario: The copy's first version names its source, and a later version does not
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When project "elsewhere" is created
    And version 4 of network "baseline" of "acme" is remembered as "before-series"
    And network "baseline" of "acme" is copied as "scenario-a" into "elsewhere" at version "before-series"
    And network "scenario-a" of "elsewhere" is described as "changed since"
    And every version of network "scenario-a" of "elsewhere" is listed
    Then the first listed version was copied from version "before-series" of network "baseline" of "acme"
    And no listed version after the first was copied from anything

  Scenario: A copy of a network in the unassigned project names that project as on the wire
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "loose" is created in "_unassigned" on the "pypsa" framework
    And the current version of network "loose" of "_unassigned" is remembered as "source"
    And network "loose" of "_unassigned" is copied as "kept" into "acme"
    Then the API answers 201
    When every version of network "kept" of "acme" is listed
    Then the first listed version was copied from version "source" of network "loose" of "_unassigned"

  Scenario: The copy's first version is titled after the source version by default
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When network "baseline" of "acme" is copied as "scenario-a"
    And every version of network "scenario-a" of "acme" is listed
    Then the first listed version is titled "Copy of baseline v5"
    And the first listed version is described by its request note

  Scenario: A blank description sent leaves the copy's first version described by its request note
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When network "baseline" of "acme" is copied with {"name": "scenario-a", "description": " "}
    Then the API answers 201
    And the network reports description "The source's own description"
    When every version of network "scenario-a" of "acme" is listed
    Then the first listed version is described by its request note

  Scenario: The copy and its first version take the description sent
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When network "baseline" of "acme" is copied with {"name": "scenario-a", "title": "High demand", "description": "Demand up a tenth"}
    Then the API answers 201
    And the network reports description "Demand up a tenth"
    When every version of network "scenario-a" of "acme" is listed
    Then the first listed version is titled "High demand"
    And the first listed version is described as "Demand up a tenth"

  Scenario Outline: A copy is refused when <case>, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When project "elsewhere" is created
    And network "taken" is created in "elsewhere" on the "pypsa" framework
    And network "<network>" of "<project>" is copied with <body>
    Then the API answers <status>
    And the problem is a "<slug>"

    Examples:
      | backend     | case                                      | project | network  | body                                            | status | slug              |
      | versioned   | the source network does not exist         | acme    | ghost    | {"name": "scenario-a"}                          | 404    | network-not-found |
      | versioned   | the source project does not exist         | nowhere | baseline | {"name": "scenario-a"}                          | 404    | project-not-found |
      | versioned   | the version does not exist                | acme    | baseline | {"name": "scenario-a", "version_id": "no-such"} | 404    | version-not-found |
      | versioned   | the destination project does not exist    | acme    | baseline | {"name": "scenario-a", "project": "nowhere"}    | 404    | project-not-found |
      | versioned   | the name is taken in the source's project | acme    | baseline | {"name": "baseline"}                            | 409    | network-exists    |
      | versioned   | the name is taken in the destination      | acme    | baseline | {"name": "taken", "project": "elsewhere"}       | 409    | network-exists    |
      | versioned   | the name cannot be addressed              | acme    | baseline | {"name": "north/south"}                         | 422    | validation-failed |
      | versioned   | no name is sent                           | acme    | baseline | {"project": "elsewhere"}                        | 422    | validation-failed |
      | versioned   | the title is blank                        | acme    | baseline | {"name": "scenario-a", "title": " "}            | 422    | validation-failed |
      | versioned   | the title holds a line break              | acme    | baseline | {"name": "scenario-a", "title": "one\\ntwo"}    | 422    | validation-failed |
      | versioned   | the body names another field              | acme    | baseline | {"name": "scenario-a", "framework": "pypsa"}    | 422    | validation-failed |
      | unversioned | the source network does not exist         | acme    | ghost    | {"name": "scenario-a"}                          | 404    | network-not-found |
      | unversioned | the source project does not exist         | nowhere | baseline | {"name": "scenario-a"}                          | 404    | project-not-found |
      | unversioned | the version does not exist                | acme    | baseline | {"name": "scenario-a", "version_id": "no-such"} | 404    | version-not-found |
      | unversioned | the destination project does not exist    | acme    | baseline | {"name": "scenario-a", "project": "nowhere"}    | 404    | project-not-found |
      | unversioned | the name is taken in the source's project | acme    | baseline | {"name": "baseline"}                            | 409    | network-exists    |
      | unversioned | the name is taken in the destination      | acme    | baseline | {"name": "taken", "project": "elsewhere"}       | 409    | network-exists    |
      | unversioned | the name cannot be addressed              | acme    | baseline | {"name": "north/south"}                         | 422    | validation-failed |
      | unversioned | no name is sent                           | acme    | baseline | {"project": "elsewhere"}                        | 422    | validation-failed |
      | unversioned | the title is blank                        | acme    | baseline | {"name": "scenario-a", "title": " "}            | 422    | validation-failed |
      | unversioned | the title holds a line break              | acme    | baseline | {"name": "scenario-a", "title": "one\\ntwo"}    | 422    | validation-failed |
      | unversioned | the body names another field              | acme    | baseline | {"name": "scenario-a", "framework": "pypsa"}    | 422    | validation-failed |

  Scenario: A copy refused for a name taken in the destination leaves that network as it was
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When project "elsewhere" is created
    And network "taken" is created in "elsewhere" on the "pypsa" framework
    And the current version of network "taken" of "elsewhere" is remembered as "before"
    And network "baseline" of "acme" is copied as "taken" into "elsewhere"
    Then the API answers 409
    And network "taken" of "elsewhere" is still at version "before"
    When every version of network "taken" of "elsewhere" is listed
    Then the version listing holds 1 versions

  # An unversioned warehouse keeps one version and no genealogy.
  Scenario: An unversioned warehouse copies its current version and names no source
    Given a running API against an empty unversioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When the current version of network "baseline" of "acme" is remembered as "source"
    And network "baseline" of "acme" is copied as "scenario-a" at version "source"
    Then the API answers 201
    And network "scenario-a" of "acme" holds what network "baseline" of "acme" held at version "source"
    When every version of network "scenario-a" of "acme" is listed
    Then no listed version was copied from anything

  Scenario: An unversioned warehouse refuses a version it no longer holds
    Given a running API against an empty unversioned warehouse
    And project "acme" holds network "baseline" with timesteps, the dispatch components and their series
    When the current version of network "baseline" of "acme" is remembered as "earlier"
    And network "baseline" of "acme" is described as "changed since"
    Then the API answers 200
    And the network body is not at version "earlier"
    When network "baseline" of "acme" is copied as "scenario-a" at version "earlier"
    Then the API answers 404
    And the problem is a "version-not-found"
