# Bound to steps in component_listings.py, component_items.py and api_lifecycle.py, and
# run by tests/test_features.py.
#
# The list of one type pages as the projects listing does. It answers the components by
# name, the order a stored network holds them in, so the same window reads the same
# components whatever order they were added in.

Feature: Paging and filtering a list of one component type

  Scenario Outline: A list of one type pages by name and reports a total on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When the buses zeta, alpha, mu, beta are posted to "acme"/"baseline"
    And the "buses?limit=2&offset=1" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing reads beta, mu
    And the component listing reports a total of 4, a limit of 2 and an offset of 1

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A list of one type without a limit answers every component past its offset on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When 201 buses are saved to "acme"/"baseline"
    And the "buses?offset=1" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing holds 200 components
    And the component listing reports a total of 201, no limit and an offset of 1

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: An offset past the end answers no items and the total
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the buses zeta, alpha are posted to "acme"/"baseline"
    And the "buses?offset=5" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing is empty
    And the component listing reports a total of 2, no limit and an offset of 5

  Scenario Outline: A component paging query outside its bounds is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the "buses?<query>" of "acme"/"baseline" are listed
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query     |
      | limit=0   |
      | limit=201 |
      | offset=-1 |

  Scenario: A name prefix narrows the list without regard to case, and the total counts what it kept
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the buses north_1, south_1, north_2, North_3 are posted to "acme"/"baseline"
    And the "buses?name_prefix=north" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing reads North_3, north_1, north_2
    And the component listing reports a total of 3, no limit and an offset of 0

  Scenario: A name prefix matches full-width and half-width forms alike
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the buses ｎｏｒｔｈ_1, south_1 are posted to "acme"/"baseline"
    And the "buses?name_prefix=North" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing reads ｎｏｒｔｈ_1

  Scenario: A name prefix pages within what it kept
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the buses north_1, south_1, north_2, north_3 are posted to "acme"/"baseline"
    And the "buses?name_prefix=north&limit=1&offset=1" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing reads north_2
    And the component listing reports a total of 3, a limit of 1 and an offset of 1
