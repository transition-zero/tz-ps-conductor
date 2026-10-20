# Bound to tests/steps/network_descriptions.py and run by tests/test_features.py.
#
# A network's description is a field of the network, so it is versioned: a change saves
# a new version. An unversioned warehouse keeps one version, so there a change moves the
# version id and the listing still holds one.

Feature: A network's description

  Scenario Outline: A network created with a description reports it on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" described as "2030 pathways"
    Then the API answers 201
    And the network reports description "2030 pathways"
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports description "2030 pathways"
    When the networks of "acme" are listed
    Then every listed network reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A network created without a description reports an empty one
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the network reports description ""

  Scenario Outline: Changing a network's description saves a new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "before"
    And network "baseline" of "acme" is described as "2030 pathways"
    Then the API answers 200
    And the network reports description "2030 pathways"
    And the network body is not at version "before"
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the network reports description "2030 pathways"
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds <versions> versions

    Examples:
      | backend     | versions |
      | versioned   | 2        |
      | unversioned | 1        |

  Scenario: A description change is titled as one
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is described as "2030 pathways"
    And the current version of network "baseline" of "acme" is remembered as "described"
    And version "described" of network "baseline" of "acme" is read
    Then the version body is titled "change description"

  # A second passes first, so a write would move the version id on either backend.
  Scenario Outline: The description a network already holds writes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" described as "2030 pathways"
    And the current version of network "baseline" of "acme" is remembered as "before"
    And the clock passes a whole second
    And network "baseline" of "acme" is described as "2030 pathways"
    Then the API answers 200
    And the network body is at version "before"
    And the ETag names the version the body reports
    When every version of network "baseline" of "acme" is listed
    Then the version listing holds 1 versions

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A description change with a stale If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "read"
    And network "baseline" of "acme" is described as "first" if it is still at version "read"
    Then the API answers 200
    When network "baseline" of "acme" is described as "second" if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When network "baseline" of "acme" is fetched
    Then the network reports description "first"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A network's description travels with a project rename on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" described as "2030 pathways"
    And project "acme" is renamed to "zenith"
    Then the API answers 200
    When network "baseline" of "zenith" is fetched
    Then the API answers 200
    And the network reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A description change naming anything but a description is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is changed with the body <body>
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | body                                       |
      | {}                                         |
      | {"description": null}                      |
      | {"description": "x", "timesteps": ["t0"]}  |

  Scenario: Describing a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "ghost" of "acme" is described as "2030 pathways"
    Then the API answers 404
    And the problem is a "network-not-found"
