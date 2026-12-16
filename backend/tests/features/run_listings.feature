# Bound to tests/steps/run_listings.py and run by tests/test_features.py.
#
# "acme" and "beta" each hold a network named "baseline", so a filter that dropped the
# project would list "beta"'s runs too. The stub solver finishes each run before the
# submission answers. A git warehouse dates a network's creation to the whole second, so
# a scenario that creates a network under a deleted one's name waits for a later second.

Feature: Listing runs, by network and a page at a time

  Background:
    Given a running API whose solver reports generator "gas" with a p of "7"
    And network "baseline" of project "acme" holds the dispatch components
    And network "other" of project "acme" holds the dispatch components
    And network "baseline" of project "beta" holds the dispatch components

  Scenario: A network's runs are listed newest first, and no other network's
    Given a run of "acme"/"baseline" is submitted as "first"
    And a run of "beta"/"baseline" is submitted as "same name, other project"
    And a run of "acme"/"other" is submitted as "same project, other network"
    And a run of "acme"/"baseline" is submitted as "second"
    When the runs are listed with "project=acme&network=baseline"
    Then the API answers 200
    And the run listing reads "second", "first"

  Scenario: The total counts the filtered runs across every page
    Given a run of "acme"/"baseline" is submitted as "first"
    And a run of "acme"/"baseline" is submitted as "second"
    And a run of "beta"/"baseline" is submitted as "elsewhere"
    And a run of "acme"/"baseline" is submitted as "third"
    When the runs are listed with "project=acme&network=baseline&limit=1&offset=1"
    Then the API answers 200
    And the run listing reads "second"
    And the run listing reports 3 runs in total, at limit 1 and offset 1

  Scenario: A network created under a deleted network's name lists none of its runs
    Given a run of "acme"/"baseline" is submitted as "deleted network's"
    And network "baseline" of "acme" is deleted
    And the clock passes a whole second
    And network "baseline" of project "acme" holds the dispatch components
    And a run of "acme"/"baseline" is submitted as "new network's"
    When the runs are listed with "project=acme&network=baseline"
    Then the API answers 200
    And the run listing reads "new network's"
    And the run listing reports 1 runs in total, at limit 50 and offset 0

  Scenario: A network created under a deleted network's name lists no run until it has one
    Given a run of "acme"/"baseline" is submitted as "deleted network's"
    And network "baseline" of "acme" is deleted
    And the clock passes a whole second
    And network "baseline" of project "acme" holds the dispatch components
    When the runs are listed with "project=acme&network=baseline&limit=1"
    Then the API answers 200
    And the run listing is empty
    And the run listing reports 0 runs in total, at limit 1 and offset 0

  Scenario: A network renamed into a deleted network's name lists only its own runs
    Given a run of "acme"/"other" is submitted as "renamed network's"
    And a run of "acme"/"baseline" is submitted as "deleted network's"
    And network "baseline" of "acme" is deleted
    And network "other" of "acme" is renamed to "baseline"
    When the runs are listed with "project=acme&network=baseline"
    Then the API answers 200
    And the run listing reads "renamed network's"
    And the run listing reports 1 runs in total, at limit 50 and offset 0

  Scenario: A renamed network's runs name it by its new name
    Given a run of "acme"/"baseline" is submitted as "first"
    And network "baseline" of "acme" is renamed to "central"
    When the runs are listed with "project=acme&network=central"
    Then the API answers 200
    And the run listing reads "first"
    And every listed run names "acme"/"central"

  Scenario: A renamed project's runs name it by its new name
    Given a run of "acme"/"baseline" is submitted as "first"
    And project "acme" is renamed to "zenith"
    When the runs are listed with "project=zenith"
    Then the API answers 200
    And the run listing reads "first"
    And every listed run names "zenith"/"baseline"

  Scenario: One run read after a rename names the network's new name
    Given a run of "acme"/"baseline" is submitted as "first"
    And network "baseline" of "acme" is renamed to "central"
    When run "first" is read
    Then the API answers 200
    And the run names "acme"/"central"

  Scenario: A project's runs are listed across its networks
    Given a run of "acme"/"baseline" is submitted as "first"
    And a run of "beta"/"baseline" is submitted as "elsewhere"
    And a run of "acme"/"other" is submitted as "second"
    When the runs are listed with "project=acme"
    Then the API answers 200
    And the run listing reads "second", "first"

  Scenario: The unassigned project's runs are listed as _unassigned
    Given network "baseline" of the unassigned project holds the dispatch components
    And a run of "_unassigned"/"baseline" is submitted as "unassigned"
    And a run of "acme"/"baseline" is submitted as "assigned"
    When the runs are listed with "project=_unassigned"
    Then the API answers 200
    And the run listing reads "unassigned"

  Scenario: With no filter every run is listed, a page at a time
    Given a run of "acme"/"baseline" is submitted as "first"
    And a run of "beta"/"baseline" is submitted as "second"
    When the runs are listed
    Then the API answers 200
    And the run listing reads "second", "first"
    And the run listing reports 2 runs in total, at limit 50 and offset 0

  Scenario: A network named with no project is refused
    When the runs are listed with "network=baseline"
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario Outline: A run paging query outside its bounds is refused
    When the runs are listed with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query     |
      | limit=0   |
      | limit=201 |
      | offset=-1 |
