# Bound to tests/steps/network_versions.py and run by tests/test_features.py.
#
# The dispatch network of api_lifecycle.feature is created and then given three
# components, one request each, so it holds four versions in a line: the first, the bus,
# the generator and the load. A file-backed warehouse keeps only the last of them.

Feature: Addressing and deleting a network's versions

  Scenario Outline: A version is read by its id on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is read
    Then the API answers 200
    And the version body is version "current"

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: The version listing says whether a <backend> warehouse keeps history
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When every version of network "baseline" of "acme" is listed
    Then the API answers 200
    And the version listing says history is kept: <kept>

    Examples:
      | backend     | kept |
      | git-backed  | yes  |
      | file-backed | no   |

  Scenario: An earlier version is read by its id
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And version "first" of network "baseline" of "acme" is read
    Then the API answers 200
    And the version body is version "first"
    And the version body is titled "create network"

  Scenario Outline: A version id the network does not hold is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When version id "no-such-version" of network "baseline" of "acme" is read
    Then the API answers 404
    And the problem is a "version-not-found"

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: The only version is refused as the last one on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "only"
    And version "only" of network "baseline" of "acme" is deleted
    Then the API answers 409
    And the problem is a "last-version"
    When version "only" of network "baseline" of "acme" is read
    Then the API answers 200

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  # A file-backed warehouse keeps one version, so its current version is always its last.
  Scenario: A file-backed warehouse refuses its current version as the last one
    Given a running API against an empty file-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is deleted
    Then the API answers 409
    And the problem is a "last-version"

  Scenario: The current version is refused
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "current"
    And version "current" of network "baseline" of "acme" is deleted
    Then the API answers 409
    And the problem is a "current-version"
    When version "current" of network "baseline" of "acme" is read
    Then the API answers 200

  Scenario: A version another version derives from is refused
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the first version of network "baseline" of "acme" is remembered as "first"
    And version "first" of network "baseline" of "acme" is deleted
    Then the API answers 409
    And the problem is a "version-has-derived-versions"
    When version "first" of network "baseline" of "acme" is read
    Then the API answers 200

  Scenario: A version nothing derives from is deleted
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And the current version of network "baseline" of "acme" is set aside as "abandoned" by a save from its parent
    When version "abandoned" of network "baseline" of "acme" is deleted
    Then the API answers 204
    When version "abandoned" of network "baseline" of "acme" is read
    Then the API answers 404
    And the problem is a "version-not-found"
    When every version of network "baseline" of "acme" is listed
    Then the API answers 200
    And the version listing holds 4 versions
    And the version listing does not name version "abandoned"

  Scenario: A run whose version was deleted answers that its results expired
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    Given the current version of network "baseline" of "acme" is set aside as "solved" by a save from its parent
    When version "solved" of network "baseline" of "acme" is deleted
    Then the API answers 204
    When the run's results are read
    Then the API answers 409
    And the problem is a "results-expired"

  Scenario: The versions a run authored are listed by provenance, status, run and parent
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "input"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the versions of network "baseline" of "acme" are listed with "solved=true"
    Then the API answers 200
    And the version listing names only the version the run authored
    When the versions of network "baseline" of "acme" are listed with "status=succeeded"
    Then the version listing names only the version the run authored
    When the versions of network "baseline" of "acme" are listed by the run's id
    Then the version listing names only the version the run authored
    When the versions of network "baseline" of "acme" are listed by parent version "input"
    Then the version listing names only the version the run authored

  Scenario: The versions a person saved are listed apart from a run's
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the versions of network "baseline" of "acme" are listed with "solved=false"
    Then the API answers 200
    And the version listing holds 4 versions
    And no version names a run that authored it
    When the versions of network "baseline" of "acme" are listed with "solved=true&status=failed"
    Then the API answers 200
    And the version listing holds 0 versions

  # A file-backed warehouse records no authoring run, so only the status finds a solve.
  Scenario: A file-backed warehouse finds a run's version by status and not by provenance
    Given a running API against an empty file-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the versions of network "baseline" of "acme" are listed with "status=succeeded"
    Then the API answers 200
    And the version listing names only the version the run authored
    When the versions of network "baseline" of "acme" are listed with "solved=true"
    Then the API answers 200
    And the version listing holds 0 versions

  Scenario: A status no version can carry is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the versions of network "baseline" of "acme" are listed with "status=nonsense"
    Then the API answers 422
    And the problem is a "validation-failed"
