# Bound to tests/steps/last_updated.py and run by tests/test_features.py.

Feature: Searching and sorting the listing of every network

  Scenario Outline: A search matches part of a network's name in any case on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "Offshore wind" is created in "acme" on the "pypsa" framework
    And project "zeta" is created
    And network "wind 2030" is created in "zeta" on the "pypsa" framework
    And project "wind-farms" is created
    And network "Baseline" is created in "wind-farms" on the "pypsa" framework
    And every network is listed with "search=WIND"
    Then the API answers 200
    And the response is served as application/json
    And the network listing reads "acme"/"Offshore wind", "zeta"/"wind 2030"
    And the network listing reports 2 networks in total

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A trimmed search pages through the matches on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "a1" is created in "acme" on the "pypsa" framework
    And network "a2" is created in "acme" on the "pypsa" framework
    And network "b3" is created in "acme" on the "pypsa" framework
    And network "a4" is created in "acme" on the "pypsa" framework
    And network "a5" is created in "acme" on the "pypsa" framework
    And every network is listed with "search=%20a%20&limit=2&offset=2"
    Then the API answers 200
    And the network listing reads "acme"/"a4", "acme"/"a5"
    And the network listing reports 4 networks in total

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: With no sort, networks list by name before project on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "zeta" is created
    And network "Alpha" is created in "zeta" on the "pypsa" framework
    And project "acme" is created
    And network "Beta" is created in "acme" on the "pypsa" framework
    And every network is listed
    Then the API answers 200
    And the network listing reads "zeta"/"Alpha", "acme"/"Beta"
    When every network is listed with "sort=project"
    Then the API answers 200
    And the network listing reads "acme"/"Beta", "zeta"/"Alpha"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Networks sort by <sort>, ties by project then name, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "zeta" is created
    And network "Alpha" is created in "zeta" on the "pypsa" framework
    And project "acme" is created
    And network "beta" is created in "acme" on the "pypsa" framework
    And network "Gamma" is created in "acme" on the "pypsa" framework
    And network "alpha" is created in "acme" on the "pypsa" framework
    And every network is listed with "sort=<sort>"
    Then the API answers 200
    And the network listing reads <listing>

    Examples:
      | backend     | sort     | listing                                                         |
      | versioned   | name     | "acme"/"alpha", "zeta"/"Alpha", "acme"/"beta", "acme"/"Gamma" |
      | versioned   | -name    | "acme"/"Gamma", "acme"/"beta", "acme"/"alpha", "zeta"/"Alpha" |
      | versioned   | project  | "acme"/"Gamma", "acme"/"alpha", "acme"/"beta", "zeta"/"Alpha" |
      | versioned   | -project | "zeta"/"Alpha", "acme"/"Gamma", "acme"/"alpha", "acme"/"beta" |
      | unversioned | name     | "acme"/"alpha", "zeta"/"Alpha", "acme"/"beta", "acme"/"Gamma" |
      | unversioned | -name    | "acme"/"Gamma", "acme"/"beta", "acme"/"alpha", "zeta"/"Alpha" |
      | unversioned | project  | "acme"/"Gamma", "acme"/"alpha", "acme"/"beta", "zeta"/"Alpha" |
      | unversioned | -project | "zeta"/"Alpha", "acme"/"Gamma", "acme"/"alpha", "acme"/"beta" |

  Scenario Outline: Networks sort by when they were updated, either way, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "zeta" is created
    And network "b-first" is created in "zeta" on the "pypsa" framework
    And the clock passes a whole second
    And project "acme" is created
    And network "a-second" is created in "acme" on the "pypsa" framework
    And every network is listed with "sort=-updated_at"
    Then the API answers 200
    And the network listing reads "acme"/"a-second", "zeta"/"b-first"
    When every network is listed with "sort=updated_at"
    Then the API answers 200
    And the network listing reads "zeta"/"b-first", "acme"/"a-second"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: An unknown sort is refused
    Given a running API against an empty versioned warehouse
    When every network is listed with "sort=buses"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"

  Scenario: A search holding the NUL character is refused
    Given a running API against an empty versioned warehouse
    When every network is listed with "search=a%00b"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"

  Scenario: A project holding the NUL character is refused
    Given a running API against an empty versioned warehouse
    When every network is listed with "project=a%00b"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
