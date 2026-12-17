# Bound to tests/steps/label_reads_over_http.py, with wordings from label_reads.py,
# network_dimensions.py and pypsa_stochastic_solve.py, and run by tests/test_features.py.
#
# The gas price network is the one pypsa_stochastic_solve.feature describes: gas costs 60
# per MWh, and 100 in the stochastic scenario "high". A label read names the network's
# path below /api/projects/acme/networks/<name>, and "{run}" stands for the id of its solve.

Feature: Reading the values of one label over HTTP
  A read route takes `coordinate`, as `dimension=key`, and then answers the value each
  attribute takes at that label under the attribute's own name. A CSV request takes the
  same in `coordinates` of its body. A read of the results must name a label of each
  dimension the network holds.

  Background:
    Given a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios

  Scenario Outline: Component columns over HTTP answer each attribute's value in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the label read GET /components:columns?type=generators&attribute=generators.marginal_cost&attribute=generators.p_max_pu&aggregate=mean&coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["types"]["generators"]["columns"] as {"marginal_cost": [<cost>, 0.01], "p_max_pu": [None, "Series"]}
    And the HTTP body answers body["types"]["generators"]["members"] as <members>
    And the HTTP body answers body["aggregates"]["mean"]["generators"]["p_max_pu"] as {"solar": <mean>}

    Examples:
      | key  | cost  | members                                         | mean   |
      | high | 100.0 | {"marginal_cost": ["gas"], "p_max_pu": ["solar"]} | 0.2125 |
      | low  | 60.0  | {}                                              | 0.425  |

  Scenario: Component columns over HTTP with no coordinate answer what is stored and name no member
    Given the scenarios network is saved
    When the label read GET /components:columns?type=generators&attribute=generators.marginal_cost is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["types"]["generators"] as {"name": ["gas", "solar"], "columns": {"marginal_cost": [60.0, 0.01]}, "total": 2}

  Scenario Outline: Component columns over HTTP answer the constant that replaces a series in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the label read GET /components:columns?type=generators&attribute=generators.p_max_pu&coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["types"]["generators"]["columns"]["p_max_pu"] as [None, <value>]

    Examples:
      | key  | value    |
      | high | 0.25     |
      | low  | "Series" |

  Scenario Outline: A component page over HTTP answers each attribute's value in one stochastic scenario
    Given the scenarios network is saved
    When the label read GET /components/generators?coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers [item["marginal_cost"] for item in body["items"]] as [<cost>, 0.01]
    And the HTTP body answers sorted(name for item in body["items"] for name in item if "[" in name) as []
    And the HTTP body answers body["members"] as <members>

    Examples:
      | key  | cost  | members                    |
      | high | 100.0 | {"marginal_cost": ["gas"]} |
      | low  | 60.0  | {}                         |

  Scenario Outline: A component page over HTTP answers the constant that replaces a series in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the label read GET /components/generators?coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["items"][1].get("p_max_pu") as <value>
    And the HTTP body answers body["members"].get("p_max_pu") as <members>

    Examples:
      | key  | value | members   |
      | high | 0.25  | ["solar"] |
      | low  | None  | None      |

  Scenario Outline: A component page over HTTP leaves out the series that replaces a constant in one stochastic scenario
    Given in "high" the gas price Generator "gas" has a marginal_cost of [70.0, 80.0, 90.0, 100.0]
    And the scenarios network is saved
    When the label read GET /components/generators?coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["items"][0].get("marginal_cost") as <value>
    And the HTTP body answers body["members"] as <members>

    Examples:
      | key  | value | members                    |
      | high | None  | {"marginal_cost": ["gas"]} |
      | low  | 60.0  | {}                         |

  Scenario Outline: A component page over HTTP spells a member that is no finite number as it spells a plain value
    Given in "high" the gas price Generator "gas" has a p_nom_max of float("inf")
    And in "high" the gas price Generator "gas" has a marginal_cost of float("nan")
    And the gas price Generator "solar" has a p_nom_max of float("inf")
    And the scenarios network is saved
    When the label read GET <path>coordinate=scenario=high is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples:
      | path                                                                                                | read                                                            | answer                   |
      | /components/generators?                                                                             | [item["p_nom_max"] for item in body["items"]]                   | ["Infinity", "Infinity"] |
      | /components/generators?                                                                             | body["items"][0]["marginal_cost"]                               | "NaN"                    |
      | /components:columns?type=generators&attribute=generators.p_nom_max&attribute=generators.marginal_cost& | body["types"]["generators"]["columns"]["p_nom_max"]             | ["Infinity", "Infinity"] |
      | /components:columns?type=generators&attribute=generators.p_nom_max&attribute=generators.marginal_cost& | body["types"]["generators"]["columns"]["marginal_cost"][0]      | "NaN"                    |

  Scenario Outline: A component page and component columns over HTTP answer a member as a plain value of its attribute's type
    Given in "high" the gas price Generator "gas" has a <attribute> of <member>
    And the gas price Generator "solar" has a <attribute> of <plain>
    And the scenarios network is saved
    When the label read GET <path>coordinate=scenario=high is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples: a number
      | attribute     | member | plain | answer     | path                                                                    | read                                                    |
      | marginal_cost | 5.5    | 2.5   | [5.5, 2.5] | /components/generators?                                                 | [item["marginal_cost"] for item in body["items"]]       |
      | marginal_cost | 5.5    | 2.5   | [5.5, 2.5] | /components:columns?type=generators&attribute=generators.marginal_cost& | body["types"]["generators"]["columns"]["marginal_cost"] |
      | marginal_cost | 5      | 2     | [5.0, 2.0] | /components/generators?                                                 | [item["marginal_cost"] for item in body["items"]]       |
      | marginal_cost | 5      | 2     | [5.0, 2.0] | /components:columns?type=generators&attribute=generators.marginal_cost& | body["types"]["generators"]["columns"]["marginal_cost"] |

    Examples: a whole number
      | attribute   | member | plain | answer | path                                                                  | read                                                  |
      | min_up_time | 2      | 3     | [2, 3] | /components/generators?                                               | [item["min_up_time"] for item in body["items"]]       |
      | min_up_time | 2      | 3     | [2, 3] | /components:columns?type=generators&attribute=generators.min_up_time& | body["types"]["generators"]["columns"]["min_up_time"] |
      | min_up_time | 2.0    | 3     | [2, 3] | /components/generators?                                               | [item["min_up_time"] for item in body["items"]]       |
      | min_up_time | 2.0    | 3     | [2, 3] | /components:columns?type=generators&attribute=generators.min_up_time& | body["types"]["generators"]["columns"]["min_up_time"] |

    Examples: a truth value
      | attribute   | member | plain | answer        | path                                                                  | read                                                  |
      | committable | 1.0    | False | [True, False] | /components/generators?                                               | [item["committable"] for item in body["items"]]       |
      | committable | 1.0    | False | [True, False] | /components:columns?type=generators&attribute=generators.committable& | body["types"]["generators"]["columns"]["committable"] |
      | committable | 0      | True  | [False, True] | /components/generators?                                               | [item["committable"] for item in body["items"]]       |
      | committable | 0      | True  | [False, True] | /components:columns?type=generators&attribute=generators.committable& | body["types"]["generators"]["columns"]["committable"] |

  Scenario: A component page over HTTP with no coordinate answers what is stored and names no member
    Given the scenarios network is saved
    When the label read GET /components/generators is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["items"][0]["marginal_cost"] as 60.0
    And the HTTP body answers "members" in body as False

  Scenario Outline: The input series routes over HTTP answer the series an attribute takes in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the label read GET <path>coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples:
      | path                                 | key  | read           | answer                                                |
      | /series?                             | high | body["series"] | {"generators": {"p_max_pu": {"solar": [0.0, 0.25, 0.5, 0.1]}}} |
      | /series?                             | low  | body["series"] | {"generators": {"p_max_pu": {"solar": [0.0, 0.5, 1.0, 0.2]}}}  |
      | /series?attribute=p_max_pu&          | high | body["series"] | {"generators": {"p_max_pu": {"solar": [0.0, 0.25, 0.5, 0.1]}}} |
      | /series:index?                       | high | body["series"] | {"generators": {"p_max_pu": {"solar": 4}}}            |
      | /series/generators/p_max_pu/solar?   | high | body["values"] | [0.0, 0.25, 0.5, 0.1]                                 |
      | /series/generators/p_max_pu/solar?   | low  | body["values"] | [0.0, 0.5, 1.0, 0.2]                                  |

  Scenario: The input series index over HTTP with no coordinate answers each series under its stored name
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the label read GET /series:index is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["series"] as {"generators": {"p_max_pu": {"solar": 4}, "p_max_pu[scenario=high]": {"solar": 4}}}

  Scenario Outline: The input series routes over HTTP leave out a series that a constant replaces in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the label read GET <path> is requested
    Then the HTTP request answers <answer>

    Examples:
      | path                                                       | answer                                                                 |
      | /series/generators/p_max_pu/solar?coordinate=scenario=high | 404 as application/problem+json with the problem "series-not-found"   |
      | /series/generators/p_max_pu/solar?coordinate=scenario=low  | 200 as application/json                                                |

  Scenario: The input series list over HTTP leaves out a series that a constant replaces in one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the label read GET /series?coordinate=scenario=high is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["series"] as {}

  Scenario Outline: An input series CSV over HTTP holds the series of one stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the label read POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": ["solar"], "coordinates": {"scenario": "<key>"}} is requested
    Then the HTTP request answers 200 as text/csv
    And the HTTP body answers rows[1:5] as <rows>

    Examples:
      | key  | rows                                       |
      | high | ["t0,0", "t1,0.25", "t2,0.5", "t3,0.1"]    |
      | low  | ["t0,0", "t1,0.5", "t2,1", "t3,0.2"]       |

  Scenario Outline: A read over HTTP that names a label or a dimension the network does not hold is refused
    Given the scenarios network is solved
    When the label read <request> is requested
    Then the HTTP request answers 422 as application/problem+json with the problem "<problem>" naming "<named>"

    Examples: a label the stochastic scenarios do not hold
      | request                                                                                                      | problem       | named    |
      | GET /components/generators?coordinate=scenario=medium                                                        | unknown-label | 'medium' |
      | GET /components/generators?outputs=true&coordinate=scenario=medium                                           | unknown-label | 'medium' |
      | GET /components:columns?type=generators&attribute=generators.marginal_cost&coordinate=scenario=medium        | unknown-label | 'medium' |
      | GET /series?coordinate=scenario=medium                                                                       | unknown-label | 'medium' |
      | GET /series:index?coordinate=scenario=medium                                                                 | unknown-label | 'medium' |
      | GET /series/generators/p_max_pu/solar?coordinate=scenario=medium                                             | unknown-label | 'medium' |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": [], "coordinates": {"scenario": "medium"}} | unknown-label | 'medium' |
      | GET /results?coordinate=scenario=medium                                                                      | unknown-label | 'medium' |
      | GET /results?series=false&coordinate=scenario=medium                                                         | unknown-label | 'medium' |
      | GET /results/series?coordinate=scenario=medium                                                               | unknown-label | 'medium' |
      | GET /results/series:index?coordinate=scenario=medium                                                         | unknown-label | 'medium' |
      | GET /results/series/generators/p/gas?coordinate=scenario=medium                                              | unknown-label | 'medium' |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": [], "coordinates": {"scenario": "medium"}} | unknown-label | 'medium' |
      | GET /runs/{run}/results?coordinate=scenario=medium                                                           | unknown-label | 'medium' |

    Examples: a dimension the network does not hold
      | request                                                                                                      | problem           | named    |
      | GET /components/generators?coordinate=period=2030                                                            | unknown-dimension | 'period' |
      | GET /components:columns?type=generators&attribute=generators.marginal_cost&coordinate=period=2030            | unknown-dimension | 'period' |
      | GET /series?coordinate=period=2030                                                                           | unknown-dimension | 'period' |
      | GET /series:index?coordinate=period=2030                                                                     | unknown-dimension | 'period' |
      | GET /series/generators/p_max_pu/solar?coordinate=period=2030                                                 | unknown-dimension | 'period' |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": [], "coordinates": {"period": "2030"}} | unknown-dimension | 'period' |
      | GET /results?coordinate=scenario=low&coordinate=period=2030                                                  | unknown-dimension | 'period' |
      | GET /results/series?coordinate=period=2030                                                                   | unknown-dimension | 'period' |
      | GET /results/series:index?coordinate=period=2030                                                             | unknown-dimension | 'period' |
      | GET /results/series/generators/p/gas?coordinate=period=2030                                                  | unknown-dimension | 'period' |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": [], "coordinates": {"period": "2030"}} | unknown-dimension | 'period' |
      | GET /runs/{run}/results?coordinate=period=2030                                                               | unknown-dimension | 'period' |

  # The network is not solved: a request whose form is not valid is refused before any read,
  # so a read of the results answers this and not 409.
  Scenario Outline: A coordinate over HTTP that is not one dimension and one key is refused as not valid
    Given the scenarios network is saved
    When the label read <request> is requested
    Then the HTTP request answers 422 as application/problem+json with the problem "validation-failed"
    And the HTTP body answers [error["location"] for error in body["errors"]] as ["<location>"]

    Examples: no key, no dimension, or one dimension named twice
      | request                                                                                                          | location           |
      | GET /components/generators?coordinate=scenario                                                                   | query.coordinate.0 |
      | GET /components/generators?coordinate=%3Dhigh                                                                    | query.coordinate.0 |
      | GET /components/generators?coordinate=scenario%3D                                                                | query.coordinate.0 |
      | GET /components/generators?coordinate=scenario=low&coordinate=scenario=high                                      | query.coordinate.1 |
      | GET /series?coordinate=scenario=low&coordinate=scenario=low                                                      | query.coordinate.1 |
      | GET /results?coordinate=scenario=low&coordinate=scenario=high                                                    | query.coordinate.1 |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": [], "coordinates": {"scenario": ""}} | body.coordinates.scenario |

    Examples: an attribute that names a label of a dimension the coordinate names too
      | request                                                                                                                              | location        |
      | GET /components:columns?type=generators&attribute=generators.marginal_cost%5Bscenario%3Dhigh%5D&coordinate=scenario=low              | query.attribute |
      | GET /components:columns?type=generators&attribute=generators.marginal_cost%5Bscenario%3Dhigh%5D&coordinate=scenario=high             | query.attribute |
      | GET /series?attribute=p_max_pu%5Bscenario%3Dhigh%5D&coordinate=scenario=low                                                          | query.attribute |
      | GET /series:index?attribute=p_max_pu%5Bscenario%3Dhigh%5D&coordinate=scenario=low                                                    | query.attribute |
      | GET /results/series?attribute=p%5Bscenario%3Dhigh%5D&coordinate=scenario=low                                                         | query.attribute |
      | GET /results/series:index?attribute=p%5Bscenario%3Dhigh%5D&coordinate=scenario=low                                                   | query.attribute |
      | GET /series/generators/p_max_pu%5Bscenario%3Dhigh%5D/solar?coordinate=scenario=low                                                   | path.attribute  |
      | GET /results/series/generators/p%5Bscenario%3Dhigh%5D/gas?coordinate=scenario=low                                                    | path.attribute  |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu[scenario=high]", "components": [], "coordinates": {"scenario": "low"}} | body.attribute  |
      | POST /results/series:csv {"type": "generators", "attribute": "p[scenario=high]", "components": [], "coordinates": {"scenario": "low"}} | body.attribute  |

  Scenario Outline: The output series routes over HTTP answer each result series in one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the label read GET <path>coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as the solved generators hold p in "<key>"

    Examples:
      | path                                       | key  | read                               |
      | /results/series?type=generators&attribute=p& | low  | body["series"]["generators"]["p"]  |
      | /results/series?type=generators&attribute=p& | high | body["series"]["generators"]["p"]  |
      | /results?                                  | low  | body["outputs"]["generators"]["p"] |
      | /results?                                  | high | body["outputs"]["generators"]["p"] |
      | /runs/{run}/results?                       | low  | body["outputs"]["generators"]["p"] |
      | /runs/{run}/results?                       | high | body["outputs"]["generators"]["p"] |

  Scenario Outline: The results over HTTP answer each result of one value beside the series of one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the label read GET <path>coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["outputs"]["generators"]["p_nom_opt"] as the solved generators hold p_nom_opt in "<key>"
    And the HTTP body answers body["outputs"]["generators"]["p"] as the solved generators hold p in "<key>"

    Examples:
      | path                 | key  |
      | /results?            | low  |
      | /results?            | high |
      | /runs/{run}/results? | high |

  Scenario Outline: The results over HTTP answer a result of one value that differs between two stochastic scenarios
    Given a scenarios network "one" of 1 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=1.0, marginal_cost=-1.0
    And the scenarios network holds generator "sink" with bus="a", p_nom=10.0, p_min_pu=-1.0, p_max_pu=0.0
    And the scenarios network holds scenarios low "Low" at 0.4 and high "High" at 0.6
    And in "high" the gas price Generator "gas" has a p_max_pu of 0.5
    And the scenarios network is solved
    When the label read GET <path>coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples:
      | path                                 | key  | read                                      | answer |
      | /results?series=false&               | low  | body["outputs"]["generators"]["p"]["gas"] | 1.0    |
      | /results?series=false&               | high | body["outputs"]["generators"]["p"]["gas"] | 0.5    |
      | /components/generators?outputs=true& | low  | body["outputs"]["values"]["gas"]["p"]     | 1.0    |
      | /components/generators?outputs=true& | high | body["outputs"]["values"]["gas"]["p"]     | 0.5    |

  Scenario Outline: The results over HTTP read by a label name each result by its attribute alone
    Given the scenarios network is solved
    When the label read GET <path> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples:
      | path                                                       | read                                                                             | answer                               |
      | /results?coordinate=scenario=low                           | sorted(name for name in body["outputs"]["generators"] if "[" in name)            | []                                   |
      | /results?series=false&coordinate=scenario=low              | sorted(body["outputs"]["generators"])                                            | ["capital_cost_piecewise_opt", "p_nom_opt"] |
      | /runs/{run}/results?coordinate=scenario=low                | sorted(name for name in body["outputs"]["generators"] if "[" in name)            | []                                   |
      | /results/series?type=generators&coordinate=scenario=low    | sorted(body["series"]["generators"])                                             | ["mu_lower", "mu_upper", "p"]        |
      | /results/series:index?type=generators&attribute=p&coordinate=scenario=low | body["series"]                                                     | {"generators": {"p": {"gas": 4, "solar": 4}}} |
      | /components/generators?outputs=true&coordinate=scenario=low | body["outputs"]["series"]["gas"]                                                | {"mu_lower": 4, "mu_upper": 4, "p": 4} |
      | /components/generators?outputs=true                        | sorted(body["outputs"]["series"]["gas"])                                         | ["mu_lower[scenario=high]", "mu_lower[scenario=low]", "mu_upper[scenario=high]", "mu_upper[scenario=low]", "p[scenario=high]", "p[scenario=low]"] |

  Scenario Outline: One output series over HTTP answers the result series of one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the label read GET /results/series/generators/p/gas?coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers {"gas": body["values"]} as the solved generator "gas" holds p in "<key>"

    Examples:
      | key  |
      | low  |
      | high |

  Scenario Outline: Component columns over HTTP answer the results of one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the label read GET /components:columns?type=generators&attribute=generators.p_nom_opt&attribute=generators.p&aggregate=max&coordinate=scenario=<key> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["aggregates"]["max"]["generators"]["p"] as the greatest of what the solved generators hold of p in "<key>"
    And the HTTP body answers dict(zip(body["types"]["generators"]["name"], body["types"]["generators"]["columns"]["p_nom_opt"])) as the solved generators hold p_nom_opt in "<key>"
    And the HTTP body answers body["types"]["generators"]["columns"]["p"] as ["Series", "Series"]
    And the HTTP body answers body["types"]["generators"]["members"] as {"p": ["gas", "solar"], "p_nom_opt": ["gas", "solar"]}

    Examples:
      | key  |
      | low  |
      | high |

  Scenario: Component columns over HTTP answer a port family and a port that a solve writes in one stochastic scenario
    Given the scenarios network holds bus "FR"
    And the scenarios network holds link "tie" with bus0="DE", bus1="FR", bus2="DE", p_nom=1.0
    And the scenarios network is solved
    When the label read GET /components:columns?type=links&port_family=links.bus&attribute=links.p2&coordinate=scenario=low is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["types"]["links"] as {"name": ["tie"], "columns": {"bus2": ["DE"], "p2": ["Series"]}, "total": 1, "members": {"p2": ["tie"]}}

  Scenario Outline: An output series CSV over HTTP holds the results of one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the label read POST /results/series:csv {"type": "generators", "attribute": "p", "components": ["gas"], "coordinates": {"scenario": "<key>"}} is requested
    Then the HTTP request answers 200 as text/csv
    And the HTTP body answers {"gas": [float(row.split(",")[1]) for row in rows[1:5]]} as the solved generator "gas" holds p in "<key>"

    Examples:
      | key  |
      | low  |
      | high |

  Scenario Outline: A read of the results over HTTP that names no label is refused as needing a label
    Given the scenarios network is solved
    When the label read GET <path> is requested
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'scenario'"

    Examples:
      | path                              |
      | /results                          |
      | /results?series=false             |
      | /results/series                   |
      | /results/series?type=generators   |
      | /results/series:index             |
      | /runs/{run}/results               |

  Scenario Outline: A read of the results over HTTP before a solve answers that the network is not solved
    Given the scenarios network is saved
    When the label read <request> is requested
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

    Examples: no coordinate, or a label the network holds
      | request                                                      |
      | GET /results                                                 |
      | GET /results?coordinate=scenario=low                         |
      | GET /results/series                                          |
      | GET /results/series:index                                    |
      | GET /results/series?coordinate=scenario=low                  |
      | GET /results/series:index?coordinate=scenario=low            |
      | GET /results/series/generators/p/gas?coordinate=scenario=low |

    Examples: a coordinate that a solved network refuses
      | request                                                                      |
      | GET /results?coordinate=scenario=medium                                      |
      | GET /results?series=false&coordinate=period=2030                             |
      | GET /results/series?coordinate=scenario=medium                               |
      | GET /results/series?coordinate=period=2030                                   |
      | GET /results/series?attribute=p&coordinate=scenario=medium                   |
      | GET /results/series:index?coordinate=scenario=medium                         |
      | GET /results/series:index?coordinate=period=2030                             |
      | GET /results/series:index?attribute=p&coordinate=scenario=medium             |
      | GET /results/series/generators/p/gas?coordinate=scenario=medium              |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": [], "coordinates": {"scenario": "medium"}} |

  Scenario Outline: A read of the results of a network with no dimension before a solve answers that the network is not solved
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=1.0, marginal_cost=2.0
    And the scenarios network is saved
    When the label read <request> is requested
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

    Examples:
      | request                                                                    |
      | GET /results?coordinate=scenario=high                                      |
      | GET /results?series=false&coordinate=scenario=high                         |
      | GET /results/series?coordinate=scenario=high                               |
      | GET /results/series?attribute=p&coordinate=scenario=high                   |
      | GET /results/series:index?coordinate=scenario=high                         |
      | GET /results/series:index?attribute=p&coordinate=scenario=high             |
      | GET /results/series/generators/p/gas?coordinate=scenario=high              |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": [], "coordinates": {"scenario": "high"}} |

  Scenario Outline: A read of the results over HTTP before a solve is not answered as unchanged
    Given the scenarios network is saved
    When the label read GET <path> is requested with a validator the server takes as current
    Then the HTTP request answers 409 as application/problem+json with the problem "network-not-solved"

    Examples:
      | path                                                        |
      | /results/series?coordinate=scenario=medium                  |
      | /results/series?attribute=p&coordinate=scenario=low         |
      | /results/series:index?coordinate=scenario=medium            |
      | /results/series/generators/p/gas?coordinate=scenario=medium |

  Scenario: Component columns and a component page over HTTP answer no result of a label before a solve
    Given the scenarios network is saved
    When the label read GET /components:columns?type=generators&attribute=generators.p_nom_opt&coordinate=scenario=low is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["types"]["generators"]["columns"]["p_nom_opt"] as [None, None]

  Scenario: A component page over HTTP answers no output of a label before a solve
    Given the scenarios network is saved
    When the label read GET /components/generators?outputs=true&coordinate=scenario=low is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers body["outputs"] as {"status": "not_run", "values": {}, "series": {}}

  Scenario Outline: Two reads over HTTP that differ only in their label carry different validators
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the label read GET <path>coordinate=scenario=low is requested with the ETag of GET <path>coordinate=scenario=high
    Then the HTTP request answers 200 as application/json
    And the HTTP request carries another ETag than the one it sent

    Examples:
      | path                                                                     |
      | /components/generators?                                                  |
      | /components:columns?type=generators&attribute=generators.marginal_cost&  |
      | /series?                                                                 |
      | /series:index?                                                           |
      | /series/generators/p_max_pu/solar?                                       |
      | /results/series?attribute=p&                                             |
      | /results/series:index?attribute=p&                                       |
      | /results/series/generators/p/gas?                                        |

  Scenario Outline: A read over HTTP by a label is answered as unchanged for its own validator alone
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the label read GET <path> is requested with the ETag of GET <other>
    Then the HTTP request answers <status>

    Examples: the same label
      | path                                                 | other                                                | status |
      | /components/generators?coordinate=scenario=low       | /components/generators?coordinate=scenario=low       | 304    |
      | /series?coordinate=scenario=low                      | /series?coordinate=scenario=low                      | 304    |
      | /results/series?attribute=p&coordinate=scenario=low  | /results/series?attribute=p&coordinate=scenario=low  | 304    |

    Examples: a label against no label
      | path                                                 | other                                                | status                  |
      | /components/generators?coordinate=scenario=low       | /components/generators                               | 200 as application/json |
      | /components/generators                               | /components/generators?coordinate=scenario=low       | 200 as application/json |
      | /series?coordinate=scenario=low                      | /series                                              | 200 as application/json |
      | /series:index                                        | /series:index?coordinate=scenario=low                | 200 as application/json |

  Scenario Outline: A read over HTTP that would be refused for its label is not answered as unchanged
    Given the scenarios network is solved
    When the label read GET <path> is requested with If-None-Match: *
    Then the HTTP request answers 422 as application/problem+json with the problem "<problem>"

    Examples:
      | path                                                                                           | problem        |
      | /components/generators?coordinate=scenario=medium                                              | unknown-label  |
      | /components:columns?type=generators&attribute=generators.marginal_cost&coordinate=scenario=medium | unknown-label  |
      | /series?coordinate=scenario=medium                                                             | unknown-label  |
      | /series:index?coordinate=scenario=medium                                                       | unknown-label  |
      | /series/generators/p_max_pu/solar?coordinate=scenario=medium                                   | unknown-label  |
      | /results/series?coordinate=scenario=medium                                                     | unknown-label  |
      | /results/series:index?coordinate=scenario=medium                                               | unknown-label  |
      | /results/series/generators/p/gas?coordinate=scenario=medium                                    | unknown-label  |
      | /results/series                                                                                | label-required |
      | /results/series:index                                                                          | label-required |

  Scenario Outline: A read over HTTP whose validator is current is still refused for its label
    Given the scenarios network is solved
    When the label read GET <path> is requested with a validator the server takes as current
    Then the HTTP request answers <answer>

    Examples: a read the labels refuse
      | path                                                                                              | answer                                                                |
      | /components/generators?coordinate=scenario=medium                                                 | 422 as application/problem+json with the problem "unknown-label"      |
      | /components:columns?type=generators&attribute=generators.marginal_cost&coordinate=scenario=medium | 422 as application/problem+json with the problem "unknown-label"      |
      | /components:columns?type=generators&attribute=generators.p_nom_opt                                | 422 as application/problem+json with the problem "label-required"     |
      | /series?coordinate=scenario=medium                                                                | 422 as application/problem+json with the problem "unknown-label"      |
      | /series:index?coordinate=period=2030                                                              | 422 as application/problem+json with the problem "unknown-dimension"  |
      | /series/generators/p_max_pu/solar?coordinate=scenario=medium                                      | 422 as application/problem+json with the problem "unknown-label"      |
      | /results/series?coordinate=scenario=medium                                                        | 422 as application/problem+json with the problem "unknown-label"      |
      | /results/series?attribute=p                                                                       | 422 as application/problem+json with the problem "label-required"     |
      | /results/series                                                                                   | 422 as application/problem+json with the problem "label-required"     |
      | /results/series:index?attribute=p                                                                 | 422 as application/problem+json with the problem "label-required"     |
      | /results/series:index                                                                             | 422 as application/problem+json with the problem "label-required"     |
      | /results/series/generators/p/gas                                                                  | 422 as application/problem+json with the problem "label-required"     |
      | /results/series/generators/p/gas?coordinate=scenario=medium                                       | 422 as application/problem+json with the problem "unknown-label"      |

    Examples: a read the labels allow
      | path                                                 | answer |
      | /series?coordinate=scenario=low                      | 304    |
      | /results/series?attribute=p&coordinate=scenario=low  | 304    |
      | /results/series:index?coordinate=scenario=low        | 304    |
      | /components/generators?coordinate=scenario=low       | 304    |

  Scenario Outline: A solved network with no dimension reads over HTTP as before, and takes no coordinate
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=1.0, marginal_cost=2.0, p_max_pu=[0.1, 0.2, 0.3]
    And the scenarios network is solved
    When the label read <request> is requested
    Then the HTTP request answers <answer>

    Examples: no coordinate
      | request                                                                                    | answer                  |
      | GET /components/generators                                                                 | 200 as application/json |
      | GET /components/generators?outputs=true                                                    | 200 as application/json |
      | GET /components:columns?type=generators&attribute=generators.p_nom_opt                     | 200 as application/json |
      | GET /series                                                                                | 200 as application/json |
      | GET /series:index                                                                          | 200 as application/json |
      | GET /series/generators/p_max_pu/gas                                                        | 200 as application/json |
      | GET /results                                                                               | 200 as application/json |
      | GET /results?series=false                                                                  | 200 as application/json |
      | GET /results/series                                                                        | 200 as application/json |
      | GET /results/series:index                                                                  | 200 as application/json |
      | GET /results/series/generators/p/gas                                                       | 200 as application/json |
      | GET /runs/{run}/results                                                                    | 200 as application/json |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": ["gas"]}    | 200 as text/csv         |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": ["gas"]}   | 200 as text/csv         |

    Examples: a coordinate
      | request                                                                                    | answer                                                                                     |
      | GET /components/generators?coordinate=scenario=high                                        | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /components/generators?outputs=true&coordinate=scenario=high                           | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /components:columns?type=generators&attribute=generators.p_nom_opt&coordinate=scenario=high | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'" |
      | GET /series?coordinate=scenario=high                                                       | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /series:index?coordinate=scenario=high                                                 | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /series/generators/p_max_pu/gas?coordinate=scenario=high                               | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /results?coordinate=scenario=high                                                      | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /results?series=false&coordinate=scenario=high                                         | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /results/series?coordinate=scenario=high                                               | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /results/series:index?coordinate=scenario=high                                         | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /results/series/generators/p/gas?coordinate=scenario=high                              | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | GET /runs/{run}/results?coordinate=scenario=high                                           | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'"   |
      | POST /series:csv {"type": "generators", "attribute": "p_max_pu", "components": ["gas"], "coordinates": {"scenario": "high"}} | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'" |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": ["gas"], "coordinates": {"scenario": "high"}} | 422 as application/problem+json with the problem "unknown-dimension" naming "'scenario'" |

  Scenario Outline: A network with no dimension answers the bodies over HTTP that it answered before
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_nom=1.0, marginal_cost=2.0, p_max_pu=[0.1, 0.2, 0.3]
    And the scenarios network is solved
    When the label read GET <path> is requested
    Then the HTTP request answers 200 as application/json
    And the HTTP body answers <read> as <answer>

    Examples:
      | path                                                              | read                                                  | answer                                                        |
      | /components/generators?outputs=true                               | sorted(body)                                          | ["items", "limit", "offset", "outputs", "total", "version_id"] |
      | /components:columns?type=generators&attribute=generators.p_nom_opt | sorted(body["types"]["generators"])                  | ["columns", "name", "total"]                                  |
      | /series                                                           | body["series"]                                        | {"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}}        |
      | /results/series:index?type=generators&attribute=p                 | body["series"]                                        | {"generators": {"p": {"gas": 3}}}                             |
      | /results?series=false                                             | sorted(body["outputs"]["generators"])                 | ["capital_cost_piecewise_opt", "p_nom_opt"]                   |
