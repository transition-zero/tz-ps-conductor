# Bound to tests/steps/network_renames.py and run by tests/test_features.py.
#
# A rename moves a network within its project, with every version and its results. A
# versioned warehouse records the rename as a version of its own; an unversioned one keeps
# one version, so there the version id stays. Runs keep the names they were submitted
# under and are listed under the network's current ones.

Feature: Renaming a network

  Scenario Outline: A renamed network is read under its new name on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" described as "2030 pathways"
    And network "baseline" of "acme" is renamed to "central"
    Then the API answers 200
    And the network body is named "central"
    And the Content-Location header reads "/api/projects/acme/networks/central"
    And the ETag names the version the body reports
    And the network reports description "2030 pathways"
    When network "central" of "acme" is fetched
    Then the API answers 200
    And the network body is named "central"
    When network "baseline" of "acme" is fetched
    Then the API answers 404
    And the problem is a "network-not-found"
    When the networks of "acme" are listed
    Then the listing names network "central"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Every version moves with the network on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "first"
    And network "baseline" of "acme" is renamed to "central"
    And every version of network "central" of "acme" is listed
    Then the version listing holds <versions> versions
    When version "first" of network "central" of "acme" is read
    Then the API answers 200

    Examples:
      | backend     | versions |
      | versioned   | 2        |
      | unversioned | 1        |

  Scenario: A rename is titled as one
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is renamed to "central"
    And the current version of network "central" of "acme" is remembered as "renamed"
    And version "renamed" of network "central" of "acme" is read
    Then the version body is titled "Rename network"

  Scenario Outline: A network's name and description change in one request on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is renamed to "central" and described as "2030 pathways"
    Then the API answers 200
    And the network body is named "central"
    And the Content-Location header reads "/api/projects/acme/networks/central"
    And the network reports description "2030 pathways"
    When network "central" of "acme" is fetched
    Then the network reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network's current name alone changes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "before"
    And the clock passes a whole second
    And network "baseline" of "acme" is renamed to "baseline"
    Then the API answers 200
    And the response carries no Content-Location
    And the network body is at version "before"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A name another network of the project holds is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "central" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is renamed to "central"
    Then the API answers 409
    And the problem is a "network-exists"
    When network "baseline" of "acme" is fetched
    Then the API answers 200

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A taken name refuses the description sent with it on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" described as "2030 pathways"
    And network "central" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is renamed to "central" and described as "2040 pathways"
    Then the API answers 409
    And the problem is a "network-exists"
    When network "baseline" of "acme" is fetched
    Then the network reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A name a network cannot take is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is renamed to "<name>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | name       |
      |            |
      | a/b        |
      | ..         |

  Scenario Outline: A rename with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "read"
    And network "baseline" of "acme" is described as "first" if it is still at version "read"
    And network "baseline" of "acme" is renamed to "central" if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the API answers 200

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Renaming a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "ghost" of "acme" is renamed to "central"
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario Outline: A run solved before a network rename still reports its results on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is renamed to "central"
    Then the API answers 200
    When the run's results are read
    Then the API answers 200
    And the objective is 1500.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network's earlier runs are listed under its new name on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And network "baseline" of project "acme" holds the dispatch components
    And a run of "acme"/"baseline" is submitted as "before"
    When network "baseline" of "acme" is renamed to "central"
    Then the API answers 200
    Given a run of "acme"/"central" is submitted as "after"
    When the runs are listed with "project=acme&network=central"
    Then the run listing reads "after", "before"
    And the run listing reports 2 runs in total, at limit 50 and offset 0
    When the runs are listed with "project=acme&network=baseline"
    Then the run listing reports 0 runs in total, at limit 50 and offset 0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network that takes the old name lists none of the earlier runs on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And network "baseline" of project "acme" holds the dispatch components
    And a run of "acme"/"baseline" is submitted as "before"
    When network "baseline" of "acme" is renamed to "central"
    Then the API answers 200
    Given network "baseline" of project "acme" holds the dispatch components
    And a run of "acme"/"baseline" is submitted as "reused"
    When the runs are listed with "project=acme&network=baseline"
    Then the run listing reads "reused"
    When the runs are listed with "project=acme&network=central"
    Then the run listing reads "before"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A project's earlier runs are listed under its new name on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And network "baseline" of project "acme" holds the dispatch components
    And a run of "acme"/"baseline" is submitted as "before"
    When project "acme" is renamed to "zenith"
    Then the API answers 200
    When the runs are listed with "project=zenith&network=baseline"
    Then the run listing reads "before"
    When the runs are listed with "project=zenith"
    Then the run listing reads "before"
    When the runs are listed with "project=acme"
    Then the run listing reports 0 runs in total, at limit 50 and offset 0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
