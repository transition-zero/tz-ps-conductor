# Bound to tests/steps/update_check.py and run by tests/test_features.py.
#
# A newer release is looked up on GitHub through the user's own `gh` login, and without
# one by an unauthenticated request. While the repository is private the second finds
# nothing, and the version still answers.

Feature: The app says when a newer version exists on its channel

  Scenario: A stable install is offered the newest stable release
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.3, v1.2.5, v1.2.4"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the API answers 200
    And the newer release is version "1.2.5" tagged "v1.2.5"
    And its page is "https://github.com/transition-zero/tz-ps-conductor/releases/tag/v1.2.5"

  Scenario: A stable install is never offered a nightly
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.3, v1.2.4-nightly.20261019"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release

  Scenario: A nightly install is offered the newest nightly by version, not by position
    Given the tz-ps-conductor distribution is installed at version "1.2.4.dev20261001"
    And the GitHub CLI is logged in and lists the releases "v1.2.4-nightly.20261010, v1.2.5-nightly.20261012, v1.2.4-nightly.20261020"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "1.2.5.dev20261012" tagged "v1.2.5-nightly.20261012"

  Scenario: A nightly install is offered the release it was building towards
    Given the tz-ps-conductor distribution is installed at version "1.2.4.dev20261001"
    And the GitHub CLI is logged in and lists the releases "v1.2.4, v1.2.4-nightly.20261001"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"

  Scenario Outline: A pre-release install is offered the newest of its own label and of the releases
    Given the tz-ps-conductor distribution is installed at version "<running>"
    And the GitHub CLI is logged in and lists the releases "<tags>"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "<version>" tagged "<tag>"

    Examples:
      | running | tags                                                            | version | tag           |
      | 1.3.0rc1 | v1.3.0-rc.2, v1.3.0-beta.3, v1.3.1-nightly.20261101            | 1.3.0rc2 | v1.3.0-rc.2  |
      | 1.3.0rc2 | v1.3.0-rc.2, v1.3.0                                             | 1.3.0   | v1.3.0        |
      | 1.3.0b1  | v1.3.0-beta.2, v1.3.0-rc.5                                      | 1.3.0b2 | v1.3.0-beta.2 |
      | 1.3.0b2  | v1.3.0-beta.2, v1.4.0-rc.1, v1.3.0                              | 1.3.0   | v1.3.0        |

  Scenario Outline: An install is never offered another label's pre-release
    Given the tz-ps-conductor distribution is installed at version "<running>"
    And the GitHub CLI is logged in and lists the releases "<tags>"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release

    Examples:
      | running           | tags                                         |
      | 1.2.3             | v1.3.0-rc.1, v1.3.0-beta.1                   |
      | 1.2.4.dev20261001 | v1.3.0-rc.1, v1.3.0-beta.1                   |
      | 1.3.0rc1          | v1.3.1-nightly.20261101, v1.4.0-beta.1       |

  Scenario: A nightly version without its date is offered nothing
    Given the tz-ps-conductor distribution is installed at version "1.3.0.dev1"
    And the GitHub CLI is logged in and lists the releases "v1.3.0, v1.3.0-nightly.20261101"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release

  Scenario: An install on the newest version is offered nothing
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.3, v1.2.2"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release

  Scenario: A source checkout is never offered a release and never asks GitHub
    Given no tz-ps-conductor distribution is installed
    And the GitHub CLI is logged in and lists the releases "v9.9.9"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release
    And the GitHub CLI has been run 0 times

  Scenario: A later read within the cache's life asks GitHub no more
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.4"
    And a running API against an empty warehouse
    When the version is read twice
    Then the newer release is version "1.2.4" tagged "v1.2.4"
    And the GitHub CLI has been run 1 times

  Scenario: Without the GitHub CLI a public repository's release is found
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub's REST API lists the releases "v1.2.4"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"

  Scenario: A GitHub CLI that is not logged in gives way to the REST API
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is not logged in
    And GitHub's REST API lists the releases "v1.2.4"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"

  Scenario: Without the GitHub CLI a private repository gives nothing and one log line
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub's REST API answers 404
    And the update check is logged at WARNING
    And a running API against an empty warehouse
    When the version is read twice
    Then the API answers 200
    And there is no newer release
    And the update check has logged 1 lines

  Scenario: An unreachable GitHub gives nothing and one log line
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub cannot be reached
    And the update check is logged at WARNING
    And a running API against an empty warehouse
    When the version is read twice
    Then the API answers 200
    And there is no newer release
    And the update check has logged 1 lines

  Scenario: A GitHub that answers something other than HTTP is logged once, not on every retry
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub answers bytes that are not HTTP
    And the update check is logged at WARNING
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    And a day passes
    And the version is read once the lookup has finished
    Then there is no newer release
    And the update check has logged 1 lines

  Scenario: A lookup that keeps failing is logged once, not on every retry
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub cannot be reached
    And the update check is logged at WARNING
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    And a day passes
    And the version is read once the lookup has finished
    Then there is no newer release
    And the update check has logged 1 lines

  Scenario: A lookup that recovers is found after the cache goes stale
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub cannot be reached
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    And GitHub comes back listing the releases "v1.2.4"
    And a day passes
    And the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"

  Scenario: A first read is answered before the lookup finishes
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub's REST API lists the releases "v1.2.4"
    And GitHub is holding its answer
    And a running API against an empty warehouse
    When the version is read
    Then the API answers 200
    And there is no newer release
    And GitHub has not answered yet
    When GitHub gives its answer
    And the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"

  Scenario: Reads during a lookup start no second one
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And GitHub's REST API lists the releases "v1.2.4"
    And GitHub is holding its answer
    And a running API against an empty warehouse
    When the version is read
    And the version is read
    And GitHub gives its answer
    And the version is read once the lookup has finished
    Then GitHub has been asked 1 times

  Scenario: A config that switches the check off never asks GitHub
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.4"
    And GitHub's REST API lists the releases "v1.2.4"
    And the config sets "updates.check_releases" to false
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release
    And the GitHub CLI has been run 0 times
    And GitHub has been asked 0 times

  Scenario: The environment variable switches the check off over a config that leaves it on
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.4"
    And the config sets "updates.check_releases" to true
    And the environment variable "TZ_PS_CONDUCTOR_CHECK_RELEASES" is "false"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then there is no newer release
    And the GitHub CLI has been run 0 times

  Scenario: The environment variable switches the check on over a config that turns it off
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And the GitHub CLI is logged in and lists the releases "v1.2.4"
    And the config sets "updates.check_releases" to false
    And the environment variable "TZ_PS_CONDUCTOR_CHECK_RELEASES" is "true"
    And a running API against an empty warehouse
    When the version is read once the lookup has finished
    Then the newer release is version "1.2.4" tagged "v1.2.4"
