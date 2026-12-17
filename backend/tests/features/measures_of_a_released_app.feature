# Bound to tests/steps/measures_by_label.py, with wordings from network_dimensions.py and
# pypsa_stochastic_solve.py, and run by tests/test_features.py.
#
# An app released before stochastic scenarios finds a network's measures in three places:
# the file its stored document names under "run_values", the entry "run_values.parquet" of
# its version in git, and the git ref "run-values" of that version, which holds the
# measures added after the solve. It adds every row of a measure, so it must find none of
# a network that holds one set of rows for each stochastic scenario.
#
# The gas price network is the one measures_by_label.feature describes: the operating cost
# of every component is 60.03 in "low" and 100.03 in "high", and 60.03 with no stochastic
# scenario.

Feature: Measures as an app released before stochastic scenarios finds them

  Scenario Outline: A released app finds no measures of a network with stochastic scenarios, on a <backend> warehouse
    Given the scenarios warehouse is <backend>
    And a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios
    When the scenarios network is solved
    Then a released app finds no measures of the scenarios network

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A released app finds no measures the job added to a network with stochastic scenarios, on a <backend> warehouse
    Given the scenarios warehouse is <backend>
    And a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios
    And the scenarios network is solved by a solve that keeps no measures
    When the measures job runs
    Then a released app finds no measures of the scenarios network
    And the stored network names a measures file under "run_values_by_label"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A released app still finds the measures of a network with no dimension, on a <backend> warehouse
    Given the scenarios warehouse is <backend>
    And a scenarios project "acme"
    And the gas price network "plain" with no stochastic scenarios
    When the scenarios network is solved
    Then a released app finds the total of "opex" as 60.03 in every place it reads

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A released app still finds the measures the job added to a network with no dimension, on a <backend> warehouse
    Given the scenarios warehouse is <backend>
    And a scenarios project "acme"
    And the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved by a solve that keeps no measures
    When the measures job runs
    Then a released app finds the total of "opex" as 60.03 in every place it reads

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
