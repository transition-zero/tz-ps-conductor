# Bound to tests/steps/values_query.py and run by tests/test_features.py.
#
# Five generators: g1 gas at north, 10 MW and committable; g2 gas at south, -4 MW; g3
# wind at north, 6 MW; g4 wind at north, stating no p_nom, so it holds PyPSA's default of
# 0; and g5 at south, 1 MW, with no carrier. Only g1 states committable, so the others
# hold its default of false. The groups of a key rank by the sum of their
# components' absolute values.

Feature: Read one value of the components, grouped by up to three keys

  Scenario Outline: A value that does not vary is grouped and combined on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And the five generators in "acme"/"baseline"
    When their "p_nom" is grouped by "carrier"
    Then the API answers 200
    And the "carrier" groups are "gas, wind, none"
    And the only series holds "6, 6, 1"
    When their "p_nom" is grouped by "carrier" as the "mean"
    Then the only series holds "3, 3, 1"
    When their "p_nom" is grouped by "carrier" as the "max"
    Then the only series holds "10, 6, 1"
    When their "p_nom" is grouped by "carrier" as the "min"
    Then the only series holds "-4, 0, 1"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Each series runs along the first key, one for each group of the others, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And the five generators in "acme"/"baseline"
    When their "p_nom" is grouped by "carrier, bus"
    Then the API answers 200
    And the "bus" groups are "north, south"
    And the series "0" holds "10, 6, none"
    And the series "1" holds "-4, none, 1"
    When their "p_nom" is grouped by "bus, carrier, committable"
    Then the API answers 200
    And the "committable" groups are "false, true"
    And the series "0, 0" holds "none, -4"
    And the series "0, 1" holds "10, none"
    And the series "1, 0" holds "6, none"
    And the series "2, 0" holds "none, 1"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A limit keeps the largest groups, with or without Other, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And the five generators in "acme"/"baseline"
    When their "p_nom" is grouped by "carrier" keeping the largest 1 "carrier" and Other
    Then the API answers 200
    And the "carrier" groups are "gas" and Other, of 3
    And the only series holds "6, 7"
    When their "p_nom" is grouped by "carrier, bus" keeping the largest 1 "bus"
    Then the API answers 200
    And the "bus" groups are "north", of 2
    And the series "0" holds "10, 6, none"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Positive and negative parts are answered apart, and filters apply first, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And the five generators in "acme"/"baseline"
    When their "p_nom" is grouped by "carrier" split by sign
    Then the API answers 200
    And the only series has positive parts "10, 6, 1" and negative parts "-4, 0, 0"
    When their "p_nom" is grouped by "bus" where "carrier" is "gas"
    Then the API answers 200
    And the only series holds "10, -4"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A measure a solve computed is summed over the window on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the "supply" measure of "acme"/"baseline" is grouped by "time, carrier"
    Then the API answers 200
    And the "carrier" groups are "gas, wind"
    And the series "0" holds "20, 20"
    And the series "1" holds "20, 20"
    When the "supply" measure of "acme"/"baseline" is grouped by "carrier"
    Then the API answers 200
    And the only series holds "40, 40"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
