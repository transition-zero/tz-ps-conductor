# Bound to tests/steps/measures_by_label.py, with wordings from label_reads.py,
# network_dimensions.py and pypsa_stochastic_solve.py, and run by tests/test_features.py.
#
# The gas price network is the one pypsa_stochastic_solve.feature describes. Its gas
# energy costs 60 per MWh, and 100 in the stochastic scenario "high". A solve builds 5 MW
# of solar and 1 MW of gas, and in each stochastic scenario gas supplies 1 MWh and solar
# 3 MWh. So the operating cost of gas is 60 in "low" and 100 in "high", that of solar is
# 0.03 in both, and the capital cost is 5 for gas and 50 for solar in both.
#
# A measures query names the network's path below /api/projects/acme/networks/<name>, and
# "{run}" stands for the id of its solve.

Feature: Measures of one label
  A network that holds stochastic scenarios holds one set of measures for each of them.
  A measures query names one stochastic scenario in `coordinates` and reads its set, and
  no query adds the sets of two stochastic scenarios together.

  Background:
    Given a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios

  Scenario Outline: A measures query that names a stochastic scenario answers the measures of that scenario
    Given the scenarios network is solved
    When the measures query POST <path> {"measures": ["opex", "capex"], "group_by": ["component"], "coordinates": {"scenario": "<key>"}} is sent
    Then the HTTP request answers 200 as application/json
    And the measures body answers the totals of "opex" as {"gas": <opex>, "solar": 0.03}
    And the measures body answers the totals of "capex" as {"gas": 5.0, "solar": 50.0}

    Examples:
      | path                       | key  | opex  |
      | /results/measures:query    | low  | 60.0  |
      | /results/measures:query    | high | 100.0 |
      | /runs/{run}/measures:query | low  | 60.0  |
      | /runs/{run}/measures:query | high | 100.0 |

  Scenario Outline: A measures query never adds the measures of two stochastic scenarios together
    Given the scenarios network is solved
    When the measures query POST <path> {"measures": ["opex", "capex"], "group_by": [], "coordinates": {"scenario": "<key>"}} is sent
    Then the HTTP request answers 200 as application/json
    And the measures body answers the totals of "opex" as {"": <opex>}
    And the measures body answers the totals of "capex" as {"": 55.0}

    Examples:
      | path                       | key  | opex   |
      | /results/measures:query    | low  | 60.03  |
      | /results/measures:query    | high | 100.03 |
      | /runs/{run}/measures:query | low  | 60.03  |
      | /runs/{run}/measures:query | high | 100.03 |

  Scenario Outline: A measures query over time answers the timesteps of one stochastic scenario
    Given the scenarios network is solved
    When the measures query POST /runs/{run}/measures:query {"measures": ["opex"], "group_by": ["component"], "filters": {"component": ["gas"]}, "over_time": true, "coordinates": {"scenario": "<key>"}} is sent
    Then the HTTP request answers 200 as application/json
    And the measures body answers the values of "opex" as {"gas": [<opex>, 0.0, 0.0, 0.0]}

    Examples:
      | key  | opex  |
      | low  | 60.0  |
      | high | 100.0 |

  Scenario Outline: A measures query that names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the measures query POST <path> <body> is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | path                       | body                    |
      | /results/measures:query    | {}                      |
      | /results/measures:query    | {"measures": ["opex"]}  |
      | /results/measures:query    | {"coordinates": {}}     |
      | /runs/{run}/measures:query | {}                      |
      | /runs/{run}/measures:query | {"measures": ["opex"]}  |

  Scenario Outline: A measures query that names a label or a dimension the network does not hold is refused
    Given the scenarios network is solved
    When the measures query POST <path> {"coordinates": <coordinates>} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "<problem>" naming <names>

    Examples:
      | path                       | coordinates                             | problem           | names                |
      | /results/measures:query    | {"scenario": "medium"}                  | unknown-label     | "'scenario'", "'medium'" |
      | /results/measures:query    | {"period": "2030"}                      | unknown-dimension | "'period'"           |
      | /results/measures:query    | {"scenario": "low", "period": "2030"}   | unknown-dimension | "'period'"           |
      | /runs/{run}/measures:query | {"scenario": "medium"}                  | unknown-label     | "'scenario'", "'medium'" |
      | /runs/{run}/measures:query | {"period": "2030"}                      | unknown-dimension | "'period'"           |

  Scenario Outline: A measures query whose coordinates are not one key for each dimension is refused as not valid
    Given the scenarios network is solved
    When the measures query POST /runs/{run}/measures:query {"coordinates": <coordinates>} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "validation-failed"

    Examples:
      | coordinates            |
      | {"scenario": ""}       |
      | {"": "low"}            |
      | {"scenario": ["low"]}  |
      | "scenario=low"         |

  Scenario: A measures query of a network that is not solved answers that before it reads a label
    Given the scenarios network is saved
    When the measures query POST /results/measures:query {} is sent
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

  Scenario Outline: A network with no dimension answers its measures as before
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the measures query POST <path> {"measures": ["opex", "capex"], "group_by": ["component"]} is sent
    Then the HTTP request answers 200 as application/json
    And the measures body answers the totals of "opex" as {"gas": 60.0, "solar": 0.03}
    And the measures body answers the totals of "capex" as {"gas": 5.0, "solar": 50.0}

    Examples:
      | path                       |
      | /results/measures:query    |
      | /runs/{run}/measures:query |

  Scenario Outline: A network with no dimension takes no coordinate in a measures query
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the measures query POST <path> {"coordinates": {"scenario": "low"}} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"

    Examples:
      | path                       |
      | /results/measures:query    |
      | /runs/{run}/measures:query |

  Scenario Outline: A derived value of a network with stochastic scenarios is refused where the request names none of them
    Given the scenarios network is solved
    When the derived value sum(opex(Generator)) is calculated from <path>
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario Outline: A derived value that reads inputs alone answers at a stochastic scenario
    Given the scenarios network is solved
    When the derived value sum(Generator.capital_cost) is calculated from <path>?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers 15

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario Outline: A values query whose formula reads a measure of a network with stochastic scenarios is refused
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "<expression>"} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | expression           |
      | sum(opex(Generator)) |
      | opex(Generator)      |

  Scenario: A values query of several formulas is refused where one reads a measure of a network with stochastic scenarios
    Given the scenarios network is solved
    When the measures query POST /values:query {"expressions": ["Generator.capital_cost", "opex(Generator)"], "group_by": ["component"]} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

  Scenario: A values query of a network that is not solved answers that before it asks for a label
    Given the scenarios network is saved
    When the measures query POST /values:query {"expression": "sum(opex(Generator))"} is sent
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

  Scenario: A values query of inputs alone still answers for a network with stochastic scenarios
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(Generator.capital_cost)"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value 15

  Scenario: A values query whose formula reads a measure of a network with no dimension answers as before
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(opex(Generator))"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value 60.03

  Scenario: The answers job stores no answer for a panel that reads a measure of a network with stochastic scenarios
    Given the scenarios network is solved
    And the scenarios network shows a panel of sum(opex(Generator))
    When the answers job works the panel out
    Then the panel is stored as tried and holds no answer

  Scenario: A figure that reads results is not worked out for a network with stochastic scenarios
    When the scenarios network is solved
    Then the stored figure "curtailment" of the scenarios network holds no value
    And the stored figure "co2_emissions" of the scenarios network holds no value
    And the stored figure "peak_line_loading" of the scenarios network holds no value
    And the stored figure "installed_generator_capacity_by_carrier" of the scenarios network holds a value

  Scenario: A figure that reads results is worked out as before for a network with no dimension
    Given the gas price network "plain" with no stochastic scenarios
    When the scenarios network is solved
    Then the stored figure "curtailment" of the scenarios network holds 8.5

  Scenario: A figure that reads results holds no number once its network gains stochastic scenarios
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    And the current version holds the stored figure "curtailment" as 8.5
    When the solved network gains the stochastic scenarios "low" and "high"
    Then the stored figure "curtailment" of the current version holds no number
    And the stored figure "co2_emissions" of the current version holds no number
    And the stored figure "installed_generator_capacity_by_carrier" of the current version holds a number

  Scenario Outline: A derived value that reads a measure of a network with no dimension answers as before
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the derived value sum(opex(Generator)) is calculated from <path>
    Then the HTTP request answers 200 as application/json
    And the derived value answers 60.03

    Examples:
      | path                               |
      | /results/derived-values:calculate  |
      | /runs/{run}/derived-values:calculate |

  Scenario: A solve of a network with stochastic scenarios keeps every measure for each of them
    When the scenarios network is solved
    Then the solved network holds every measure PyPSA declares
    # The network has no line and no storage, so three measures hold no row.
    And the stored rows of each measure but "congestion_rent", "optimal_energy_capacity", "installed_energy_capacity" name the stochastic scenarios "scenario=high" and "scenario=low" and no other

  Scenario: A network with stochastic scenarios names its measures file under a key of its own
    When the scenarios network is solved
    Then the stored network names a measures file under "run_values_by_label"
    And the stored network names no measures file under "run_values"

  Scenario: A network with no dimension names its measures file under the key it had before
    Given the gas price network "plain" with no stochastic scenarios
    When the scenarios network is solved
    Then the stored network names a measures file under "run_values"
    And the stored network names no measures file under "run_values_by_label"
    And the stored measures hold no stochastic scenario

  Scenario: A solve of a network with stochastic scenarios is handed a key of its own for its measures
    Given the handovers that hold measures are recorded
    When the scenarios network is solved
    Then each recorded handover names its measures under "run_values_by_label" alone

  Scenario: A solve of a network with no dimension is handed the key it had before for its measures
    Given the gas price network "plain" with no stochastic scenarios
    And the handovers that hold measures are recorded
    When the scenarios network is solved
    Then each recorded handover names its measures under "run_values" alone

  Scenario: The measures job hands a network with stochastic scenarios a key of its own for its measures
    Given the scenarios network is solved by a solve that keeps no measures
    And the handovers that hold measures are recorded
    When the measures job runs
    Then each recorded handover names its measures under "run_values_by_label" alone

  Scenario: The measures job finds nothing to work out after a solve of a network with stochastic scenarios
    Given the scenarios network is solved
    When the measures job runs
    Then the measures job started no process
    And no measure of the scenarios network is recorded as failed

  Scenario: The measures job finds nothing to work out after a restart either
    Given the scenarios network is solved
    And the measures job ran
    When the measures job runs after a restart
    Then the measures job started no process
    And no measure of the scenarios network is recorded as failed

  Scenario Outline: A network with stochastic scenarios solved before its measures gains them for each stochastic scenario
    Given the scenarios network is solved by a solve that keeps no measures
    When the measures job runs
    And the measures query POST /runs/{run}/measures:query {"measures": ["opex", "capex"], "group_by": ["component"], "coordinates": {"scenario": "<key>"}} is sent
    Then the HTTP request answers 200 as application/json
    And the measures body answers the totals of "opex" as {"gas": <opex>, "solar": 0.03}
    And the measures body answers the totals of "capex" as {"gas": 5.0, "solar": 50.0}
    And the measures body names no measure as still being computed or as unavailable

    Examples:
      | key  | opex  |
      | low  | 60.0  |
      | high | 100.0 |

  Scenario: A measure the job adds to a network with stochastic scenarios keeps the key of its own
    Given the scenarios network is solved by a solve that keeps no measures
    When the measures job runs
    Then the stored network names a measures file under "run_values_by_label"
    And the stored network names no measures file under "run_values"

  Scenario: A measures query that names a measure the framework does not declare answers that and not the label
    Given the scenarios network is solved
    When the measures query POST /results/measures:query {"measures": ["bogus"], "group_by": []} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "validation-failed"
