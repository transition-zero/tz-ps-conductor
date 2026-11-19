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

  Scenario: An old root is not moved while a backend holds the root its config names inside it
    Given an old root whose config file names "~/tz-ps-composer/data" as the storage root and logs under it
    And a backend from before the rename holds the old root's data folder
    When the config is first read
    Then the start is refused because the old root's data folder is in use
    And the old root's config file still names "~/tz-ps-composer/data" as the storage root
    And no new root exists

  Scenario: An old root moves while a backend holds a root its config spells through it but that lies outside
    Given an old root whose config file names "~/tz-ps-composer/../elsewhere" as the storage root and logs under it
    And a backend from before the rename holds the folder "elsewhere" in the home
    When the config is first read
    Then the new root holds the old root's files
    And no old root remains

  Scenario: An old root whose config file cannot be read is not moved, and the start is refused
    Given an old root whose config file is not JSON
    When the config is first read
    Then the start is refused because the old root's config file cannot be read
    And the old root remains
    And no new root exists

  Scenario: A config variable that names the old root's config file stops the move
    Given an old root whose config file sets 3 solves at once
    And the config variable names the old root's config file
    When the config is first read
    Then the start is refused because the config variable names a file in the old root
    And the old root still holds its files
    And no new root exists

  Scenario: An old root whose config file is empty moves
    Given an old root whose config file is empty
    When the config is first read
    Then the new root holds the old root's files
    And no old root remains

  Scenario: An old root whose config file is a link into it moves, and the link still reads
    Given an old root whose config file is an absolute link to a file inside it that sets 3 solves at once
    When the config is first read
    Then the new root holds the old root's files
    And the config sets 3 solves at once

  Scenario: An old root whose config file links through a link inside it to a file outside still reads
    Given an old root whose config file links through its own link to an outside file that sets 3 solves at once
    When the config is first read
    Then the config sets 3 solves at once

  Scenario: An old root whose config file links through an absolute link inside it to a file inside it still reads
    Given an old root whose config file links through an absolute link to a file inside it that sets 3 solves at once
    When the config is first read
    Then the config sets 3 solves at once

  Scenario: A storage root that is an absolute link to another folder inside the old root still reaches its data
    Given an old root whose config file names "~/tz-ps-composer/data" as the storage root and logs under it
    And the old root's data folder is an absolute link to another folder inside it
    When the config is first read
    Then the storage root is "~/tz-ps-conductor/store"
    And the storage root reaches the linked folder

  Scenario: A storage root reached through a link inside the old root still reaches its data
    Given an old root whose config file names "~/tz-ps-composer/data" as the storage root and logs under it
    And the old root's data folder is a link to a folder outside it
    When the config is first read
    Then the storage root is "~/tz-ps-conductor/data"
    And the storage root reaches the linked folder

  Scenario: Nothing moves while the --root flag names the old root itself
    Given an old root whose config file sets 3 solves at once
    And the --root flag names the old root
    When the config is first read
    Then the storage root is the old root
    And the old root still holds its files
    And no new root exists
    When the warehouse is opened, which configures logging
    Then the log says that the old root's config file is ignored

  Scenario: Two migrators that start at once move the old root once
    Given an old root whose config file the test writes only once a reader opens it
    When a migrator starts and opens the old root's config file
    And a second migrator starts and waits for the first
    And the first migrator is given a config file that names the old root
    Then both migrators finish without an error
    And the new root holds the old root's files
    And no old root remains

  Scenario Outline: A start that stops between the config rewrite and the rename moves the root at the next start
    Given an old root whose config file names "<spelling>" as the storage root and logs under it
    And a start that stops between rewriting the config file and renaming the root
    When the config is first read
    Then the start stopped before the rename
    And the old root's config file names "<rewritten>" as the storage root and logs under the new root
    And no new root exists
    When the config is read by the next start
    Then the new root holds the old root's files
    And the storage root is "<rewritten>"

    Examples:
      | spelling                           | rewritten              |
      | ~/tz-ps-composer/../tz-ps-composer | ~/tz-ps-conductor      |
      | ~/tz-ps-composer/data              | ~/tz-ps-conductor/data |
