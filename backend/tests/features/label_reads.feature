# Bound to tests/steps/label_reads.py, with wordings from network_dimensions.py and
# pypsa_stochastic_solve.py, and run by tests/test_features.py.
#
# The gas price network is the one pypsa_stochastic_solve.feature describes: gas costs 60
# per MWh, and 100 in the stochastic scenario "high". It solves to 5 MW of solar and 1 MW
# of gas in both stochastic scenarios.

Feature: Reading the values of one label
  A read that names a label answers the value each attribute takes at that label: the
  member where the attribute holds one, and the attribute's own value where it holds
  none. A result has a member for every label and no value of its own, so a read of a
  result must name a label.

  Background:
    Given a scenarios project "acme"
    And the gas price network "n" with its stochastic scenarios

  Scenario Outline: A handle reads the value an attribute takes in one stochastic scenario
    Given in "high" the gas price Generator "gas" has a p_nom_max of 7.0
    When the scenarios call net.get_component_handle("Generator", "<name>").find_value("<attribute>", scenario="<key>") is made
    Then the scenarios call answers <value>

    Examples: a member for the label
      | name  | attribute     | key  | value |
      | gas   | marginal_cost | high | 100.0 |
      | gas   | p_nom_max     | high | 7.0   |

    Examples: no member for the label, so the attribute's own value
      | name  | attribute     | key  | value                |
      | gas   | marginal_cost | low  | 60.0                 |
      | solar | marginal_cost | high | 0.01                 |
      | solar | p_max_pu      | high | (0.0, 0.5, 1.0, 0.2) |

    Examples: no member for the label and no value of its own
      | name  | attribute     | key  | value |
      | gas   | p_nom_max     | low  | None  |

  Scenario: A handle reads a series member, and the series the other stochastic scenario keeps
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    When the scenarios call [net.get_component_handle("Generator", "solar").find_value("p_max_pu", scenario=key) for key in ("high", "low")] is made
    Then the scenarios call answers [(0.0, 0.25, 0.5, 0.1), (0.0, 0.5, 1.0, 0.2)]

  Scenario: A handle reads a constant member in place of the series the other stochastic scenario keeps
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    When the scenarios call [net.get_component_handle("Generator", "solar").find_value("p_max_pu", scenario=key) for key in ("high", "low")] is made
    Then the scenarios call answers [0.25, (0.0, 0.5, 1.0, 0.2)]

  Scenario: A handle read that names no label answers the attribute's own value
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("marginal_cost") is made
    Then the scenarios call answers 60.0

  Scenario: A handle read of a member that only a label holds, naming no label, is refused
    Given in "high" the gas price Generator "gas" has a p_nom_max of 7.0
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("p_nom_max") is made
    Then the scenarios call is refused with LabelRequiredError naming "p_nom_max", "'scenario'"

  Scenario: A handle reads a result in each stochastic scenario
    Given the scenarios network is solved
    When the scenarios call [project.get_results("n").get_component_handle("Generator", "solar").find_value(attribute, scenario=key) for attribute in ("p_nom_opt", "p") for key in ("low", "high")] is made
    Then the scenarios call answers the members p_nom_opt[scenario=low], p_nom_opt[scenario=high], p[scenario=low], p[scenario=high] of the solved Generator "solar"
    And the scenarios call answers a first value of 5.0

  Scenario: A handle read of a result that names no label is refused
    Given the scenarios network is solved
    When the scenarios call project.get_results("n").get_component_handle("Generator", "solar").find_value("p_nom_opt") is made
    Then the scenarios call is refused with LabelRequiredError naming "p_nom_opt", "'scenario'"

  Scenario: A handle read of a result series that names no label is refused
    Given the scenarios network is solved
    When the scenarios call project.get_results("n").get_component_handle("Generator", "solar").find_value("p") is made
    Then the scenarios call is refused with LabelRequiredError naming "'p'", "'scenario'"

  Scenario: A handle read that names a label the network does not hold is refused
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("marginal_cost", scenario="medium") is made
    Then the scenarios call is refused with UnknownLabelError naming "'scenario'", "'medium'"

  Scenario: A handle read that names a dimension the network does not hold is refused
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("marginal_cost", period="2030") is made
    Then the scenarios call is refused with UnknownDimensionError naming "'period'"

  Scenario: A handle read of a network with no dimension answers the attribute's own value
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", marginal_cost=50.0
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("marginal_cost") is made
    Then the scenarios call answers 50.0

  Scenario: A handle read that names a label on a network with no dimension is refused
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", marginal_cost=50.0
    When the scenarios call net.get_component_handle("Generator", "gas").find_value("marginal_cost", scenario="high") is made
    Then the scenarios call is refused with UnknownDimensionError naming "'scenario'"

  Scenario Outline: Component columns read by a label answer each attribute's value in that stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And in "high" the gas price Generator "gas" has a p_max_pu of 0.9
    And the scenarios network is saved
    When the scenarios call values(project.read_component_columns("n", columns("Generator", "marginal_cost", "p_max_pu", scenario="<key>"))) is made
    Then the scenarios call answers {"marginal_cost": {"gas": <gas cost>, "solar": 0.01}, "p_max_pu": {"gas": <gas availability>, "solar": "Series"}}

    Examples:
      | key  | gas cost | gas availability |
      | high | 100.0    | 0.9              |
      | low  | 60.0     | None             |

  Scenario Outline: Component columns read by a label name the components whose value is a member
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call members(project.read_component_columns("n", columns("Generator", "marginal_cost", "p_max_pu", "capital_cost", scenario="<key>"))) is made
    Then the scenarios call answers <members>

    Examples:
      | key  | members                                                |
      | high | {"marginal_cost": ("gas",), "p_max_pu": ("solar",)}    |
      | low  | {}                                                     |

  Scenario Outline: Component columns read by a label aggregate the series that stochastic scenario takes
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call means(project.read_component_columns("n", columns("Generator", "p_max_pu", scenario="<key>"))) is made
    Then the scenarios call answers {"solar.p_max_pu": <mean>}

    Examples:
      | key  | mean   |
      | high | 0.2125 |
      | low  | 0.425  |

  Scenario: Component columns read by a label aggregate a member under each column that answers it
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call means(project.read_component_columns("n", columns("Generator", "p_max_pu", "p_max_pu[scenario=high]", scenario="high"))) is made
    Then the scenarios call answers {"solar.p_max_pu": 0.2125, "solar.p_max_pu[scenario=high]": 0.2125}

  Scenario: Component columns read with no label answer what is stored under each name
    Given the scenarios network is saved
    When the scenarios call values(project.read_component_columns("n", columns("Generator", "marginal_cost", "marginal_cost[scenario=high]"))) is made
    Then the scenarios call answers {"marginal_cost": {"gas": 60.0, "solar": 0.01}, "marginal_cost[scenario=high]": {"gas": 100.0, "solar": None}}

  Scenario: Component columns read by a label leave the members out of the columns
    Given the scenarios network is saved
    When the scenarios call sorted(values(project.read_component_columns("n", columns("Generator", "marginal_cost", scenario="high")))) is made
    Then the scenarios call answers ["marginal_cost"]

  Scenario Outline: Component columns read a result in one stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the scenarios call project.read_component_columns("n", columns("Generator", "p_nom_opt", "p", scenario="<key>")) is made
    Then the scenarios call answers the columns p_nom_opt and p of the solved generators, and the mean of p, as "<key>" holds them
    And the scenarios call names every solved generator as read from a member of p_nom_opt and p

    Examples:
      | key  |
      | low  |
      | high |

  Scenario: Component columns read a result that names its label in full, with no coordinate
    Given the scenarios network is solved
    When the scenarios call values(project.read_component_columns("n", columns("Generator", "p_nom_opt[scenario=low]"))) is made
    Then the scenarios call answers {"p_nom_opt[scenario=low]": {"gas": 1.0, "solar": 5.0}}

  Scenario Outline: Component columns that name a result and no label are refused
    Given the scenarios network is solved
    When the scenarios call project.read_component_columns("n", columns("Generator", "marginal_cost", "<result>")) is made
    Then the scenarios call is refused with LabelRequiredError naming "'<result>'", "'scenario'"

    Examples:
      | result    |
      | p_nom_opt |
      | p         |

  Scenario: Component columns that name a result and no label are refused before a solve too
    Given the scenarios network is saved
    When the scenarios call project.read_component_columns("n", columns("Generator", "p_nom_opt")) is made
    Then the scenarios call is refused with LabelRequiredError naming "'p_nom_opt'", "'scenario'"

  Scenario: Component columns that name a label the network does not hold are refused
    Given the scenarios network is saved
    When the scenarios call project.read_component_columns("n", columns("Generator", "marginal_cost", scenario="medium")) is made
    Then the scenarios call is refused with UnknownLabelError naming "'scenario'", "'medium'"

  Scenario: Component columns that name a dimension the network does not hold are refused
    Given the scenarios network is saved
    When the scenarios call project.read_component_columns("n", columns("Generator", "marginal_cost", period="2030")) is made
    Then the scenarios call is refused with UnknownDimensionError naming "'period'"

  Scenario: Component columns of a network with no dimension read a result with no label
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", marginal_cost=50.0
    And the scenarios network is saved
    When the scenarios call values(project.read_component_columns("plain", columns("Generator", "marginal_cost", "p_nom_opt"))) is made
    Then the scenarios call answers {"marginal_cost": {"gas": 50.0}, "p_nom_opt": {"gas": None}}

  Scenario: Component columns that name a label on a network with no dimension are refused
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", marginal_cost=50.0
    And the scenarios network is saved
    When the scenarios call project.read_component_columns("plain", columns("Generator", "marginal_cost", scenario="high")) is made
    Then the scenarios call is refused with UnknownDimensionError naming "'scenario'"

  Scenario Outline: A series read by a label answers the series each attribute takes in that stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is saved
    When the scenarios call series(project.read_series("n", coordinates={"scenario": "<key>"})) is made
    Then the scenarios call answers <series>

    Examples:
      | key  | series                                                                                                 |
      | high | {"generators": {"p_max_pu": {"solar": [0.0, 0.25, 0.5, 0.1]}}, "loads": {"p_set": {"demand": [1.0, 2.0, 1.0, 0.5]}}} |
      | low  | {"generators": {"p_max_pu": {"solar": [0.0, 0.5, 1.0, 0.2]}}}                                         |

  Scenario: A series read by a label leaves out a series that a constant replaces in that stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the scenarios call [series(project.read_series("n", url_tokens=("generators",), attributes=("p_max_pu",), coordinates={"scenario": key})) for key in ("high", "low")] is made
    Then the scenarios call answers [{}, {"generators": {"p_max_pu": {"solar": [0.0, 0.5, 1.0, 0.2]}}}]

  Scenario: A series read with no label answers what is stored under each name
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call series(project.read_series("n")) is made
    Then the scenarios call answers {"generators": {"p_max_pu": {"solar": [0.0, 0.5, 1.0, 0.2]}, "p_max_pu[scenario=high]": {"solar": [0.0, 0.25, 0.5, 0.1]}}}

  Scenario: One series read by a label answers the series its attribute takes in that stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call [item_values(project.read_series_item("n", item("generators", "p_max_pu", "solar"), coordinates={"scenario": key})) for key in ("high", "low")] is made
    Then the scenarios call answers [[0.0, 0.25, 0.5, 0.1], [0.0, 0.5, 1.0, 0.2]]

  Scenario: One series read by a label that holds a constant in its place is refused as not found
    Given in "high" the gas price Generator "solar" has a p_max_pu of 0.25
    And the scenarios network is saved
    When the scenarios call project.read_series_item("n", item("generators", "p_max_pu", "solar"), coordinates={"scenario": "high"}) is made
    Then the scenarios call is refused with SeriesNotFoundError naming "p_max_pu", "solar"

  Scenario: The series index read by a label names each series by its attribute
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is saved
    When the scenarios call [names(project.get_series_index("n", coordinates=coordinates)) for coordinates in ({"scenario": "high"}, {"scenario": "low"}, {})] is made
    Then the scenarios call answers [["demand.p_set", "solar.p_max_pu"], ["solar.p_max_pu"], ["demand.p_set[scenario=high]", "solar.p_max_pu", "solar.p_max_pu[scenario=high]"]]

  Scenario: A series CSV read by a label holds the series its attribute takes in that stochastic scenario
    Given in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is saved
    When the scenarios call [csv(project.read_series_csv("n", url_token="generators", attribute="p_max_pu", component_names=("solar",), version_id=project.get_network_record("n").version.version_id, coordinates={"scenario": key}))[1:] for key in ("high", "low")] is made
    Then the scenarios call answers [["t0,0", "t1,0.25", "t2,0.5", "t3,0.1"], ["t0,0", "t1,0.5", "t2,1", "t3,0.2"]]

  Scenario Outline: An output series read by a label answers each result series in that stochastic scenario
    Given in "high" the gas price Load "demand" has a p_set of [1.0, 2.0, 1.0, 0.5]
    And the scenarios network is solved
    When the scenarios call series(project.read_output_series("n", url_tokens=("generators",), attributes=("p",), coordinates={"scenario": "<key>"})) is made
    Then the scenarios call answers the dispatch of the solved generators in "<key>"

    Examples:
      | key  |
      | low  |
      | high |

  Scenario: An output series read by a label that names no attribute answers every result series by its attribute
    Given the scenarios network is solved
    When the scenarios call sorted(series(project.read_output_series("n", url_tokens=("generators",), coordinates={"scenario": "low"}))["generators"]) is made
    Then the scenarios call answers ["mu_lower", "mu_upper", "p"]

  Scenario: An output series read with no label and no attribute answers each result under the name that holds its label
    Given the scenarios network is solved
    When the scenarios call sorted(series(project.read_output_series("n", url_tokens=("generators",)))["generators"]) is made
    Then the scenarios call answers ["mu_lower[scenario=high]", "mu_lower[scenario=low]", "mu_upper[scenario=high]", "mu_upper[scenario=low]", "p[scenario=high]", "p[scenario=low]"]

  Scenario: An output series read that names a result with its label in full needs no coordinate
    Given the scenarios network is solved
    When the scenarios call sorted(series(project.read_output_series("n", url_tokens=("generators",), attributes=("p[scenario=low]",)))["generators"]) is made
    Then the scenarios call answers ["p[scenario=low]"]

  Scenario Outline: An output series read that names a result and no label is refused
    Given the scenarios network is solved
    When the scenarios call <read> is made
    Then the scenarios call is refused with LabelRequiredError naming "'p'", "'scenario'"

    Examples:
      | read                                                                                                                                                              |
      | project.read_output_series("n", attributes=("p",))                                                                                                                |
      | project.read_output_series_item("n", item("generators", "p", "gas"))                                                                                              |
      | project.get_output_series_index("n", attributes=("p",))                                                                                                           |
      | project.read_output_series_csv("n", url_token="generators", attribute="p", component_names=("gas",), version_id=project.get_results_record("n").version.version_id) |

  Scenario: One output series and the output series index read by a label answer that stochastic scenario's results
    Given the scenarios network is solved
    When the scenarios call [item_values(project.read_output_series_item("n", item("generators", "p", "solar"), coordinates={"scenario": "low"})), names(project.get_output_series_index("n", url_tokens=("generators",), attributes=("p",), coordinates={"scenario": "low"}))] is made
    Then the scenarios call answers [[0.0, 1.0, 1.0, 1.0], ["gas.p", "solar.p"]]

  Scenario: An output series CSV read by a label holds that stochastic scenario's results
    Given the scenarios network is solved
    When the scenarios call csv(project.read_output_series_csv("n", url_token="generators", attribute="p", component_names=("solar", "gas"), version_id=project.get_results_record("n").version.version_id, coordinates={"scenario": "low"}))[1:] is made
    Then the scenarios call answers ["t0,0,1", "t1,1,0", "t2,1,0", "t3,1,0"]

  Scenario Outline: A series read that names a label or a dimension the network does not hold is refused
    Given the scenarios network is solved
    When the scenarios call project.<read>("n", coordinates={<coordinate>}) is made
    Then the scenarios call is refused with <error> naming "<named>"

    Examples:
      | read               | coordinate           | error                 | named      |
      | read_series        | "scenario": "medium" | UnknownLabelError     | 'medium'   |
      | read_output_series | "scenario": "medium" | UnknownLabelError     | 'medium'   |
      | get_series_index   | "scenario": "medium" | UnknownLabelError     | 'medium'   |
      | read_series        | "period": "2030"     | UnknownDimensionError | 'period'   |
      | read_output_series | "period": "2030"     | UnknownDimensionError | 'period'   |

  Scenario: A series read that names a label on a network with no dimension is refused
    Given a scenarios network "plain" of 3 timesteps
    And the scenarios network holds bus "a"
    And the scenarios network holds generator "gas" with bus="a", p_max_pu=[0.1, 0.2, 0.3]
    And the scenarios network is saved
    When the scenarios call [series(project.read_series("plain")), project.read_series("plain", coordinates={"scenario": "high"})] is made
    Then the scenarios call is refused with UnknownDimensionError naming "'scenario'"

  Scenario Outline: A request over HTTP that names a result and no label is refused as needing a label
    Given the scenarios network is solved
    When the scenarios network is requested over HTTP with <request>
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'<named>'", "'scenario'"

    Examples:
      | request                                                                             | named     |
      | GET /components:columns?type=generators&attribute=generators.p_nom_opt              | p_nom_opt |
      | GET /components:columns?type=links&port_family=links.p                              | p         |
      | GET /results/series?attribute=p                                                     | p         |
      | GET /results/series:index?attribute=p                                               | p         |
      | GET /results/series/generators/p/gas                                                | p         |
      | POST /results/series:csv {"type": "generators", "attribute": "p", "components": []} | p         |

  Scenario: A columns request over HTTP that names a result and no label is refused before a solve too
    Given the scenarios network is saved
    When the scenarios network is requested over HTTP with GET /components:columns?type=generators&attribute=generators.p_nom_opt
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'p_nom_opt'", "'scenario'"

  Scenario: A columns request over HTTP that would be refused is not answered as unchanged
    Given the scenarios network is saved
    When the scenarios network is requested over HTTP with GET /components:columns?type=generators&attribute=generators.p_nom_opt and If-None-Match: *
    Then the HTTP request answers 422 as application/problem+json with the problem "label-required" naming "'p_nom_opt'", "'scenario'"

  Scenario Outline: A request over HTTP that names no result by its plain name is answered as before
    Given the scenarios network is solved
    When the scenarios network is requested over HTTP with <request>
    Then the HTTP request answers 200 as <media type>

    Examples:
      | request                                                                                           | media type       |
      | GET /results                                                                                      | application/json |
      | GET /results/series                                                                               | application/json |
      | GET /results/series:index                                                                         | application/json |
      | GET /results/series/generators/p%5Bscenario%3Dlow%5D/gas                                          | application/json |
      | GET /results/series?attribute=p%5Bscenario%3Dlow%5D                                               | application/json |
      | GET /results/series?attribute=marginal_cost                                                       | application/json |
      | GET /results/series:index?attribute=marginal_cost                                                 | application/json |
      | GET /components/generators?outputs=true                                                           | application/json |
      | GET /components:columns?type=generators&attribute=generators.marginal_cost                        | application/json |
      | GET /components:columns?type=generators&attribute=generators.p_nom_opt%5Bscenario%3Dlow%5D        | application/json |
      | POST /results/series:csv {"type": "generators", "attribute": "p[scenario=low]", "components": []} | text/csv         |

  Scenario Outline: An output series request over HTTP for a name that is no result, or for no component, is not found
    Given the scenarios network is solved
    When the scenarios network is requested over HTTP with GET /results/series/generators/<series>
    Then the HTTP request answers 404 as application/problem+json with the problem "<problem>"

    Examples:
      | series            | problem             |
      | marginal_cost/gas | series-not-found    |
      | nonsense/gas      | series-not-found    |
      | p/nobody          | component-not-found |

  Scenario Outline: An output series request over HTTP that is refused or not found loads no series
    Given the scenarios network is solved
    And a read of the whole scenarios network fails
    When the scenarios network is requested over HTTP with GET /results/series/generators/<series>
    Then the HTTP request answers <status> as application/problem+json with the problem "<problem>"

    Examples:
      | series   | status | problem             |
      | p/nobody | 404    | component-not-found |
      | p/gas    | 422    | label-required      |
