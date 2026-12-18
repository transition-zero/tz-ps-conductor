# Bound to tests/steps/expressions_by_label.py, with wordings from measures_by_label.py,
# label_reads_over_http.py, network_dimensions.py and pypsa_stochastic_solve.py, and run by
# tests/test_features.py.
#
# The gas price network is the one measures_by_label.feature describes. Gas costs 60 per
# MWh, and 100 in the stochastic scenario "high", which holds that number as a member; the
# stochastic scenario "low" holds none and reads the plain 60. Solar costs 0.01 per MWh.
# In each stochastic scenario gas supplies 1 MWh and solar 3 MWh, so the energy of each
# generator times its cost is 60.03 in "low" and 100.03 in "high".

Feature: Formulas of one label
  A network that holds stochastic scenarios holds each result and each measure once for
  each of them. A read of derived values names one stochastic scenario in `coordinate`,
  and every formula is worked out there: an input reads the value it takes in that
  stochastic scenario, and a result and a measure read what the solve wrote for it.

  Background:
    Given a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios

  Scenario Outline: A derived value that reads a measure answers the measure of the stochastic scenario named
    Given the scenarios network is solved
    When the derived value sum(opex(Generator)) is calculated from <path>?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <cost>

    Examples:
      | path                                 | key  | cost   |
      | /results/derived-values:calculate    | low  | 60.03  |
      | /results/derived-values:calculate    | high | 100.03 |
      | /runs/{run}/derived-values:calculate | low  | 60.03  |
      | /runs/{run}/derived-values:calculate | high | 100.03 |

  Scenario Outline: A derived value reads a result and an input at the stochastic scenario named
    Given the scenarios network is solved
    When the derived value sum(Generator.p * Generator.marginal_cost) is calculated from <path>?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <cost>

    Examples:
      | path                                 | key  | cost   |
      | /results/derived-values:calculate    | low  | 60.03  |
      | /results/derived-values:calculate    | high | 100.03 |
      | /runs/{run}/derived-values:calculate | low  | 60.03  |
      | /runs/{run}/derived-values:calculate | high | 100.03 |

  Scenario Outline: A derived value reads an input a stochastic scenario holds no member of from the plain value
    Given the scenarios network is solved
    When the derived value max(Generator.marginal_cost) is calculated from /results/derived-values:calculate?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <cost>

    Examples:
      | key  | cost |
      | low  | 60   |
      | high | 100  |

  Scenario Outline: A derived value reads an input series at the stochastic scenario named
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the derived value sum(Generator["solar"].p_max_pu) is calculated from /results/derived-values:calculate?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <total>

    Examples:
      | key  | total |
      | low  | 1.7   |
      | high | 0.85  |

  # Solar holds 0, 0.5, 1 and 0.2 and gas the default 1 in each of the 4 timesteps, so the
  # plain sum is 1.7 + 4. Only solar holds a member, so the read takes the member for solar
  # and the plain value for gas.
  Scenario Outline: A derived value reads a member series only some of the components hold
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the derived value sum(Generator.p_max_pu) is calculated from <path>?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <total>

    Examples:
      | path                                 | key  | total |
      | /results/derived-values:calculate    | low  | 5.7   |
      | /results/derived-values:calculate    | high | 4.85  |
      | /runs/{run}/derived-values:calculate | low  | 5.7   |
      | /runs/{run}/derived-values:calculate | high | 4.85  |

  Scenario Outline: A derived value reads a member that is one number where the plain value is a series
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.5
    And the scenarios network is solved
    When the derived value sum(Generator.p_max_pu) is calculated from /results/derived-values:calculate?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <total>

    Examples:
      | key  | total |
      | low  | 5.7   |
      | high | 6     |

  Scenario Outline: A values query reads a member series only some of the components hold
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(Generator[scenario=\"<key>\"].p_max_pu)"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value <total>

    Examples:
      | key  | total |
      | low  | 5.7   |
      | high | 4.85  |

  Scenario Outline: A values query reads a member that is one number where the plain value is a series
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.5
    And the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(Generator[scenario=\"<key>\"].p_max_pu)"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value <total>

    Examples:
      | key  | total |
      | low  | 5.7   |
      | high | 6     |

  Scenario Outline: The derived values a network holds are worked out at the stochastic scenario named
    Given the scenarios network holds the derived value "cost" as sum(Generator.p * Generator.marginal_cost)
    And the scenarios network is solved
    When the label read GET <path>?coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the derived value answers <cost>

    Examples:
      | path                        | key  | cost   |
      | /results/derived-values     | low  | 60.03  |
      | /results/derived-values     | high | 100.03 |
      | /runs/{run}/derived-values  | low  | 60.03  |
      | /runs/{run}/derived-values  | high | 100.03 |

  Scenario Outline: A read of derived values that names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the derived value sum(opex(Generator)) is calculated from <path>
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario Outline: A read of the derived values a network holds that names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the label read GET <path> is requested
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | path                       |
      | /results/derived-values    |
      | /runs/{run}/derived-values |

  Scenario Outline: A read of derived values that names a label or a dimension the network does not hold is refused
    Given the scenarios network is solved
    When the derived value sum(opex(Generator)) is calculated from <path>?coordinate=<coordinate>
    Then the HTTP request answers 422 as application/problem+json with the problem "<problem>" naming <names>

    Examples:
      | path                                 | coordinate      | problem           | names                    |
      | /results/derived-values:calculate    | scenario=medium | unknown-label     | "'scenario'", "'medium'" |
      | /results/derived-values:calculate    | period=2030     | unknown-dimension | "'period'"               |
      | /runs/{run}/derived-values:calculate | scenario=medium | unknown-label     | "'scenario'", "'medium'" |
      | /runs/{run}/derived-values:calculate | period=2030     | unknown-dimension | "'period'"               |

  Scenario Outline: A read of derived values of a network that is not solved answers that before it reads a label
    Given the scenarios network is saved
    When the derived value sum(opex(Generator)) is calculated from /results/derived-values:calculate<query>
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

    Examples:
      | query                       |
      |                             |
      | ?coordinate=scenario=medium |

  Scenario Outline: A formula that names the stochastic scenario of the request is worked out there
    Given the scenarios network is solved
    When the derived value sum(Generator[scenario="<key>"].p * Generator.marginal_cost) is calculated from /results/derived-values:calculate?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <cost>

    Examples:
      | key  | cost   |
      | low  | 60.03  |
      | high | 100.03 |

  Scenario: A formula that names another stochastic scenario than the request answers its problem
    Given the scenarios network is solved
    When the derived value sum(Generator[scenario="high"].p) is calculated from /results/derived-values:calculate?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "`scenario` is `high` here and `low` in the request"

  Scenario: A formula that names two stochastic scenarios answers its problem
    Given the scenarios network is solved
    When the derived value sum(Generator[scenario="low"].p - Generator[scenario="high"].p) is calculated from /results/derived-values:calculate?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "One formula reads one label of `scenario`"

  Scenario: A formula that names a stochastic scenario the network does not hold answers its problem
    Given the scenarios network is solved
    When the derived value sum(Generator[scenario="medium"].p) is calculated from /results/derived-values:calculate?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "The network holds no label `medium` of `scenario`"

  Scenario: A formula that selects a stochastic scenario with anything but an equals sign answers its problem
    Given the scenarios network is solved
    When the derived value sum(Generator[scenario!="low"].p) is calculated from /results/derived-values:calculate?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "`scenario` names one label"

  Scenario Outline: A network with no dimension answers a derived value as before
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the derived value sum(Generator.p * Generator.marginal_cost) is calculated from <path>
    Then the HTTP request answers 200 as application/json
    And the derived value answers 60.03

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario Outline: A network with no dimension takes no coordinate in a read of derived values
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the derived value sum(Generator.p) is calculated from <path>?coordinate=scenario=low
    Then the HTTP request answers 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario: A network with no dimension refuses a formula that filters by a dimension it does not hold
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the solved network works out sum(Generator[scenario="low"].p)
    Then the library refuses the formula with a problem that names "`scenario`"

  Scenario: A library read of derived values names the stochastic scenario in its coordinates
    Given the scenarios network is solved
    When the library works out sum(opex(Generator)) at the coordinates {"scenario": "high"}
    Then the library derived value answers 100.03

  Scenario: A library read of derived values that names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the library works out sum(opex(Generator)) at the coordinates {}
    Then the library refuses the read as needing a label of "scenario"

  Scenario Outline: A library read of measures that names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the library reads the measure "opex" through the <owner> at the coordinates {}
    Then the library refuses the read as needing a label of "scenario"

    Examples:
      | owner   |
      | project |
      | runner  |

  Scenario Outline: A library read of measures that names a stochastic scenario answers the measures of that scenario
    Given the scenarios network is solved
    When the library reads the measure "opex" through the <owner> at the coordinates {"scenario": "high"}
    Then the library measure totals 100.03

    Examples:
      | owner   |
      | project |
      | runner  |

  Scenario: A solved network in memory works a formula out at the stochastic scenario the formula names
    Given the scenarios network is solved
    When the solved network works out sum(Generator[scenario="high"].p * Generator.marginal_cost)
    Then the library derived value answers 100.03

  Scenario: A solved network in memory refuses a formula of a result that names no stochastic scenario
    Given the scenarios network is solved
    When the solved network works out sum(Generator.p)
    Then the library refuses the formula with a problem that names "Name one"

  Scenario Outline: A values query whose formula names a stochastic scenario answers the values of that scenario
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "Generator[scenario=\"<key>\"].p * Generator.marginal_cost"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the mean over time <cost>

    Examples:
      | key  | cost    |
      | low  | 15.0075 |
      | high | 25.0075 |

  Scenario: A values query whose formula reads a result and names no stochastic scenario is refused as needing a label
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "Generator.p"} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

  Scenario Outline: A values query of a measure whose formula names a stochastic scenario answers the measure of that scenario
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(opex(Generator[scenario=\"<key>\"]))"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value <cost>

    Examples:
      | key  | cost   |
      | low  | 60.03  |
      | high | 100.03 |

  Scenario: The answers job stores the measure of the stochastic scenario a panel names
    Given the scenarios network is solved
    And the scenarios network shows a panel of sum(opex(Generator[scenario="high"]))
    When the answers job works the panel out
    Then the stored answer of sum(opex(Generator[scenario="high"])) is 100.03

  Scenario: A values query whose formula names two stochastic scenarios answers the problem of the formula
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "Generator[scenario=\"low\"].p + Generator[scenario=\"high\"].p"} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "invalid-derived-values" naming "`scenario`"

  Scenario Outline: A values query on a network that is not solved answers that before it asks for a label
    Given the scenarios network is saved
    When the measures query POST /values:query {"expression": "<formula>"} is sent
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

    Examples:
      | formula              |
      | Generator.p          |
      | sum(opex(Generator)) |

  Scenario Outline: A values query whose formula has a problem of its own answers that problem and not the label
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "<formula>"} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "invalid-derived-values" naming "<problem>"

    Examples:
      | formula                      | problem                            |
      | capacity_factor(1)           | `capacity_factor` takes components |
      | opex(Generator.p)            | `opex` takes components            |
      | sum(Generator.p, over=bogus) | `over` takes `components` or `time` |

  Scenario Outline: A derived value whose formula has a problem of its own answers the same problem at a stochastic scenario
    Given the scenarios network is solved
    When the derived value <formula> is calculated from /results/derived-values:calculate?coordinate=scenario=low
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "<problem>"

    Examples:
      | formula                      | problem                            |
      | capacity_factor(1)           | `capacity_factor` takes components |
      | opex(Generator.p)            | `opex` takes components            |
      | sum(Generator.p, over=bogus) | `over` takes `components` or `time` |

  Scenario Outline: A filter on an input that holds a member is refused in a read at a stochastic scenario that holds one
    Given the scenarios network is solved
    When the derived value sum(Generator[marginal_cost > 80].p_nom_opt) is calculated from <path>?coordinate=scenario=high
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "a filter cannot compare `marginal_cost`"

    Examples:
      | path                                 |
      | /results/derived-values:calculate    |
      | /runs/{run}/derived-values:calculate |

  Scenario Outline: A filter on an input still answers where the stochastic scenario or the input holds no member
    Given the scenarios network is solved
    When the derived value <formula> is calculated from /results/derived-values:calculate?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <total>

    Examples:
      | formula                                      | key  | total |
      | sum(Generator[marginal_cost > 80].p_nom_opt) | low  | 0     |
      | sum(Generator[marginal_cost > 50].p_nom_opt) | low  | 1     |
      | sum(Generator[capital_cost >= 0].p_nom_opt)  | high | 6     |

  Scenario Outline: A derived value reads the plain series of a component that holds no member beside one that holds a member
    Given the gas price Generator "gas" has a p_max_pu of [0.5, 0.5, 0.5, 0.5]
    And in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the derived value sum(Generator.p_max_pu) is calculated from <path>?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers <total>

    Examples:
      | path                                 | key  | total |
      | /results/derived-values:calculate    | low  | 3.7   |
      | /results/derived-values:calculate    | high | 2.85  |
      | /runs/{run}/derived-values:calculate | low  | 3.7   |
      | /runs/{run}/derived-values:calculate | high | 2.85  |

  Scenario Outline: A values query reads the plain series of a component that holds no member beside one that holds a member
    Given the gas price Generator "gas" has a p_max_pu of [0.5, 0.5, 0.5, 0.5]
    And in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(Generator[scenario=\"<key>\"].p_max_pu)"} is sent
    Then the HTTP request answers 200 as application/json
    And the values body answers the one value <total>

    Examples:
      | key  | total |
      | low  | 3.7   |
      | high | 2.85  |

  Scenario Outline: A filter on a result is refused in a read at a stochastic scenario
    Given the scenarios network is solved
    When the derived value sum(Generator[p_nom_opt > 0].p_nom_opt) is calculated from <path>?coordinate=scenario=<key>
    Then the HTTP request answers 200 as application/json
    And the derived value answers a problem that names "a filter cannot compare the result `p_nom_opt`"

    Examples:
      | path                                 | key  |
      | /results/derived-values:calculate    | low  |
      | /results/derived-values:calculate    | high |
      | /runs/{run}/derived-values:calculate | low  |
      | /runs/{run}/derived-values:calculate | high |

  Scenario: A values query refuses a filter on a result at the stochastic scenario its formula names
    Given the scenarios network is solved
    When the measures query POST /values:query {"expression": "sum(Generator[scenario=\"high\", p_nom_opt > 0].p_nom_opt)"} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "invalid-derived-values" naming "cannot be filtered by `p_nom_opt`"

  Scenario: A solved network in memory refuses a filter on a result at the stochastic scenario its formula names
    Given the scenarios network is solved
    When the solved network works out sum(Generator[scenario="high", p_nom_opt > 0].p_nom_opt)
    Then the library refuses the formula with a problem that names "cannot be filtered by `p_nom_opt`"

  Scenario: A filter on a result still answers on a network with no dimension
    Given the gas price network "plain" with no stochastic scenarios
    And the scenarios network is solved
    When the derived value sum(Generator[p_nom_opt > 0].p_nom_opt) is calculated from /results/derived-values:calculate
    Then the HTTP request answers 200 as application/json
    And the derived value answers 6

  Scenario Outline: A values query of several formulas answers a formula's own problem before a missing label in either order
    Given the scenarios network is solved
    When the measures query POST /values:query {"expressions": [<formulas>], "group_by": ["component"]} is sent
    Then the HTTP request answers 422 as application/problem+json with the problem "invalid-derived-values" naming "`opex` takes components"

    Examples:
      | formulas                           |
      | "Generator.p", "opex(Generator.p)" |
      | "opex(Generator.p)", "Generator.p" |
