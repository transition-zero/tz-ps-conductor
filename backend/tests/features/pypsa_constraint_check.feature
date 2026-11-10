# Bound to tests/steps/pypsa_constraint_check.py, with wordings from network_constraints.py,
# series_patch.py and api_lifecycle.py, and run by tests/test_features.py.
#
# The battery network, on PyPSA, holds three buses; links "charger_a" and "charger_b"
# (extendable) and "charger_c" (fixed), all carrier "battery charger", from "zone_1",
# "zone_1" and "zone_3" to "zone_2"; link "discharger" (fixed, carrier
# "battery discharger") from "zone_2" to "zone_1"; generators "gas" (fixed, carrier "gas")
# and "wind" (extendable, carrier "wind"); and load "demand".

Feature: PyPSA checks the names and filters of a network's custom constraints

  Scenario Outline: A save refuses a constraint PyPSA cannot resolve at its position, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "fine", "expression": "sum(Generator[carrier=\"sollar\"].p_nom) >= 0"}, {"name": "broken", "expression": "<expression>"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.1.expression" from <position> to <end>
    And the refusal says "<message>"
    And the network is still at the version that was remembered

    Examples:
      | case                          | expression                                    | position | end      | message                                 |
      | an unknown component type     | sum(Generator.p_nom) + sum(Foo.p_nom) <= 5    | 27       | 30       | PyPSA has no component type `Foo`       |
      | a result                      | sum(Link.p) <= 5                              | 9        | 10       | `Link.p` is a result                    |
      | a mistyped input              | sum(Load.p_st) <= 5                           | 9        | 13       | Load's quantities are `Load.q_set` and `Load.p_set` |
      | a name with no type           | sum(flow_cap) <= 5                            | 4        | 12       | PyPSA has no component type `flow_cap`  |
      | an unknown filter key         | sum(Generator[country=\"x\"].p_nom) <= 5      | 14       | 25       | cannot be filtered by `country`         |
      | a generator filtered by bus0  | sum(Generator[bus0=\"zone_1\"].p_nom) <= 5    | 14       | 27       | cannot be filtered by `bus0`            |
      | a link filtered by a result   | sum(Link[p0=1].p_nom) <= 5                    | 9        | 13       | Use `name`, `carrier`, `bus`, `bus0` or `bus1`, or one of its inputs |
      | a carrier the type lacks      | sum(Transformer[carrier=\"x\"].s_nom) <= 5    | 16       | 27       | cannot be filtered by `carrier`         |

  Scenario Outline: A check takes an input that does not vary over time, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check finds no problem

    Examples:
      | case                | expression                       |
      | in a sum            | sum(Generator.capital_cost) <= 5 |
      | as a bare reference | Generator.capital_cost <= 5      |

  Scenario: A check reports each quantity's matches, split into variables and constants
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "ratio", "expression": "sum(Link[carrier=\"battery charger\"].p_nom) == 0.95 * sum(Link[carrier=\"battery discharger\"].p_nom)"}, {"name": "share", "expression": "sum(Generator[carrier=\"wind\"].p) >= 0.3 * sum(Load.p_set)"}] are checked against the network
    Then the API answers 200
    And the check reports
      """
      {
        "constraints": [
          {
            "name": "ratio",
            "problems": [],
            "quantities": [
              {"quantity": "Link.p_nom", "position": 4, "variables": 2, "constants": 1},
              {"quantity": "Link.p_nom", "position": 57, "variables": 0, "constants": 1}
            ]
          },
          {
            "name": "share",
            "problems": [],
            "quantities": [
              {"quantity": "Generator.p", "position": 4, "variables": 1, "constants": 0},
              {"quantity": "Load.p_set", "position": 46, "variables": 0, "constants": 1}
            ]
          }
        ]
      }
      """

  Scenario: A link's bus filter matches its bus0 alone
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "into", "expression": "sum(Link[bus=\"zone_2\"].p_nom) <= 5"}] are checked against the network
    Then the API answers 200
    And the check reports
      """
      {
        "constraints": [
          {
            "name": "into",
            "problems": [],
            "quantities": [{"quantity": "Link.p_nom", "position": 4, "variables": 0, "constants": 1}]
          }
        ]
      }
      """

  Scenario Outline: A link is filtered by the bus at either end, <key>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "ends", "expression": "sum(Link[<key>=\"zone_2\"].p_nom) <= 5"}] are checked against the network
    Then the API answers 200
    And the check finds no problem and counts <variables> variables and <constants> constants

    Examples:
      | key  | variables | constants |
      | bus  | 0         | 1         |
      | bus0 | 0         | 1         |
      | bus1 | 2         | 1         |

  Scenario Outline: A check leaves an inactive component out, as the solve does, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network holds an inactive extendable generator "wind_old" with carrier "wind"
    When the constraints [{"name": "cap", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check finds no problem and counts <variables> variables and <constants> constants

    Examples:
      | case             | expression                                   | variables | constants |
      | by its carrier   | sum(Generator[carrier=\"wind\"].p_nom) <= 5  | 1         | 0         |
      | with no filter   | sum(Generator.p_nom) <= 5                    | 1         | 1         |

  Scenario: A filter naming only an inactive component is a warning on a check
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network holds an inactive extendable generator "wind_old" with carrier "wind"
    When the constraints [{"name": "cap", "expression": "sum(Generator[name=\"wind_old\"].p_nom) <= 5"}] are checked against the network
    Then the API answers 200
    And the check warns "No Generator matches all of these filters." from 4 to 36

  Scenario: A save keeps a constraint filtered by a link's bus1
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints of the network are replaced with [{"name": "into", "expression": "sum(Link[bus1=\"zone_2\"].p_nom) <= 5"}]
    Then the API answers 200

  Scenario: A check reports what a save would refuse, with its position, and writes nothing
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network's current version is remembered
    When the constraints [{"name": "typo", "expression": "sum(Link.p) <= 5"}, {"name": "broken", "expression": "sum(Link.p_nom) > 5"}] are checked against the network
    Then the API answers 200
    And the check reports
      """
      {
        "constraints": [
          {
            "name": "typo",
            "problems": [
              {"severity": "error", "message": "`Link.p` is a result, which a constraint can't use.", "position": 9, "end": 10}
            ],
            "quantities": []
          },
          {
            "name": "broken",
            "problems": [
              {"severity": "error", "message": "Use `>=`. An optimiser can't hold a strict inequality, so the value at the boundary is allowed.", "position": 16, "end": 17}
            ],
            "quantities": []
          }
        ]
      }
      """
    And the network is still at the version that was remembered

  Scenario Outline: A filter that matches nothing is a warning on a check, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "cap", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check warns "<message>" from <position> to <end>

    Examples:
      | case                         | expression                                               | position | end      | message                                    |
      | a carrier nothing carries    | sum(Generator[carrier=\"sollar\"].p_nom) <= 5            | 4        | 37       | No Generator matches all of these filters. |
      | filters that never coincide  | sum(Generator[carrier=\"gas\", name=\"wind\"].p_nom) <= 5 | 4        | 47       | No Generator matches all of these filters. |
      | a bus2 no link names         | sum(Link[bus2=\"zone_1\"].p_nom) <= 5                    | 4        | 29       | No Link matches all of these filters.      |
      | a type the network lacks     | sum(Store.e_nom) <= 5                                    | 4        | 15       | The network holds no Store.                |

  Scenario Outline: A check refuses an input that a matched component leaves unset and PyPSA gives no default, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "cap", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check refuses "<message>" from <position> to <end>

    Examples:
      | case            | expression                                                  | position | end      | message                                                          |
      | in a sum        | sum(Generator[name=\"wind\"].p) <= 10 + sum(Generator.p_set) | 42       | 57       | Generator `gas` has no p_set, and p_set has no default.          |
      | in a new form   | Generator.p <= Generator.ramp_limit_up                      | 15       | 38       | Generator `gas` has no ramp_limit_up, and ramp_limit_up has no default. |

  Scenario: A save whose only problem is a filter that matches nothing succeeds
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints of the network are replaced with [{"name": "cap", "expression": "sum(Generator[carrier=\"sollar\"].p_nom) <= 5"}]
    Then the API answers 200
    When network "baseline" of "acme" is fetched
    Then the network reports the constraints [{"name": "cap", "expression": "sum(Generator[carrier=\"sollar\"].p_nom) <= 5", "description": ""}]

  Scenario: A check on a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And the constraints [] are checked against network "ghost" of "acme"
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario: A check on a framework that takes no constraints is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "plain-fw" that takes no constraints
    When the constraints [{"name": "cap", "expression": "sum(X.x) <= 5"}] are checked against the network
    Then the API answers 422
    And the problem is a "constraints-not-supported"
