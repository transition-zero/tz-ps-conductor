Feature: Listing networks and projects by when they were last updated
  Networks and projects list by name, or with the last updated first. A network was last
  updated when its current version was saved. A project was last updated when it, or the
  last of its networks, was.

  Scenario: Networks list by name or with the last updated first, and a solve moves one to the top
    Given a project with the "single-snapshot dispatch" network
    And project "zeta"
    And project "zeta" holds network "central", made later
    Then the networks listed with the last updated first are network "central" of project "zeta", then network "baseline"
    And the networks listed by name are network "baseline", then network "central" of project "zeta"
    When a second later the modeller solves the network
    Then the run succeeds
    And the networks listed with the last updated first are network "baseline", then network "central" of project "zeta"
    And network "baseline" is listed as last updated when the run saved its version

  Scenario: A listed network counts its snapshots
    Given a project with an empty network over 3 hourly snapshots
    Then network "baseline" is listed counting 3 snapshots

  Scenario: A network read at an earlier version was last updated when that version was saved
    Given a project with an empty network
    When a second later the modeller describes the network as "second"
    And a second later the modeller describes the network as "third"
    And the modeller reads the network's version before its last change
    Then the version read was last updated when it was saved

  Scenario: The project whose network was saved last lists first
    Given a project with an empty network
    And project "quiet", made later
    And project "zeta", made later
    When a second later the modeller describes the network as "later"
    Then the projects listed with the last updated first are the project, then project "zeta", then project "quiet"
    And the projects listed with the last updated last are project "quiet", then project "zeta", then the project
    And the projects listed by name are project "quiet", then the project, then project "zeta"
    And the project counts 1 network, and was last updated when it or its last network was
    And project "quiet" counts 0 networks, and was last updated when it or its last network was

  Scenario: A project counts its networks, and was last updated when its last network was
    Given a project with an empty network
    And the project holds network "central", made later
    Then the project counts 2 networks, and was last updated when it or its last network was

  Scenario: A renamed project counts its networks under its new name
    Given a project with an empty network
    When the modeller renames the project
    Then the project counts 1 network, and was last updated when it or its last network was

  Scenario: A listed network says the last solve of its current version
    Given a project with the "single-snapshot dispatch" network
    Then network "baseline" is listed as not run
    When the modeller solves the network
    Then the run succeeds
    And network "baseline" is listed as succeeded
    When the modeller describes the network as "later"
    Then network "baseline" is listed as not run

  @http_only
  Scenario: A listed network says its latest run is running, under the name its project has now
    Given a project with the "single-snapshot dispatch" network
    And the project holds network "expansion"
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the run starts solving
    And the modeller renames the project
    Then network "baseline" is listed with an unfinished run that is running
    And network "expansion" is listed with no unfinished run
    When the modeller cancels the run
    Then the run is cancelled
    And network "baseline" is listed with no unfinished run

  @http_only
  Scenario: A listed network whose latest run has ended has no unfinished run, though an earlier run still solves
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the run starts solving
    And the modeller solves the network
    Then network "baseline" is listed with no unfinished run
    When the modeller cancels the first run
    Then the first run is cancelled

  @http_only
  Scenario: A network made under the name of a deleted one has no unfinished run of the deleted one's
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the run starts solving
    And the modeller deletes the network
    And a second later the modeller makes network "baseline" again
    Then network "baseline" is listed with no unfinished run
    When the modeller cancels the run
    Then the run is cancelled
