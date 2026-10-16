# Bound to tests/steps/write_preconditions.py and run by tests/test_features.py.
#
# An If-Match carries the network's version_id as a strong entity-tag, "<version_id>".
# A client takes it from the body's version_id, and the ETag header repeats it.

Feature: Guarding a write on the version the caller read

  Scenario Outline: A second component write with the same If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "read"
    And bus "zone_1" is added to "acme"/"baseline" if it is still at version "read"
    Then the API answers 201
    And the ETag names the current version of network "baseline" of "acme"
    When bus "zone_2" is added to "acme"/"baseline" if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When the "buses" of "acme"/"baseline" are listed
    Then the listing names "zone_1" with component_type "Bus"

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: A write whose If-Match names the version just read lands on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the current version of network "baseline" of "acme" is remembered as "first"
    And bus "zone_1" is added to "acme"/"baseline" if it is still at version "first"
    Then the API answers 201
    When the current version of network "baseline" of "acme" is remembered as "second"
    And bus "zone_2" is added to "acme"/"baseline" if it is still at version "second"
    Then the API answers 201

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: A second series change with the same If-Match is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "read"
    And load "demand" is given a p_set of 30.0 then 20.0 if it is still at version "read"
    Then the API answers 200
    And the ETag names the version the body reports
    When load "demand" is given a p_set of 10.0 then 10.0 if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario: A write naming a version another save displaced is refused
    Given a running API against an empty git-backed warehouse
    And project "acme" holds network "baseline" with the dispatch components
    And the current version of network "baseline" of "acme" is set aside as "displaced" by a save from its parent
    When bus "zone_2" is added to "acme"/"baseline" if it is still at version "displaced"
    Then the API answers 412
    And the problem is a "precondition-failed"

  Scenario Outline: A network carries its version as an ETag on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the ETag names the version the body reports

    Examples:
      | backend     |
      | git-backed  |
      | file-backed |

  Scenario Outline: An If-Match of <value> is refused as not one strong entity-tag
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And bus "zone_1" is added to "acme"/"baseline" with the If-Match header <value>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal names the If-Match header as the field that failed

    Examples:
      | value           |
      | unquoted        |
      | W/"weak"        |
      | *               |
      | "one", "two"    |
      | "@latest"       |

  Scenario: A run whose If-Match names a version a later save displaced answers 412 and queues nothing
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And bus "zone_2" is added to "acme"/"baseline" if it is still at version "read"
    Then the API answers 201
    When a run of "acme"/"baseline" is submitted if it is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    When the runs are listed
    Then the run listing reports 0 runs in total, at limit 50 and offset 0

  Scenario: A run whose If-Match names the current version solves that version
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the current version of network "baseline" of "acme" is remembered as "read"
    And a run of "acme"/"baseline" is submitted if it is still at version "read"
    Then the API answers 202
    And the run's network names the version remembered as "read"
