# Only the library takes a pandas Series, and only a call on the network object checks a
# value as it is set.
@python_only
Feature: Values that vary over time, checked where they are set
  In a notebook the modeller gives a component a value that varies over time, as a list or
  as a pandas Series, when they add the component to the network object or set the value
  through a handle. A list is read by position, and must hold one value for each snapshot
  once the network has snapshots. A Series is read by its index, which must name the
  network's snapshots in order. A call that refuses a value names each value it refuses,
  and changes nothing.

  Scenario Outline: A Series indexed by the network's snapshots is taken when the modeller <adds> a component
    Given a project with a PyPSA network over 3 snapshots
    When the modeller <adds> generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4, 0.9 over the hours from 2030-01-01 00:00
    Then the call lands
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4, 0.9

    Examples:
      | adds             |
      | adds             |
      | adds or replaces |

  Scenario: A Series indexed by the network's snapshots is set through a handle
    Given a project with a PyPSA network over 3 snapshots
    And the network holds generator "solar" on bus "electricity"
    And the modeller holds a handle to generator "solar"
    When the modeller, through the handle, sets the p_max_pu to a Series of 0.1, 0.4, 0.9 over the hours from 2030-01-01 00:00
    Then the call lands
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4, 0.9

  Scenario Outline: A list of <count> values for 3 snapshots is refused when the modeller <adds> a component
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller <adds> generator "solar" on bus "electricity" to the network object, with the p_max_pu set to <values>
    Then the call is refused because the p_max_pu holds <count> <noun> for 3 snapshots
    And the network object holds no generator "solar"

    Examples:
      | adds             | values             | count | noun   |
      | adds             | 0.1, 0.4           | 2     | values |
      | adds             | the single value 0.5 | 1   | value  |
      | adds or replaces | 0.1, 0.4, 0.9, 0.2 | 4     | values |
      | adds             | no values          | 0     | values |

  Scenario: A list of the wrong length set through a handle is refused, and the value held is kept
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network holds generator "solar" on bus "electricity"
    And the network's generator "solar" holds a p_max_pu of 0.1, 0.4, 0.9
    And the modeller holds a handle to generator "solar"
    When the modeller, through the handle, sets the p_max_pu to 0.5, 0.5
    Then the call is refused because the p_max_pu holds 2 values for 3 snapshots
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4, 0.9

  Scenario: A Series indexed by other dates is refused
    Given a project with a PyPSA network over 3 snapshots
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4, 0.9 over the hours from 2030-06-01 00:00
    Then the call is refused because the p_max_pu's index differs from the snapshots
    And the network object holds no generator "solar"

  Scenario: A list given before the network has snapshots is taken as it is
    Given a project with a PyPSA network over no snapshots
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to 0.1, 0.4
    Then the call lands
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4

  Scenario: A Series given before the network has snapshots is refused
    Given a project with a PyPSA network over no snapshots
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4, 0.9 over positions
    Then the call is refused because the p_max_pu is a Series before the network has snapshots
    And the network object holds no generator "solar"

  Scenario: A Series set through a handle before the network has snapshots is refused
    Given a project with a PyPSA network over no snapshots
    And the network holds generator "solar" on bus "electricity"
    And the modeller holds a handle to generator "solar"
    When the modeller, through the handle, sets the p_max_pu to a Series of 0.1, 0.4, 0.9 over positions
    Then the call is refused because the p_max_pu is a Series before the network has snapshots
    And the network object's generator "solar" holds no p_max_pu

  Scenario: A Series indexed by position is refused when the snapshots are labels
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4, 0.9 over positions
    Then the call is refused because the p_max_pu's index differs from the snapshots
    And the network object holds no generator "solar"

  Scenario: The value on an extra port takes a Series
    Given a project with a PyPSA network over 3 snapshots
    And the network holds bus "b"
    And the network holds bus "c"
    When the modeller adds link "l3" on buses "electricity", "b", "c" to the network object, with the efficiency2 set to a Series of 0.9, 0.8, 0.7 over the hours from 2030-01-01 00:00
    Then the call lands
    And the network object's link "l3" holds the efficiency2 0.9, 0.8, 0.7

  Scenario Outline: A Series matches snapshots that read as the same dates and times in another form
    Given a project with a PyPSA network over the snapshots <snapshots>
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to <series>
    Then the call lands
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4
    And the network object keeps the snapshots <snapshots>

    Examples:
      | snapshots                                      | series                                                                                |
      | "2013-01-01T00:00:00", "2013-01-01T01:00:00"   | a Series of 0.1, 0.4 over the hours from 2013-01-01 00:00                             |
      | "2013-01-01 00:00", "2013-01-01 01:00"         | a Series of 0.1, 0.4 over the hours from 2013-01-01 00:00                             |
      | "2013-01-01T00:00", "2013-01-01T01:00"         | a Series of 0.1, 0.4 over "2013-01-01 00:00:00", "2013-01-01 01:00:00"                |
      | "2013-01-01 00:00:00.500", "2013-01-01 01:00"  | a Series of 0.1, 0.4 over "2013-01-01T00:00:00.5", "2013-01-01T01:00:00.000"          |

  Scenario: A snapshot that is not a date matches only its own text
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4 over "T0", "t1"
    Then the call is refused because the p_max_pu's index names "T0" at position 0, where the snapshot is "t0"

  Scenario: Snapshots set again as the same dates and times keep their labels and the series
    Given a project with a PyPSA network over the snapshots "2013-01-01T00:00:00", "2013-01-01T01:00:00"
    And the network holds generator "solar" on bus "electricity"
    And the network's generator "solar" holds a p_max_pu of 0.1, 0.4
    When the modeller sets the network object's snapshots to the 2 hours from 2013-01-01 00:00
    Then the network object keeps the snapshots "2013-01-01T00:00:00", "2013-01-01T01:00:00"
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4

  Scenario: A Series that holds the snapshots in another order is refused
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.9, 0.1, 0.4 over "t2", "t0", "t1"
    Then the call is refused because the p_max_pu's index differs from the snapshots
    And the network object holds no generator "solar"

  Scenario: A call with a wrong count and a curve given as a value names both
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to 0.1, 0.4 and the capital_cost set to 0.0:0.0, 500.0:400.0
    Then the call is refused because the p_max_pu holds 2 values for 3 snapshots, and because the capital_cost is a curve, which takes setting a curve
    And the network object holds no generator "solar"

  Scenario: A call whose only refusals are wrong counts names each count
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to 0.1, 0.4 and the p_min_pu set to the single value 0.0
    Then the call is refused because the p_max_pu holds 2 values for 3 snapshots, and because the p_min_pu holds 1 value for 3 snapshots
    And the network object holds no generator "solar"

  Scenario: A table given as a value is refused
    Given a project with a PyPSA network over 3 snapshots
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a table of 0.1, 0.4, 0.9 over the hours from 2030-01-01 00:00
    Then the call is refused because the p_max_pu is not one series
    And the network object holds no generator "solar"

  Scenario: A list is read by position, whatever the snapshots are called
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to 0.1, 0.4, 0.9
    Then the call lands
    And the network object's generator "solar" holds the p_max_pu 0.1, 0.4, 0.9

  Scenario: A call with a wrong count and a value that is not a number names both
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to 0.1, 0.4 and the p_nom set to "abc"
    Then the call is refused because the p_max_pu holds 2 values for 3 snapshots, and because the p_nom is not a number
    And the network object holds no generator "solar"

  Scenario Outline: A list on a value that cannot vary over time is refused for that, not for its count, when <call>
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network holds generator "solar" on bus "electricity"
    And the modeller holds a handle to generator "solar"
    When <call>
    Then the call is refused because <reason>

    Examples:
      | call                                                                                                              | reason                        |
      | the modeller adds generator "wind" on bus "electricity" to the network object, with the p_nom set to 1.0, 2.0      | the framework refuses the p_nom |
      | the modeller, through the handle, sets the p_nom to 1.0, 2.0                                                      | the p_nom cannot vary over time |
      | the modeller, through the handle, sets the nonsense to 1.0, 2.0                                                   | the nonsense is not an attribute |

  Scenario: A curve given as the value of a required attribute is refused as a curve
    Given a project with a PyPSA network over no snapshots
    When the modeller adds generator "g" to the network object, with the bus set to 0.0:1.0
    Then the call is refused because the bus is a curve, which takes setting a curve
    And the network object holds no generator "g"

  Scenario Outline: A Series of the wrong length is refused for its count when <call>
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network holds generator "solar" on bus "electricity"
    And the modeller holds a handle to generator "solar"
    When <call>
    Then the call is refused because the p_max_pu holds 2 values for 3 snapshots

    Examples:
      | call                                                                                                                          |
      | the modeller adds generator "wind" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4 over "t0", "t1" |
      | the modeller, through the handle, sets the p_max_pu to a Series of 0.1, 0.4 over "t0", "t1"                                   |

  Scenario Outline: A Series whose index differs from the snapshots names the first label that differs
    Given a project with a PyPSA network over the snapshots <snapshots>
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to <series>
    Then the call is refused because the p_max_pu's index names "<label>" at position <position>, where the snapshot is "<snapshot>"

    Examples:
      | snapshots                                    | series                                                       | label               | position | snapshot            |
      | "2025-01-01 00:00:00", "2025-01-01 01:00:00" | a Series of 0.1, 0.4 over the hours from 2025-01-02 00:00    | 2025-01-02 00:00:00 | 0        | 2025-01-01 00:00:00 |
      | "t0", "t1", "t2"                             | a Series of 0.1, 0.4, 0.9 over "t0", "t2", "t1"              | t2                  | 1        | t1                  |
      | "t0", "t1", "t2"                             | a Series of 0.1, 0.4, 0.9 over "t0", "t1", "t1"              | t1                  | 2        | t2                  |
      | "t0", "t1", "t2"                             | a Series of 0.1, 0.4, 0.9 over positions                     | 0                   | 0        | t0                  |

  Scenario Outline: A Series on a value that cannot vary over time is refused for that, not for its index, when <call>
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network holds generator "solar" on bus "electricity"
    And the modeller holds a handle to generator "solar"
    When <call>
    Then the call is refused because <reason>

    Examples:
      | call                                                                                                                                         | reason                           |
      | the modeller adds generator "wind" on bus "electricity" to the network object, with the p_nom set to a Series of 1.0, 2.0, 3.0 over positions | the framework refuses the p_nom  |
      | the modeller adds generator "wind" to the network object, with the bus set to a Series of "a", "a", "a" over positions                       | the framework refuses the bus    |
      | the modeller adds generator "wind" on bus "electricity" to the network object, with the nonsense set to a Series of 1.0, 2.0, 3.0 over positions | the framework refuses the nonsense |
      | the modeller, through the handle, sets the p_nom to a Series of 1.0, 2.0, 3.0 over positions                                                 | the p_nom cannot vary over time  |
      | the modeller, through the handle, sets the p_nom to a Series of 1.0, 2.0, 3.0 over "t0", "t1", "t2"                                          | the p_nom cannot vary over time  |
      | the modeller, through the handle, sets the nonsense to a Series of 1.0, 2.0, 3.0 over positions                                              | the nonsense is not an attribute |

  Scenario: A Series whose index labels are not snapshots is refused
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    When the modeller adds generator "solar" on bus "electricity" to the network object, with the p_max_pu set to a Series of 0.1, 0.4, 0.9 over pairs
    Then the call is refused because the p_max_pu's index is not snapshots
    And the network object holds no generator "solar"
