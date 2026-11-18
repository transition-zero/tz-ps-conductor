# Bound to tests/steps/storage_root_move.py and run by tests/test_features.py.
#
# Each scenario redirects HOME, so "the old root" is <home>/tz-ps-composer, the default
# before the rename, and "the new root" is <home>/tz-ps-conductor. The config is read
# with no config variable set unless a scenario sets one.

Feature: The default storage root moves to its new name

  Scenario: An old root alone moves to the new name and keeps its settings
    Given an old root whose config file sets 3 solves at once
    When a start given only a port first reads the config
    Then the new root holds the old root's files
    And no old root remains
    And the config sets 3 solves at once
    When the warehouse is opened, which configures logging
    Then the log says that the root moved

  Scenario: When both roots exist the new one is used and the old one is left
    Given an old root whose config file sets 3 solves at once
    And a new root whose config file sets 5 solves at once
    When the config is first read
    Then the config sets 5 solves at once
    And the old root still holds its files
    When the warehouse is opened, which configures logging
    Then the log says that the old root remains

  Scenario Outline: An old root that a backend holds is not moved, and the start is refused
    Given an old root whose config file sets 3 solves at once
    And a backend <holder> holds the old root
    When the config is first read
    Then the start is refused because the old root is in use
    And the old root still holds its files
    And no new root exists

    Examples:
      | holder                 |
      | from before the rename |
      | of this version        |

  Scenario: An old root whose config file cannot be read is not moved, and the start is refused
    Given an old root whose config file is not JSON
    When the config is first read
    Then the start is refused because the old root's config file cannot be read
    And the old root remains
    And no new root exists

  Scenario Outline: Nothing moves while <override> names the root
    Given an old root whose config file sets 3 solves at once
    And <override> names another root
    When the config is first read
    Then the storage root is the other root
    And the old root still holds its files
    And no new root exists

    Examples:
      | override            |
      | the config variable |
      | the --root flag     |

  Scenario: Two migrators that start at once move the old root once
    Given an old root whose config file the test writes only once a reader opens it
    When a migrator starts and opens the old root's config file
    And a second migrator starts and waits for the first
    And the first migrator is given a config file that names the old root
    Then both migrators finish without an error
    And the new root holds the old root's files
    And no old root remains

  Scenario Outline: A start that stops between the config rewrite and the rename moves the root at the next start
    Given an old root whose config file names it as the storage root as "<spelling>"
    And a start that stops between rewriting the config file and renaming the root
    When the config is first read
    Then the start stopped before the rename
    And the old root's config file names the new root
    And no new root exists
    When the config is read by the next start
    Then the new root holds the old root's files
    And the storage root is the new root

    Examples:
      | spelling                           |
      | ~/tz-ps-composer                   |
      | ~/tz-ps-composer/../tz-ps-composer |
