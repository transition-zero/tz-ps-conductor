# Bound to tests/steps/network_dimensions_over_http.py, with wordings from series_patch.py
# and api_lifecycle.py, and run by tests/test_features.py.
#
# The network is the dispatch network of series_patch.feature over "t0" and "t1": bus
# "zone_1", generator "gas" and load "demand".

Feature: Declaring and changing stochastic scenarios over HTTP
  A client replaces the dimensions of a network with one write. A label it removes must be
  named, and the members of that label are removed in the same version.

  Scenario Outline: Stochastic scenarios are declared on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the stochastic scenarios of the network are written as low "Low gas price" at 0.4 and high "High gas price" at 0.6
    Then the API answers 200
    And the response is served as application/json
    And the ETag names the version the body reports
    When network "baseline" of "acme" is fetched
    Then the network reports the stochastic scenarios low "Low gas price" at 0.4 and high "High gas price" at 0.6

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: The weights of the stochastic scenarios are changed on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the stochastic scenarios of the network are written as low "Low gas price" at 0.4 and high "High gas price" at 0.6
    When the stochastic scenarios of the network are written as low "Low gas price" at 0.25 and high "High gas price" at 0.75
    Then the API answers 200
    And the response is served as application/json
    When network "baseline" of "acme" is fetched
    Then the network reports the stochastic scenarios low "Low gas price" at 0.25 and high "High gas price" at 0.75

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A label is removed with its members on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the stochastic scenarios of the network are written as low "Low gas price" at 0.4 and high "High gas price" at 0.6
    And generator "gas" holds the series member "p_max_pu[scenario=high]" of [0.1, 0.2]
    And generator "gas" holds the series member "p_max_pu[scenario=low]" of [0.3, 0.4]
    When the stochastic scenarios of the network are checked as low "Low gas price" at 1.0, removing "high"
    Then the check reports no problem
    And the check counts 1 member of the label "high"
    When the stochastic scenarios of the network are written as low "Low gas price" at 1.0, removing "high"
    Then the API answers 200
    And the response is served as application/json
    And the generators hold the series ["p_max_pu[scenario=low]"]
    When network "baseline" of "acme" is fetched
    Then the network reports the stochastic scenarios low "Low gas price" at 1.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A write that leaves out a label without naming it is refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the stochastic scenarios of the network are written as low "Low gas price" at 0.4 and high "High gas price" at 0.6
    And generator "gas" holds the series member "p_max_pu[scenario=high]" of [0.1, 0.2]
    When the stochastic scenarios of the network are written as low "Low gas price" at 1.0
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-label-removal"
    And the generators hold the series ["p_max_pu[scenario=high]"]
    When network "baseline" of "acme" is fetched
    Then the network reports the stochastic scenarios low "Low gas price" at 0.4 and high "High gas price" at 0.6

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: Weights that do not sum to 1 are refused on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the stochastic scenarios of the network are written as low "Low gas price" at 0.4 and high "High gas price" at 0.5
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "invalid-dimensions"
    When network "baseline" of "acme" is fetched
    Then the network reports no dimension

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
