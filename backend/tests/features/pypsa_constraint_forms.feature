# Bound to tests/steps/pypsa_constraint_check.py, with wordings from network_constraints.py
# and api_lifecycle.py, and run by tests/test_features.py. The battery network is the one
# pypsa_constraint_check.feature describes; it holds no Carrier, and its load sets no
# carrier.

Feature: PyPSA checks the new forms of a custom constraint by their kinds and shapes

  Scenario Outline: A new form checks with no problem, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

    Examples:
      | case                          | expression                                                                                                     |
      | one name on each side         | Link[\"charger_a\"].p_nom == 0.95 * Link[\"discharger\"].p_nom                                                 |
      | one name filter on each side  | Link[name=\"charger_a\"].p_nom == 0.95 * Link[name=\"discharger\"].p_nom                                       |
      | a product with an input       | Generator.p <= Generator.p_max_pu * Generator.p_nom                                                            |
      | division by an input          | sum(Generator.p) / max(Generator.p_max_pu) <= 5                                                                |
      | a function over inputs        | Generator.p_nom >= min(Generator.capital_cost)                                                                 |
      | a step in a value             | Generator.p_nom >= Generator.bus.v_nom                                                                         |
      | a step in a filter            | Generator[bus.v_nom >= 1].p <= 5                                                                               |
      | each other filter operator    | Generator[carrier != \"gas\", carrier not in (coal), carrier like \"W*\", p_nom < 1, p_nom <= 0].p_nom <= 5    |
      | sums that keep time           | sum(Generator.p, over=components) >= 0.3 * sum(Load.p_set, over=components)                                    |
      | one component per timestep    | Generator[\"wind\"].p <= 50                                                                                    |
      | the total timestep weight        | sum(Generator.p) <= 100 * total_timestep_weight()                                                                              |
      | hours(), its other name          | sum(Generator.p) <= 100 * hours()                                                                                              |

  Scenario Outline: A check refuses a new form at its position, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check refuses "<message>" from <position> to <end>

    Examples:
      | case                         | expression                                          | position | end      | message                                                                                                                  |
      | a product of variables       | Generator.p * Generator.p_nom <= 5                  | 12       | 13       | Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number. |
      | a variable in min            | min(Generator.p) >= 1                               | 0        | 16       | `min` works over inputs only, and `Generator.p` is a variable.                                                           |
      | a result                     | Generator.p_nom_opt >= 1                            | 10       | 19       | `Generator.p_nom_opt` is a result, which a constraint can't use. Write `Generator.p_nom`.                                |
      | a result through a reference | Generator.bus.marginal_price >= 1                   | 14       | 28       | `Bus.marginal_price` is a result, which a constraint can't use.                                                          |
      | a result through a filter    | Generator[bus.marginal_price > 1].p <= 5            | 10       | 32       | A filter reads inputs only, and `Bus.marginal_price` is a result.                                                        |
      | a measure                    | supply(Generator[carrier=\"wind\"]) >= 1            | 0        | 33       | `supply` is a result, which a constraint can't use.                                                                      |
      | objective()                  | objective() >= 1                                    | 0        | 11       | `objective` is a result, which a constraint can't use.                                                                   |
      | a condition                  | count(Generator.p_nom > 1) >= 1                     | 6        | 25       | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.               |
      | where                        | where(Generator.p_nom > 1, Generator.p_nom) >= 1    | 0        | 43       | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.               |
      | a text key compared          | Generator[carrier > 1].p <= 5                       | 10       | 21       | `carrier` is text, so it can't be compared with `>`.                                                                     |
      | like on a number             | Generator[p_nom like \"1*\"].p <= 5                 | 10       | 25       | `p_nom` is a number, so `like` can't match it.                                                                           |
      | a filter on a series input   | Generator[p_max_pu > 0.5].p_nom <= 5                | 10       | 24       | `p_max_pu` can hold a value per timestep, so it can't select components. A filter keeps or drops a whole component.       |
      | an empty reference           | Load.carrier.co2_emissions >= 0                     | 5        | 12       | Load `demand` names no carrier.                                                                                          |
      | a reference to nothing       | Generator[\"gas\"].carrier.co2_emissions >= 0       | 17       | 24       | Generator `gas` names carrier `gas`, which the network does not hold.                                                    |
      | sides that share no link     | Link[carrier=\"battery charger\"].p_nom == Link[carrier=\"battery discharger\"].p_nom | 38 | 40 | The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row. |

  Scenario Outline: A check refuses a link whose bus names nothing the network holds, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And network "baseline" of "acme" is given {"component_type": "Link", "name": "orphan", "bus0": "nowhere", "bus1": "zone_2"} below HTTP
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check refuses "Link `orphan` names bus0 `nowhere`, which the network does not hold." from <position> to <end>

    Examples:
      | case              | expression                          | position | end      |
      | a step in a value through bus0 | Link.bus0.v_nom >= 1        | 5        | 9        |
      | a step in a filter through bus | Link[bus.v_nom >= 1].p_nom <= 5 | 5    | 19   |

  Scenario Outline: A sum for each calendar period checks with no problem where each period's weightings add up to its length, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": <timesteps>, "snapshot_weightings": {"generators": <weightings>}}
    And the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

    Examples:
      | case                        | expression | timesteps | weightings |
      | each day                    | sum(Generator.p, over=day) <= 1600 | ["2030-01-31 00:00", "2030-01-31 12:00", "2030-02-01 00:00", "2030-02-01 12:00"] | [12, 12, 12, 12] |
      | each month                  | sum(Generator.p, over=month) <= 1600 | ["2030-01-01", "2030-02-01"] | [744, 672] |
      | each day on both sides      | sum(Generator[\"gas\"].p, over=day) <= 0.5 * sum(Load[\"demand\"].p_set, over=day) | ["2030-01-31 00:00", "2030-01-31 12:00", "2030-02-01 00:00", "2030-02-01 12:00"] | [12, 12, 12, 12] |
      | a mean and a count of inputs | mean(Generator.p, over=day) <= count(Generator.p_max_pu, over=day) | ["2030-01-31 00:00", "2030-01-31 12:00", "2030-02-01 00:00", "2030-02-01 12:00"] | [12, 12, 12, 12] |

  Scenario Outline: A check refuses a calendar period that the timesteps cannot give, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with <timesteps>
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=<period>) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check refuses "<message>" from 22 to <end>

    Examples:
      | case                              | timesteps                                    | period | end | message                                                                                              |
      | no timesteps                      | []                                           | month  | 27  | `over=month` needs a date for each timestep, and the network has none.                               |
      | labels that are not dates         | ["t0", "t1", "t2"]                           | day    | 25  | `over=day` needs a date for each timestep, and `t0` is not one.                                      |
      | one label that is not a date      | ["2030-01-01", "2030-13-01"]                 | month  | 27  | `over=month` needs a date for each timestep, and `2030-13-01` is not one.                            |
      | a label earlier than the one before | ["2030-01-02 00:00", "2030-01-01 00:00"]   | day    | 25  | `over=day` needs the timesteps in order of time, and `2030-01-01 00:00` is earlier than the one before it. |
      | an offset that puts a label earlier | ["2030-01-01T00:30+00:00", "2030-01-01T01:00+02:00"] | day | 25 | `over=day` needs the timesteps in order of time, and `2030-01-01T01:00+02:00` is earlier than the one before it. |

  Scenario: A save refuses a calendar period on timesteps that are not dates, and keeps the network as it was
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with ["t0", "t1", "t2"]
    And the network's current version is remembered
    And the constraints of the network are replaced with [{"name": "c", "expression": "sum(Generator.p, over=day) <= 1600"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 22 to 25
    And the refusal says "`over=day` needs a date for each timestep, and `t0` is not one."
    And the network is still at the version that was remembered

  Scenario Outline: New labels for the timesteps are refused where a saved calendar period cannot read them, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": ["2030-01-01 00:00", "2030-01-01 12:00"], "snapshot_weightings": {"generators": [12, 12]}}
    And the constraints of the network are replaced with [{"name": "daily", "expression": "sum(Generator.p, over=day) <= 1600"}]
    And the network's current version is remembered
    And the timesteps of the network are sent the body {"timesteps": <timesteps>}
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal says "<message>"
    And the network is still at the version that was remembered

    Examples:
      | case                 | timesteps                                | message |
      | labels are not dates | ["t0", "t1", "t2"]                       | `over=day` needs a date for each timestep, and `t0` is not one. |
      | labels out of order  | ["2030-01-02 00:00", "2030-01-01 00:00"] | `over=day` needs the timesteps in order of time, and `2030-01-01 00:00` is earlier than the one before it. |

  Scenario: New labels for the timesteps that a saved calendar period can read are written
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": ["2030-01-01 00:00", "2030-01-01 12:00"], "snapshot_weightings": {"generators": [12, 12]}}
    And the constraints of the network are replaced with [{"name": "daily", "expression": "sum(Generator.p, over=day) <= 1600"}]
    And the timesteps of the network are sent the body {"timesteps": ["2031-01-01 00:00", "2031-01-01 12:00", "2031-01-02 00:00"]}
    Then the API answers 200

  Scenario: A slice that cuts a saved calendar period is written, and answers the constraint's warning
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": ["2030-01-01 00:00", "2030-01-01 06:00", "2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"], "snapshot_weightings": {"generators": [6, 6, 6, 6, 6, 6, 6, 6]}}
    And the constraints of the network are replaced with [{"name": "daily", "expression": "sum(Generator.p, over=day) <= 1600"}]
    And the timesteps of the network are sent the slice {"keep": ["2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"]}
    Then the API answers 200
    And the slice answers the warnings
      """
      [{"type": "constraint-warning", "location": "daily", "message": "The first day starts part-way through, at `2030-01-01 12:00`, so its limit covers only part of a day."}]
      """

  Scenario: A slice that cuts no saved calendar period answers no warning
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": ["2030-01-01 00:00", "2030-01-01 06:00", "2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"], "snapshot_weightings": {"generators": [6, 6, 6, 6, 6, 6, 6, 6]}}
    And the constraints of the network are replaced with [{"name": "daily", "expression": "sum(Generator.p, over=day) <= 1600"}]
    And the timesteps of the network are sent the slice {"keep": ["2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"]}
    Then the API answers 200
    And the slice answers the warnings
      """
      []
      """

  Scenario Outline: A rolling window checks with no problem on timesteps that hold it, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with <timesteps>
    And the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

    Examples:
      | case                                  | timesteps                                    | expression |
      | as many timesteps as its size         | ["t0", "t1", "t2"]                           | sum(Generator.p, over=rolling(3)) <= 1600 |
      | labels that are not dates             | ["t0", "t1", "t2"]                           | mean(Generator.p, over=rolling(2)) <= 50 |
      | the same window on both sides         | ["2030-01-01 00:00", "2030-01-01 12:00"]     | sum(Generator[\"gas\"].p, over=rolling(2)) <= 0.5 * sum(Load[\"demand\"].p_set, over=rolling(2)) |
      | a size of one timestep                | ["t0"]                                       | sum(Generator.p, over=rolling(1)) <= 1600 |

  Scenario Outline: A check refuses a rolling window of more timesteps than the network has, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with <timesteps>
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=rolling(<size>)) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check refuses "<message>" from 22 to <end>

    Examples:
      | case                                   | timesteps                                                                        | size | end | message |
      | labels that are not dates              | ["t0", "t1", "t2"]                                                               | 4    | 32  | `over=rolling(4)` needs 4 timesteps, and the network has 3. |
      | dates 12 hours apart state the hours   | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | 5    | 32  | `over=rolling(5)` needs 5 timesteps (60 hours), and the network has 4 (48 hours). |
      | dates 30 minutes apart                 | ["2030-01-01 00:00", "2030-01-01 00:30", "2030-01-01 01:00"]                     | 24   | 33  | `over=rolling(24)` needs 24 timesteps (12 hours), and the network has 3 (1.5 hours). |
      | dates that are not evenly apart        | ["2030-01-01", "2030-02-01", "2030-03-01"]                                       | 4    | 32  | `over=rolling(4)` needs 4 timesteps, and the network has 3. |
      | one date gives no length of a timestep | ["2030-01-01"]                                                                   | 2    | 32  | `over=rolling(2)` needs 2 timesteps, and the network has 1. |
      | no timesteps                           | []                                                                               | 1    | 32  | `over=rolling(1)` needs 1 timestep, and the network has none. |

  Scenario: A save refuses a rolling window of more timesteps than the network has, and keeps the network as it was
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with ["t0", "t1", "t2"]
    And the network's current version is remembered
    And the constraints of the network are replaced with [{"name": "c", "expression": "sum(Generator.p, over=rolling(4)) <= 1600"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 22 to 32
    And the refusal says "`over=rolling(4)` needs 4 timesteps, and the network has 3."
    And the network is still at the version that was remembered

  Scenario: A slice that leaves fewer timesteps than a saved rolling window holds is refused
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with ["t0", "t1", "t2", "t3"]
    And the constraints of the network are replaced with [{"name": "rolling", "expression": "sum(Generator.p, over=rolling(3)) <= 1600"}]
    And the network's current version is remembered
    And the timesteps of the network are sent the slice {"keep": ["t1", "t2"]}
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal says "`over=rolling(3)` needs 3 timesteps, and the network has 2."
    And the network is still at the version that was remembered

  Scenario: A slice that leaves as many timesteps as a saved rolling window holds is written
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with ["t0", "t1", "t2", "t3"]
    And the constraints of the network are replaced with [{"name": "rolling", "expression": "sum(Generator.p, over=rolling(3)) <= 1600"}]
    And the timesteps of the network are sent the slice {"keep": ["t1", "t2", "t3"]}
    Then the API answers 200

  Scenario: Fewer new timesteps than a saved rolling window holds are refused
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with ["t0", "t1", "t2", "t3"]
    And the constraints of the network are replaced with [{"name": "rolling", "expression": "sum(Generator.p, over=rolling(3)) <= 1600"}]
    And the network's current version is remembered
    And the timesteps of the network are sent the body {"timesteps": ["2030-01-01 00:00", "2030-01-01 06:00"]}
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal says "`over=rolling(3)` needs 3 timesteps (18 hours), and the network has 2 (12 hours)."
    And the network is still at the version that was remembered

  # Each axis below weighs a timestep by the hours it lasts, so no scenario here meets the
  # warning for weightings.
  # Labels do not say how long a timestep lasts. A first or last period is cut where a
  # timestep one step further out would fall in it, and its weighted hours fall short of
  # its length by more than the largest weighting it holds.
  Scenario Outline: A check warns of a period that the timesteps cut short, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": <timesteps>, "snapshot_weightings": {"generators": <weightings>}}
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=<period>) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check warns "<message>" from 22 to <end>

    Examples:
      | case                     | period | end | timesteps | weightings | message |
      | a late start             | day    | 25  | ["2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"] | [6, 6, 6, 6, 6, 6] | The first day starts part-way through, at `2030-01-01 12:00`, so its limit covers only part of a day. |
      | an early end             | day    | 25  | ["2030-01-01 00:00", "2030-01-01 06:00", "2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00"] | [6, 6, 6, 6, 6, 6] | The last day ends part-way through, at `2030-01-02 06:00`, so its limit covers only part of a day. |
      | both                     | day    | 25  | ["2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00", "2030-01-03 00:00", "2030-01-03 06:00"] | [6, 6, 6, 6, 6, 6, 6, 6] | The first day starts part-way through, at `2030-01-01 12:00`, and the last ends part-way through, at `2030-01-03 06:00`, so their limits cover only part of a day. |
      | one period, cut twice    | month  | 27  | ["2030-01-10", "2030-01-11", "2030-01-12"] | [24, 24, 24] | The only month starts part-way through, at `2030-01-10`, and ends part-way through, at `2030-01-12`, so its limit covers only part of a month. |
      | one timestep, which lasts its weighting | day | 25 | ["2030-01-01 00:00"] | [1] | The only day ends part-way through, at `2030-01-01 00:00`, so its limit covers only part of a day. |
      | one timestep late in the day | day | 25 | ["2030-01-01 23:00"] | [1] | The only day starts part-way through, at `2030-01-01 23:00`, so its limit covers only part of a day. |

  Scenario Outline: A check finds no problem in periods the timesteps do not cut, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": <timesteps>, "snapshot_weightings": {"generators": <weightings>}}
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=<period>) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

    Examples:
      | case                                      | period | timesteps | weightings |
      | whole days                                | day    | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | [12, 12, 12, 12] |
      | one timestep for each day                 | day    | ["2030-01-01", "2030-01-02", "2030-01-03"] | [24, 24, 24] |
      | one timestep for each month               | month  | ["2030-01-01", "2030-02-01", "2030-03-01"] | [744, 672, 744] |
      | a day for each month, from 15 January     | month  | ["2030-01-15 00:00", "2030-01-15 12:00", "2030-02-15 00:00", "2030-02-15 12:00", "2030-12-15 00:00", "2030-12-15 12:00"] | [372, 372, 336, 336, 372, 372] |
      | a day of 23 hours                         | day    | ["2030-03-31T00:00+00:00", "2030-03-31T12:00+01:00", "2030-04-01T00:00+01:00", "2030-04-01T12:00+01:00"] | [11, 12, 12, 12] |
      | timesteps of 3 hours with a weighting of 3 | day   | ["2030-01-01 00:00", "2030-01-01 03:00", "2030-01-01 06:00", "2030-01-01 09:00", "2030-01-01 12:00", "2030-01-01 15:00", "2030-01-01 18:00", "2030-01-01 21:00"] | [3, 3, 3, 3, 3, 3, 3, 3] |
      | timesteps that cross a day's boundary     | day    | ["2030-01-01 00:00", "2030-01-01 07:00", "2030-01-01 14:00", "2030-01-01 21:00", "2030-01-02 04:00", "2030-01-02 11:00", "2030-01-02 18:00"] | [7, 7, 7, 7, 7, 7, 6] |
      | segments of uneven length that end at midnight | day | ["2030-01-01 00:00", "2030-01-01 03:00", "2030-01-01 08:00", "2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 10:00", "2030-01-02 21:00", "2030-01-02 22:00"] | [3, 5, 4, 6, 6, 10, 11, 1, 2] |
      | three days that stand for a month         | month  | ["2030-01-01", "2030-01-02", "2030-01-03"] | [248, 248, 248] |
      | one timestep that lasts the day           | day    | ["2030-01-01 00:00"] | [24] |
      | one timestep that lasts the month         | month  | ["2030-01-01"] | [744] |
      | a half day at steps of 12 hours, which one timestep's weighting allows | day | ["2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | [12, 12, 12] |

  Scenario: A check finds no problem on an hourly axis that weighs each timestep 1
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are replaced with 48 hourly timesteps from "2030-01-01"
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=day) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

  Scenario Outline: A check warns once where the weightings in a period do not add up to its length, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": <timesteps>, "snapshot_weightings": {"generators": <weightings>}}
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=<period>) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check warns "<message>" from 22 to <end>

    Examples:
      | case                                  | period | end | timesteps | weightings | message |
      | days that each stand for 52           | day    | 25  | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | [624, 624, 624, 624] | Days sum 1,248 weighted hours, not 24, so the limit covers about 52 days of dispatch. |
      | days that stand for different counts  | day    | 25  | ["2030-01-15 00:00", "2030-01-15 12:00", "2030-02-15 00:00", "2030-02-15 12:00"] | [372, 372, 336, 336] | Days sum 672 to 744 weighted hours, not 24, so the limit covers about 28 to 31 days of dispatch. |
      | a weighting of 1 on timesteps of 12 hours | day | 25 | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | [1, 1, 1, 1] | Days sum 2 weighted hours, not 24, so the limit covers about 0.083 days of dispatch. |
      | months of different lengths           | month  | 27  | ["2030-01-01", "2030-02-01"] | [24, 24] | Months sum 24 weighted hours, not 672 to 744, so the limit covers about 0.032 to 0.036 months of dispatch. |
      | one weighted hour for each day, in the singular | day | 25 | ["2030-01-01", "2030-01-02"] | [1, 1] | Days sum 1 weighted hour, not 24, so the limit covers about 0.042 days of dispatch. |
      | a very small weighting, with no exponent | day | 25 | ["2030-01-01", "2030-01-02"] | [0.001, 0.001] | Days sum 0.001 weighted hours, not 24, so the limit covers about 0.000042 days of dispatch. |
      | a sum that rounds up to 100             | day | 25 | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"] | [49.9, 49.9, 49.9, 49.9] | Days sum 100 weighted hours, not 24, so the limit covers about 4.2 days of dispatch. |
      | only the total over the days          | day    | 25  | ["2030-01-01 00:00", "2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00", "2030-01-03 00:00", "2030-01-03 12:00", "2030-01-04 00:00", "2030-01-04 12:00"] | [14, 14, 14, 14, 14, 14, 14, 14] | Days sum 112 weighted hours in total, not 96, so each limit covers about 1.2 days of dispatch. |

  # A cut period is left out of the comparison of weightings, so each cut axis below has
  # no second warning. Only a sum and a count multiply by the weighting.
  Scenario Outline: On hourly timesteps, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are <count> hourly timesteps from each of <starts>, weighted <weights>
    And the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check's warnings are <warnings>

    Examples:
      | case | count | starts | weights | expression | warnings |
      | half of one day and half of the next are both cut | 24 | ["2030-01-01 12:00"] | [1] | sum(Generator.p, over=day) <= 1600 | ["The first day starts part-way through, at `2030-01-01 12:00`, and the last ends part-way through, at `2030-01-02 11:00`, so their limits cover only part of a day."] |
      | two months are both cut, the longer one too | 744 | ["2030-12-15 00:00"] | [1] | sum(Generator.p, over=month) <= 1600 | ["The first month starts part-way through, at `2030-12-15 00:00`, and the last ends part-way through, at `2031-01-14 23:00`, so their limits cover only part of a month."] |
      | a month that lacks its first day is cut, though it holds more timesteps than the next | 1392 | ["2030-01-02 00:00"] | [1] | sum(Generator.p, over=month) <= 1600 | ["The first month starts part-way through, at `2030-01-02 00:00`, so its limit covers only part of a month."] |
      | a day that stands for each month cuts no month | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | sum(Generator.p, over=month) <= 1600 | [] |
      | a sum for each of those days counts a month | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | sum(Generator.p, over=day) <= 1600 | ["Days sum 672 to 744 weighted hours, not 24, so the limit covers about 28 to 31 days of dispatch."] |
      | a count for each of those days counts a month | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | mean(Generator.p, over=day) <= count(Generator.p_max_pu, over=day) | ["Days sum 672 to 744 weighted hours, not 24, so the limit covers about 28 to 31 days of dispatch."] |
      | a mean for each of those days does not multiply by the weighting | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | mean(Generator.p, over=day) <= 50 | [] |
      | a max for each of those days does not | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | max(Generator.p_max_pu, over=day) <= 1 | [] |
      | a min for each of those days does not | 24 | ["2030-01-15 00:00", "2030-02-15 00:00"] | [31, 28] | min(Generator.p_max_pu, over=day) >= 0 | [] |
      | a half day weighted 52 is not short of hours, so the weightings warn | 36 | ["2030-01-01 12:00"] | [52] | sum(Generator.p, over=day) <= 1600 | ["Days sum 624 to 1,248 weighted hours, not 24, so the limit covers about 26 to 52 days of dispatch."] |
      | days a little over 24 weighted hours show by how much | 24 | ["2030-01-01 00:00"] | [1.045] | sum(Generator.p, over=day) <= 1600 | ["Days sum 25 weighted hours, not 24, so the limit covers about 1.04 days of dispatch."] |
      | a leap year weighted to 8760 hours reads as 1 day for each day | 8784 | ["2032-01-01 00:00"] | [0.9972677595628415] | sum(Generator.p, over=day) <= 1600 | [] |
      | months of that leap year differ by more than a timestep, and show by how much | 8784 | ["2032-01-01 00:00"] | [0.9972677595628415] | sum(Generator.p, over=month) <= 1600 | ["Months sum 694 to 742 weighted hours, not 696 to 744, so the limit covers about 0.997 months of dispatch."] |

  # A first or last period short by one timestep or less is not cut, and the total leaves
  # it out too. A sum that would read the same as the length shows the figures that tell
  # the two apart.
  Scenario Outline: On timesteps of <minutes> minutes, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are <count> timesteps of <minutes> minutes from each of ["<start>"], weighted [<weight>]
    And the constraints [{"name": "c", "expression": "sum(Generator.p, over=<period>) <= 1600"}] are checked against the network
    Then the API answers 200
    And the check's warnings are <warnings>

    Examples:
      | case | count | minutes | start | weight | period | warnings |
      | a week sliced one timestep in at both ends has weightings that add up | 54 | 180 | 2030-01-01 03:00 | 3 | day | [] |
      | a day's sum that rounds to its length shows more figures | 96 | 15 | 2030-01-01 00:00 | 0.245 | day | ["Days sum 23.5 weighted hours, not 24, so the limit covers about 0.98 days of dispatch."] |
      | a total that rounds to the length shows more figures | 192 | 15 | 2030-01-01 00:00 | 0.2475 | day | ["Days sum 47.5 weighted hours in total, not 48, so each limit covers about 0.99 days of dispatch."] |
      | a month's sum that rounds to its length shows a decimal | 2976 | 15 | 2030-01-01 00:00 | 0.2499 | month | ["Months sum 743.7 weighted hours, not 744, so the limit covers about 0.9996 months of dispatch."] |

  Scenario: A save keeps a calendar period that the timesteps cut short
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the timesteps of the network are sent the body {"timesteps": ["2030-01-01 12:00", "2030-01-01 18:00", "2030-01-02 00:00", "2030-01-02 06:00", "2030-01-02 12:00", "2030-01-02 18:00"], "snapshot_weightings": {"generators": [6, 6, 6, 6, 6, 6]}}
    And the constraints of the network are replaced with [{"name": "c", "expression": "sum(Generator.p, over=day) <= 1600"}]
    Then the API answers 200

  # Only one name written alone drops the component dimension; a filter that happens to
  # match one link keeps it, so the shape never depends on the data.
  Scenario: One named link has no component dimension, while a filter matching one link keeps it
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "named", "expression": "Link[\"discharger\"].p_nom == Link[\"charger_c\"].p_nom"}] are checked against the network
    Then the API answers 200
    And the check finds no problem
    When the constraints [{"name": "filtered", "expression": "Link[carrier=\"battery discharger\"].p_nom == Link[name in (charger_c)].p_nom"}] are checked against the network
    Then the check refuses "The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row." from 41 to 43

  Scenario: A save refuses a new form at its position, and keeps the network as it was
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "c", "expression": "Generator.p * Generator.p_nom <= 5"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" from 12 to 13
    And the refusal says "Two variables can't be multiplied"
    And the network is still at the version that was remembered

  Scenario: A save keeps a new form PyPSA checks
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints of the network are replaced with [{"name": "c", "expression": "Link[\"charger_a\"].p_nom == 0.95 * Link[\"discharger\"].p_nom"}]
    Then the API answers 200
