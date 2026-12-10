# Bound to tests/steps/last_updated.py and run by tests/test_features.py.
#
# The git warehouse dates a version to the whole second, so the steps wait a second between
# writes that must order. An unversioned warehouse keeps one version dated when the network
# was created, so there a network's last update never moves.

Feature: Listing networks and projects by when they were last updated

  Scenario: Every network lists by name or newest-updated first, and a solve moves one to the top
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the clock passes a whole second
    And project "zeta" is created
    And network "central" is created in "zeta" on the "pypsa" framework
    And every network is listed with "sort=-updated_at"
    Then the API answers 200
    And the network listing reads "zeta"/"central", "acme"/"baseline"
    When every network is listed
    Then the network listing reads "acme"/"baseline", "zeta"/"central"
    When the clock passes a whole second
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When every network is listed with "sort=-updated_at"
    Then the network listing reads "acme"/"baseline", "zeta"/"central"
    And listed network "acme"/"baseline" was updated when the run's output version was recorded

  Scenario Outline: The network listing pages, counts every network and leaves out the time axis
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "t1, t2, t3"
    And the clock passes a whole second
    And network "central" is created in "acme" on the "pypsa" framework
    And every network is listed with "sort=-updated_at&limit=1&offset=1"
    Then the API answers 200
    And the network listing reads "acme"/"baseline"
    And the network listing reports 2 networks in total
    And every listed network counts 3 snapshots and holds no time axis

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  # The creation order is the reverse of the listing, so the scenario holds on a warehouse
  # that dates to the microsecond, where the pinned date changes nothing. Projects sort in
  # any case, so "_unassigned" sorts before every letter and "acme" before "Beta".
  Scenario: Two networks updated in the same second list by project, then name
    Given a running API against an empty versioned warehouse
    And git dates every commit to the same second
    When project "zeta" is created
    And network "central" is created in "zeta" on the "pypsa" framework
    And project "Beta" is created
    And network "solo" is created in "Beta" on the "pypsa" framework
    And project "acme" is created
    And network "later" is created in "acme" on the "pypsa" framework
    And network "early" is created in "acme" on the "pypsa" framework
    And network "loose" is created in "_unassigned" on the "pypsa" framework
    And every network is listed with "sort=-updated_at"
    Then the network listing reads "_unassigned"/"loose", "acme"/"early", "acme"/"later", "Beta"/"solo", "zeta"/"central"

  Scenario: An older version reports when that version was recorded
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the clock passes a whole second
    And network "baseline" of "acme" is described as "second"
    And the current version of network "baseline" of "acme" is remembered as "second"
    And the clock passes a whole second
    And network "baseline" of "acme" is described as "third"
    And network "baseline" of "acme" is fetched at version "second"
    Then the API answers 200
    And the network was updated when version "second" was recorded

  Scenario: A project whose network was saved last lists first
    Given a running API against an empty versioned warehouse
    When network "loose" is created in "_unassigned" on the "pypsa" framework
    And the clock passes a whole second
    And project "quiet" is created
    And the clock passes a whole second
    And project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the clock passes a whole second
    And project "zeta" is created
    And the clock passes a whole second
    And network "baseline" of "acme" is described as "later"
    And the projects are listed with "sort=-last_updated_at"
    Then the API answers 200
    And the project listing reads "acme", "zeta", "quiet", "_unassigned"
    And listed project "acme" counts 1 network and was updated when its network was
    And listed project "quiet" counts 0 networks and was updated when it was
    And listed project "_unassigned" counts 1 network and was updated when its network was
    When the projects are listed
    Then the project listing reads "_unassigned", "acme", "quiet", "zeta"
    When the projects are listed with "sort=last_updated_at"
    Then the project listing reads "_unassigned", "quiet", "zeta", "acme"

  Scenario Outline: A fetched project counts its networks
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the clock passes a whole second
    And network "central" is created in "acme" on the "pypsa" framework
    And project "acme" is fetched
    Then the API answers 200
    And the project counts 2 networks and was updated when its network "central" was

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A renamed project answers its counts under the new name
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And project "acme" is renamed to "zenith"
    Then the API answers 200
    And the project counts 1 network and was updated at the later of itself and its network "baseline"

  Scenario: An unreadable network is left out of the listings
    Given a running API against an empty unversioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "central" is created in "acme" on the "pypsa" framework
    And the stored file of network "baseline" is unreadable
    And the projects are listed
    Then the API answers 200
    And listed project "acme" counts 1 network
    When every network is listed
    Then the network listing reads "acme"/"central"
    When the networks of project "acme" are listed
    Then the API answers 200
    And the listed network names are "central"

  Scenario Outline: A listed network says the last solve of its current version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" was last solved as "not_run"
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" was last solved as "succeeded"
    When network "baseline" of "acme" is described as "later"
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" was last solved as "not_run"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A listed network says its latest run is queued, under the name it has now, on a <backend> warehouse
    Given a running API whose runs wait in the queue against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And project "acme" holds network "expansion"
    When a run is submitted for "acme"/"baseline"
    And project "acme" is renamed to "zenith"
    And every network is listed
    Then the API answers 200
    And listed network "zenith"/"baseline" has a latest run that is "queued"
    And listed network "zenith"/"baseline" was last solved as "not_run"
    And listed network "zenith"/"expansion" has no run

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A listed network says its latest run is running once it starts solving on a <backend> warehouse
    Given a running API whose runs wait in the queue against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run starts solving
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" has a latest run that is "running"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A listed network reads the status of its latest run, though an earlier one waits, on a <backend> warehouse
    Given a running API whose runs wait in the queue against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And a second run is submitted for "acme"/"baseline"
    And the second run is cancelled
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" has a latest run that is "cancelled"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network made under the name of a deleted one has no run of the deleted one's on a <backend> warehouse
    Given a running API whose runs wait in the queue against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And network "baseline" of "acme" is deleted
    And the clock passes a whole second
    And network "baseline" is created in "acme" on the "pypsa" framework
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" has no run

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network renamed into the name of a deleted one has no run of the deleted one's on a <backend> warehouse
    Given a running API whose runs wait in the queue against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And project "acme" holds network "expansion"
    When a run is submitted for "acme"/"baseline"
    And network "baseline" of "acme" is deleted
    And network "expansion" of "acme" is renamed to "baseline"
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"baseline" has no run

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A listing narrowed to one project holds that project's networks and counts only those
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And project "acme" holds network "expansion"
    And project "zeta" holds network "outsider"
    When every network is listed with "project=acme"
    Then the API answers 200
    And the network listing reads "acme"/"baseline", "acme"/"expansion"
    And the network listing reports 2 networks in total

  Scenario: A listing narrowed to the unassigned project holds the networks no project names
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    And network "loose" of the unassigned project holds the dispatch components
    When every network is listed with "project=_unassigned"
    Then the API answers 200
    And the listed network names are "loose"
    And the network listing reports 1 networks in total

  Scenario Outline: A network imported from a solved file holds results and has no run, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" exists for uploads
    When "solved-network.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    And every network is listed
    Then the API answers 200
    And listed network "acme"/"iberia" was last solved as "succeeded"
    And listed network "acme"/"iberia" has no run

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
