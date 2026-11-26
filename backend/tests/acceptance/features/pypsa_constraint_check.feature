Feature: PyPSA checks the names and filters of a network's custom constraints
  A check reads each constraint against the network as a save would, and writes nothing. It
  says what is wrong and where, and counts how many of the components each quantity names
  are variables of the solve and how many are constants. A save refuses an error and keeps
  a warning.

  The battery network holds three buses; links "charger_a" and "charger_b" (extendable) and
  "charger_c" (fixed), all of carrier "battery charger", from "zone_1", "zone_1" and
  "zone_3" to "zone_2"; link "discharger" (fixed, carrier "battery discharger") from
  "zone_2" to "zone_1"; generators "gas" (fixed, carrier "gas") and "wind" (extendable,
  carrier "wind"), both on "zone_1"; and load "demand" on "zone_1".

  Scenario Outline: A save refuses a constraint PyPSA cannot resolve, and saves nothing: <case>
    Given a project with the PyPSA battery network
    When the modeller sets the constraints
      | name   | expression                                  |
      | fine   | sum(Generator[carrier="sollar"].p_nom) >= 0 |
      | broken | <expression>                                |
    Then constraint "broken" is refused at characters <position> to <end>: <message>
    And the network has no new version

    Examples:
      | case                         | expression                                 | position | end | message                                                                                                     |
      | an unknown component type    | sum(Generator.p_nom) + sum(Foo.p_nom) <= 5 | 27       | 30  | PyPSA has no component type `Foo`.                                                                          |
      | a result                     | sum(Link.p) <= 5                           | 9        | 10  | `Link.p` is a result, which a constraint can't use.                                                         |
      | a mistyped input             | sum(Load.p_st) <= 5                        | 9        | 13  | `Load.p_st` is not a quantity a constraint can use. Load's quantities are `Load.q_set` and `Load.p_set`.     |
      | a name with no type          | sum(flow_cap) <= 5                         | 4        | 12  | PyPSA has no component type `flow_cap`.                                                                     |
      | an unknown filter key        | sum(Generator[country="x"].p_nom) <= 5     | 14       | 25  | Generator cannot be filtered by `country`. Use `name`, `carrier` or `bus`, or one of its inputs.             |
      | a generator filtered by bus0 | sum(Generator[bus0="zone_1"].p_nom) <= 5   | 14       | 27  | Generator cannot be filtered by `bus0`. Use `name`, `carrier` or `bus`, or one of its inputs.                |
      | a link filtered by a result  | sum(Link[p0=1].p_nom) <= 5                 | 9        | 13  | Link cannot be filtered by `p0`. Use `name`, `carrier`, `bus`, `bus0` or `bus1`, or one of its inputs.       |
      | a carrier the type lacks     | sum(Transformer[carrier="x"].s_nom) <= 5   | 16       | 27  | Transformer cannot be filtered by `carrier`. Use `name`, `bus`, `bus0` or `bus1`, or one of its inputs.      |

  Scenario Outline: A check takes an input that does not vary over time: <case>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "c" of "<expression>"
    Then the check finds nothing wrong with constraint "c"

    Examples:
      | case                 | expression                       |
      | in a sum             | sum(Generator.capital_cost) <= 5 |
      | as a plain reference | Generator.capital_cost <= 5      |

  Scenario: A check counts each quantity's matches, split into variables and constants
    Given a project with the PyPSA battery network
    When the modeller checks the constraints
      | name  | expression                                                                                    |
      | ratio | sum(Link[carrier="battery charger"].p_nom) == 0.95 * sum(Link[carrier="battery discharger"].p_nom) |
      | share | sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)                                     |
    Then the check finds nothing wrong with constraint "ratio"
    And the check finds nothing wrong with constraint "share"
    And the check counts, for constraint "ratio"
      | quantity   | position | variables | constants |
      | Link.p_nom | 4        | 2         | 1         |
      | Link.p_nom | 57       | 0         | 1         |
    And the check counts, for constraint "share"
      | quantity    | position | variables | constants |
      | Generator.p | 4        | 1         | 0         |
      | Load.p_set  | 46       | 0         | 1         |

  Scenario Outline: A link is filtered by the bus at either end, and its bus filter matches its bus0 alone: <key>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "ends" of "sum(Link[<key>="zone_2"].p_nom) <= 5"
    Then the check finds nothing wrong with constraint "ends"
    And the check counts <variables> variables and <constants> constants of Link.p_nom at character 4 for constraint "ends"

    Examples:
      | key  | variables | constants |
      | bus  | 0         | 1         |
      | bus0 | 0         | 1         |
      | bus1 | 2         | 1         |

  Scenario Outline: A check leaves an inactive component out, as the solve does: <case>
    Given a project with the PyPSA battery network
    And the network holds an inactive extendable generator "wind_old" with carrier "wind" on bus "zone_1"
    When the modeller checks the constraint "cap" of "<expression>"
    Then the check finds nothing wrong with constraint "cap"
    And the check counts <variables> variables and <constants> constants of Generator.p_nom at character 4 for constraint "cap"

    Examples:
      | case           | expression                                | variables | constants |
      | by its carrier | sum(Generator[carrier="wind"].p_nom) <= 5 | 1         | 0         |
      | with no filter | sum(Generator.p_nom) <= 5                 | 1         | 1         |

  Scenario: A filter that names only an inactive component is a warning on a check
    Given a project with the PyPSA battery network
    And the network holds an inactive extendable generator "wind_old" with carrier "wind" on bus "zone_1"
    When the modeller checks the constraint "cap" of "sum(Generator[name="wind_old"].p_nom) <= 5"
    Then the check warns of constraint "cap" at characters 4 to 36: No Generator matches all of these filters.

  Scenario: A save keeps a constraint filtered by a link's bus1
    Given a project with the PyPSA battery network
    When the modeller sets the constraints
      | name | expression                            |
      | into | sum(Link[bus1="zone_2"].p_nom) <= 5 |
    Then the network has a new version
    And the network holds the constraints
      | name | expression                            |
      | into | sum(Link[bus1="zone_2"].p_nom) <= 5 |

  Scenario: A check finds what a save would refuse, at its position, and saves nothing
    Given a project with the PyPSA battery network
    When the modeller checks the constraints
      | name   | expression          |
      | typo   | sum(Link.p) <= 5    |
      | broken | sum(Link.p_nom) > 5 |
    Then the check finds constraint "typo" wrong at characters 9 to 10: `Link.p` is a result, which a constraint can't use.
    And the check finds constraint "broken" wrong at characters 16 to 17: Use `>=`. An optimiser can't hold a strict inequality, so the value at the boundary is allowed.
    And the check counts nothing for constraint "typo"
    And the check counts nothing for constraint "broken"
    And the network has no new version

  Scenario Outline: A filter that matches nothing is a warning on a check: <case>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "cap" of "<expression>"
    Then the check warns of constraint "cap" at characters <position> to <end>: <message>

    Examples:
      | case                        | expression                                            | position | end | message                                    |
      | a carrier nothing carries   | sum(Generator[carrier="sollar"].p_nom) <= 5           | 4        | 37  | No Generator matches all of these filters. |
      | filters that never coincide | sum(Generator[carrier="gas", name="wind"].p_nom) <= 5 | 4        | 47  | No Generator matches all of these filters. |
      | a bus2 no link names        | sum(Link[bus2="zone_1"].p_nom) <= 5                   | 4        | 29  | No Link matches all of these filters.      |
      | a type the network lacks    | sum(Store.e_nom) <= 5                                 | 4        | 15  | The network holds no Store.                |

  Scenario Outline: A check refuses an input that a matched component leaves unset and PyPSA gives no default: <case>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "cap" of "<expression>"
    Then the check finds constraint "cap" wrong at characters <position> to <end>: <message>

    Examples:
      | case          | expression                                                | position | end | message                                                                 |
      | in a sum      | sum(Generator[name="wind"].p) <= 10 + sum(Generator.p_set) | 42       | 57  | Generator `gas` has no p_set, and p_set has no default.                 |
      | in a new form | Generator.p <= Generator.ramp_limit_up                    | 15       | 38  | Generator `gas` has no ramp_limit_up, and ramp_limit_up has no default. |

  Scenario: A save whose only problem is a filter that matches nothing keeps the constraint
    Given a project with the PyPSA battery network
    When the modeller sets the constraints
      | name | expression                                  |
      | cap  | sum(Generator[carrier="sollar"].p_nom) <= 5 |
    Then the network has a new version
    And the network holds the constraints
      | name | expression                                  |
      | cap  | sum(Generator[carrier="sollar"].p_nom) <= 5 |
