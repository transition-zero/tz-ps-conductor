Feature: PyPSA solves a network's custom constraints and GlobalConstraints, and reports each one's result
  A run reports each custom constraint's value, slack and dual, and whether it binds. A
  constraint with one row reports one number of each. A constraint with a row per component
  or per snapshot reports them by cell, with a gap where a component has no cell. A run
  reports each GlobalConstraint the same way, or says why it was not applied. A constraint
  the solve cannot hold fails the run as invalid, and names it.

  # A constraint's value is its left side as written, constants and all. Its slack is how
  # far the value is from the right side: positive while the constraint holds, and 0 for an
  # equality.
  #
  # The "single-snapshot expansion" network is bus "zone_1" with a 30 MW load, and generator
  # "gas", whose capacity the solver builds at 10 per MW, so a solve with no constraint
  # builds 30 MW. Holding the capacity at 40 MW or more costs 10 for each further MW, which
  # is the floor's dual. The "two-snapshot expansion" network is the same over 2 snapshots.
  #
  # The "expansion with wind" network is the expansion network over 3 snapshots, with
  # generator "wind" of 100 MW whose p_max_pu is 1, then 0, then 0.5. At the 2nd snapshot
  # wind has no variable, so a constraint on its p has no cell there.
  #
  # The "gas-carrier expansion" network is the expansion network with its generator of
  # carrier "gas", and two GlobalConstraints on the capacity of that carrier: "gas_min" of
  # at least 40 MW and "gas_max" of at most 1000 MW.
  #
  # The "two-generator" network is bus "b" with a 50 MW load and generators "g" and "h" of
  # 100 MW each, over 2 snapshots. Generator h's p_set is 10 at the 1st snapshot and holds
  # no value at the 2nd.
  #
  # The "Iberian" network is three buses, twelve generators and a day of hourly snapshots,
  # with GlobalConstraint "co2_limit" holding primary energy at most 1,000,000 t. Only gas
  # can emit, and it is never dispatched, so the limit's value is 0. In the "Iberian without
  # emissions" network no carrier emits.

  Scenario: A run reports each custom constraint's value, slack, dual and whether it binds
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name      | expression                               |
      | gas_floor | sum(Generator[name="gas"].p_nom) >= 40   |
      | gas_cap   | sum(Generator.p_nom) <= 1000             |
    When the modeller solves the network
    Then the run succeeds
    And the solve builds generator "gas" at 40
    And the run reports the constraints
      | name      | value | slack | dual | binding |
      | gas_floor | 40    | 0     | 10   | yes     |
      | gas_cap   | 40    | 960   | 0    | no      |

  Scenario: A run solves a constraint in the new forms, a single row reporting its dual
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name      | expression                                                    |
      | gas_floor | Generator["gas"].p_nom / Generator["gas"].capital_cost >= 4   |
    When the modeller solves the network
    Then the run succeeds
    And the solve builds generator "gas" at 40
    And the run reports the constraints
      | name      | value | slack | dual | binding |
      | gas_floor | 4     | 0     | 100  | yes     |

  Scenario: A constraint with a row per component reports each component's dual and whether it binds
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name      | expression             |
      | gas_floor | Generator.p_nom >= 40  |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "gas_floor" reports by generator
      | result  | generator | total |
      | value   | gas       | 40    |
      | slack   | gas       | 0     |
      | dual    | gas       | 10    |
      | binding | gas       | 1     |

  Scenario: A constraint with a row per snapshot reports a dual and whether it binds at each one
    Given a project with the "two-snapshot expansion" network
    And the network holds the constraints
      | name  | expression                                                                     |
      | spare | sum(Generator.p, over=components) >= 0.5 * sum(Load.p_set, over=components)    |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "spare" reports by snapshot
      | result  | total | 1  | 2  |
      | value   | 60    | 30 | 30 |
      | slack   | 30    | 15 | 15 |
      | dual    | 0     | 0  | 0  |
      | binding | 0     | 0  | 0  |

  Scenario: A cell a component leaves at one snapshot is a gap in that snapshot's place
    Given a project with the "expansion with wind" network
    And the network holds the constraints
      | name     | expression                                                                  |
      | wind_cap | Generator[name in (wind)].p_max_pu * Generator[name in (wind)].p <= 20      |
    When the modeller solves the network
    Then the run succeeds
    And the constraint "wind_cap" reports by generator and snapshot
      | result  | generator | total | 1   | 2 | 3  |
      | value   | wind      | 35    | 20  |   | 15 |
      | slack   | wind      | 5     | 0   |   | 5  |
      | dual    | wind      | -50   | -50 |   | 0  |
      | binding | wind      | 1     | 1   |   | 0  |

  Scenario: A run of a network without custom constraints reports none
    Given a project with the "single-snapshot expansion" network
    When the modeller solves the network
    Then the run succeeds
    And the run reports no constraints

  Scenario: A custom constraint of constants alone fails the run as invalid, naming it
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name         | expression             |
      | demand_floor | sum(Load.p_set) >= 10  |
    When the modeller solves the network
    Then the run fails as invalid: Custom constraint `demand_floor` holds no decision variable: every quantity in it is fixed or matches nothing, so it cannot constrain the solve.
    And the version the run saved is invalid, with no metadata

  Scenario: A custom constraint reading an input with no value at a snapshot fails the run, naming both
    Given a project with the "two-generator" network
    And the network holds the constraints
      | name | expression                                               |
      | cap  | sum(Generator["g"].p) <= 10 + sum(Generator["h"].p_set)  |
    When the modeller solves the network
    Then the run fails as invalid: Custom constraint `cap` cannot be held: Generator `h` has no p_set at timestep `2030-01-01T01:00:00`.

  Scenario: A single-row constraint answers its value and its slack
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name      | expression                     |
      | gas_floor | sum(Generator.p_nom) >= 10     |
      | gas_cap   | sum(Generator.p_nom) <= 1000   |
      | gas_exact | sum(Generator.p_nom) == 30     |
    When the modeller solves the network
    Then the run succeeds
    And the run reports the constraints
      | name      | value | slack | dual | binding |
      | gas_floor | 30    | 20    | 0    | no      |
      | gas_cap   | 30    | 970   | 0    | no      |
      | gas_exact | 30    | 0     | 10   | yes     |

  @own_server
  Scenario: A single-row constraint answers its value and its slack, on a JSON warehouse
    Given an empty JSON warehouse
    And a project with the "single-snapshot expansion" network
    And the network holds the constraints
      | name      | expression                     |
      | gas_floor | sum(Generator.p_nom) >= 10     |
      | gas_cap   | sum(Generator.p_nom) <= 1000   |
      | gas_exact | sum(Generator.p_nom) == 30     |
    When the modeller solves the network
    Then the run succeeds
    And the run reports the constraints
      | name      | value | slack | dual | binding |
      | gas_floor | 30    | 20    | 0    | no      |
      | gas_cap   | 30    | 970   | 0    | no      |
      | gas_exact | 30    | 0     | 10   | yes     |

  Scenario: A GlobalConstraint answers its value, slack, dual and binding
    Given a project with the "gas-carrier expansion" network
    When the modeller solves the network
    Then the run succeeds
    And the run reports the global constraints
      | name    | value | slack | dual | binding | applied | detail |
      | gas_max | 40    | 960   | 0    | no      | yes     |        |
      | gas_min | 40    | 0     | 10   | yes     | yes     |        |

  Scenario: A network without GlobalConstraints reports none
    Given a project with the "single-snapshot expansion" network
    When the modeller solves the network
    Then the run succeeds
    And the run reports no global constraints

  Scenario Outline: A primary-energy GlobalConstraint reports Not applied when no carrier it counts emits: <case>
    Given a project with the "<template>" network
    When the modeller solves the network
    Then the run succeeds
    And the run reports the global constraints
      | name      | value   | slack   | dual   | binding | applied   | detail   |
      | co2_limit | <value> | <slack> | <dual> | no      | <applied> | <detail> |

    Examples:
      | case               | template                   | value | slack   | dual | applied | detail                                         |
      | gas emits          | Iberian                    | 0     | 1000000 | 0    | yes     |                                                |
      | no carrier emits   | Iberian without emissions  |       |         |      | no      | No carrier has a co2_emissions other than 0.   |

  Scenario: A GlobalConstraint that nothing in the network falls under reports Not applied
    Given a project with the "single-snapshot expansion" network
    And the network holds global constraint "wind_max" capping the capacity of carrier "wind" at 10
    When the modeller solves the network
    Then the run succeeds
    And the run reports the global constraints
      | name     | value | slack | dual | binding | applied | detail                                  |
      | wind_max |       |       |      | no      | no      | Nothing in the network falls under it.  |

  Scenario Outline: A constraint's value is its left side as written: <case>
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraint "floor" of "<expression>"
    When the modeller solves the network
    Then the run succeeds
    And the solve builds generator "gas" at 40
    And the constraint "floor" holds a value of 45 with a slack of 0

    Examples:
      | case                         | expression                                                  |
      | a constant beside a variable | sum(Generator.p_nom) + 5 >= 45                              |
      | a constant alone on the left | 45 <= sum(Generator.p_nom) + 5                              |
      | variables on both sides      | sum(Generator.p_nom) + 5 >= 0.5 * sum(Generator.p_nom) + 25 |

  Scenario Outline: A constraint with a row per component keeps its left side as written: <case>
    Given a project with the "single-snapshot expansion" network
    And the network holds the constraint "floor" of "<expression>"
    When the modeller solves the network
    Then the run succeeds
    And the solve builds generator "gas" at 40
    And the constraint "floor" holds, for generator "gas", a value of 45 with a slack of 0

    Examples:
      | case                         | expression                 |
      | a constant beside a variable | Generator.p_nom + 5 >= 45  |
      | a constant alone on the left | 45 <= Generator.p_nom + 5  |
