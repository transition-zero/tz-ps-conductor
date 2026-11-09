# Bound to tests/steps/series_values.py and run by tests/test_features.py.

Feature: A pandas Series as a time series, checked where it is set

  Scenario Outline: <call> accepts a Series indexed by the network's timesteps
    Given a series network "n" whose timesteps were set from pd.date_range("2025-01-01", periods=3, freq="h")
    And the series network holds bus "a"
    And the series setup <setup> has run
    And a series solar of [0.1, 0.4, 0.9] indexed by that same range
    When the series call <call> runs
    Then the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4, 0.9)

    Examples:
      | call                                                                          | setup                                                    |
      | net.add_component("Generator", "solar", bus="a", p_max_pu=solar)              | pass                                                     |
      | net.add_or_replace_component("Generator", "solar", bus="a", p_max_pu=solar)   | pass                                                     |
      | net.get_component_handle("Generator", "solar").set(p_max_pu=solar)            | net.add_component("Generator", "solar", bus="a")         |

  Scenario Outline: <method> given <count> values for 3 timesteps is refused at the call
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.<method>("Generator", "solar", bus="a", p_max_pu=<value>) runs
    Then the series call is refused with ValueCountError naming "Generator", "solar", "p_max_pu" and "<counted> for 3 timesteps"
    And the series network holds no generator "solar"

    Examples:
      | method                   | value                | count | counted  |
      | add_component            | [0.1, 0.4]           | 2     | 2 values |
      | add_component            | (0.5,)               | 1     | 1 value  |
      | add_or_replace_component | [0.1, 0.4, 0.9, 0.2] | 4     | 4 values |
      | add_component            | []                   | 0     | 0 values |

  Scenario: set with the wrong number of values is refused at the call
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a", p_max_pu=[0.1, 0.4, 0.9]
    When the series call net.get_component_handle("Generator", "solar").set(p_max_pu=[0.5, 0.5]) runs
    Then the series call is refused with ValueCountError naming "Generator", "solar", "p_max_pu", "2 values" and "3 timesteps"
    And the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4, 0.9)

  Scenario: A Series whose index differs from the timesteps is refused at the call
    Given a series network "n" whose timesteps were set from pd.date_range("2025-01-01", periods=3, freq="h")
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4, 0.9], index=pd.date_range("2025-06-01", periods=3, freq="h"))) runs
    Then the series call is refused with ValueShapeError naming "Generator", "solar" and "p_max_pu"
    And the series network holds no generator "solar"

  Scenario: A list given before the timesteps are known is accepted
    Given a series network "n" with no timesteps
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4]) runs
    Then the series network holds generator "solar"
    And the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4)

  Scenario: A Series given before the timesteps are known is refused
    Given a series network "n" with no timesteps
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4, 0.9])) runs
    Then the series call is refused with ValueShapeError naming "p_max_pu" and "timesteps set first"
    And the series network holds no generator "solar"

  Scenario: set with a Series before the timesteps are known is refused
    Given a series network "n" with no timesteps
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a"
    When the series call net.get_component_handle("Generator", "solar").set(p_max_pu=pd.Series([0.1, 0.4, 0.9])) runs
    Then the series call is refused with ValueShapeError naming "p_max_pu" and "timesteps set first"
    And the series network's generator "solar" has find_value("p_max_pu") answering None

  Scenario: A Series indexed by position is refused when the timesteps are labels
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4, 0.9])) runs
    Then the series call is refused with ValueShapeError naming "Generator", "solar" and "p_max_pu"
    And the series network holds no generator "solar"

  Scenario: An expanded port takes a Series
    Given a series network "n" whose timesteps were set from pd.date_range("2025-01-01", periods=3, freq="h")
    And the series network holds bus "a"
    And the series network holds bus "b"
    And the series network holds bus "c"
    And a series eff of [0.9, 0.8, 0.7] indexed by that same range
    When the series call net.add_component("Link", "l3", bus0="a", bus1="b", bus2="c", efficiency2=eff) runs
    Then the series network's link "l3" has find_value("efficiency2") answering (0.9, 0.8, 0.7)

  Scenario Outline: A Series matches timesteps that read as the same dates and times in another form
    Given a series network "n" with the timesteps <timesteps>
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=<series>) runs
    Then the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4)
    And the series network keeps the timesteps <timesteps>

    Examples:
      | timesteps                                        | series                                                                                 |
      | "2013-01-01T00:00:00" and "2013-01-01T01:00:00"  | pd.Series([0.1, 0.4], index=pd.date_range("2013-01-01", periods=2, freq="h"))          |
      | "2013-01-01 00:00" and "2013-01-01 01:00"        | pd.Series([0.1, 0.4], index=pd.date_range("2013-01-01", periods=2, freq="h"))          |
      | "2013-01-01T00:00" and "2013-01-01T01:00"        | pd.Series([0.1, 0.4], index=["2013-01-01 00:00:00", "2013-01-01 01:00:00"])            |
      | "2013-01-01 00:00:00.500" and "2013-01-01 01:00" | pd.Series([0.1, 0.4], index=["2013-01-01T00:00:00.5", "2013-01-01T01:00:00.000"])      |

  Scenario: A label that is not a date matches only its own text
    Given a series network "n" with the timesteps "t0" and "t1"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4], index=["T0", "t1"])) runs
    Then the series call is refused with ValueShapeError naming "'T0' at position 0, where the network's timestep is 't0'"

  Scenario: Timesteps that read as the dates and times already held keep the labels and the series
    Given a series network "n" with the timesteps "2013-01-01T00:00:00" and "2013-01-01T01:00:00"
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a", p_max_pu=[0.1, 0.4]
    When the series call net.set_timesteps(pd.date_range("2013-01-01", periods=2, freq="h")) runs
    Then the series network keeps the timesteps "2013-01-01T00:00:00" and "2013-01-01T01:00:00"
    And the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4)

  Scenario: A Series holding the timesteps in another order is refused
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.9, 0.1, 0.4], index=["t2", "t0", "t1"])) runs
    Then the series call is refused with ValueShapeError naming "Generator", "solar" and "p_max_pu"
    And the series network holds no generator "solar"

  Scenario: A call with a wrong count and another refusal names both in ValueShapeError
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4], capital_cost={0.0: 0.0, 500.0: 400.0}) runs
    Then the series call is refused with ValueShapeError naming "p_max_pu", "2 values", "3 timesteps", "capital_cost" and "set_curve"
    And the refused series attributes are exactly "p_max_pu" and "capital_cost"
    And the series network holds no generator "solar"

  Scenario: A call whose only refusals are wrong counts raises ValueCountError naming each
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4], p_min_pu=[0.0]) runs
    Then the series call is refused with ValueCountError naming "p_max_pu", "2 values for 3 timesteps", "p_min_pu" and "1 value for 3 timesteps"
    And the series network holds no generator "solar"

  Scenario: A DataFrame given as a series is refused
    Given a series network "n" whose timesteps were set from pd.date_range("2025-01-01", periods=3, freq="h")
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.DataFrame({"solar": [0.1, 0.4, 0.9]}, index=pd.date_range("2025-01-01", periods=3, freq="h"))) runs
    Then the series call is refused with ValueShapeError naming "Generator", "solar" and "p_max_pu"
    And the series network holds no generator "solar"

  Scenario: A list is read by position, not checked as a Series
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4, 0.9]) runs
    Then the series network holds generator "solar"
    And the series network's generator "solar" has find_value("p_max_pu") answering (0.1, 0.4, 0.9)

  Scenario: An add with a wrong count and a refused scalar names both in ValueShapeError
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=[0.1, 0.4], p_nom="abc") runs
    Then the series call is refused with ValueShapeError naming "p_max_pu", "2 values for 3 timesteps" and "p_nom"
    And the refused series attributes are exactly "p_max_pu" and "p_nom"
    And the series network holds no generator "solar"

  Scenario Outline: A wrong-length list on an attribute that is undeclared or takes no series is refused for that, not for its count
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a"
    When the series call <call> runs
    Then the series call is refused with <error> naming <names>
    And the series call's error does not mention the timesteps

    Examples:
      | call                                                                          | error                           | names                                |
      | net.add_component("Generator", "wind", bus="a", p_nom=[1.0, 2.0])             | InvalidComponentAttributesError | "p_nom"                              |
      | net.get_component_handle("Generator", "solar").set(p_nom=[1.0, 2.0])          | ValueShapeError                 | "p_nom" and "series-capable"         |
      | net.get_component_handle("Generator", "solar").set(nonsense=[1.0, 2.0])       | ValueShapeError                 | "nonsense" and "is not an attribute" |

  Scenario: A refused value for a required attribute is reported as that refusal
    Given a series network "n" with no timesteps
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "g", bus={0.0: 1.0}) runs
    Then the series call is refused with ValueShapeError naming "bus" and "set_curve"
    And the series network holds no generator "g"

  Scenario Outline: A Series of the wrong length is refused as a wrong count
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a"
    When the series call <call> runs
    Then the series call is refused with ValueCountError naming "p_max_pu" and "2 values for 3 timesteps"

    Examples:
      | call                                                                                              |
      | net.add_component("Generator", "wind", bus="a", p_max_pu=pd.Series([0.1, 0.4], index=["t0", "t1"])) |
      | net.get_component_handle("Generator", "solar").set(p_max_pu=pd.Series([0.1, 0.4], index=["t0", "t1"])) |

  Scenario Outline: A Series whose index differs from the timesteps names the first label that differs
    Given a series network "n" with the timesteps <timesteps>
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=<series>) runs
    Then the series call is refused with ValueShapeError naming "p_max_pu" and "<fragment>"

    Examples:
      | timesteps                                    | series                                                                    | fragment                                                                                   |
      | "2025-01-01 00:00:00", "2025-01-01 01:00:00" | pd.Series([0.1, 0.4], index=pd.date_range("2025-01-02", periods=2, freq="h")) | '2025-01-02 00:00:00' at position 0, where the network's timestep is '2025-01-01 00:00:00' |
      | "t0", "t1", "t2"                             | pd.Series([0.1, 0.4, 0.9], index=["t0", "t2", "t1"])                      | 't2' at position 1, where the network's timestep is 't1'                                   |
      | "t0", "t1", "t2"                             | pd.Series([0.1, 0.4, 0.9], index=["t0", "t1", "t1"])                      | 't1' at position 2, where the network's timestep is 't2'                                   |
      | "t0", "t1", "t2"                             | pd.Series([0.1, 0.4, 0.9])                                                | '0' at position 0, where the network's timestep is 't0'                                    |

  Scenario Outline: A Series on an attribute that is undeclared or takes no series is refused for that, not for its index
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    And the series network holds generator "solar" with bus="a"
    When the series call <call> runs
    Then the series call is refused with <error> naming <names>
    And the series call's error does not mention the index

    Examples:
      | call                                                                                                            | error                           | names                                |
      | net.add_component("Generator", "wind", bus="a", p_nom=pd.Series([1.0, 2.0, 3.0]))                               | InvalidComponentAttributesError | "p_nom"                              |
      | net.add_component("Generator", "wind", bus=pd.Series(["a", "a", "a"]))                                          | InvalidComponentAttributesError | "bus"                                |
      | net.add_component("Generator", "wind", bus="a", nonsense=pd.Series([1.0, 2.0, 3.0]))                            | InvalidComponentAttributesError | "nonsense"                           |
      | net.get_component_handle("Generator", "solar").set(p_nom=pd.Series([1.0, 2.0, 3.0]))                            | ValueShapeError                 | "p_nom" and "series-capable"         |
      | net.get_component_handle("Generator", "solar").set(p_nom=pd.Series([1.0, 2.0, 3.0], index=["t0", "t1", "t2"]))  | ValueShapeError                 | "p_nom" and "series-capable"         |
      | net.get_component_handle("Generator", "solar").set(nonsense=pd.Series([1.0, 2.0, 3.0]))                         | ValueShapeError                 | "nonsense" and "is not an attribute" |

  Scenario: A Series whose index labels are not timesteps is refused
    Given a series network "n" with the timesteps "t0", "t1" and "t2"
    And the series network holds bus "a"
    When the series call net.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4, 0.9], index=pd.MultiIndex.from_tuples([("a", 1), ("a", 2), ("a", 3)]))) runs
    Then the series call is refused with ValueShapeError naming "p_max_pu" and "not a timestep"
    And the series network holds no generator "solar"
