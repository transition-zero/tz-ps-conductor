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
      | the horizon's hours           | sum(Generator.p) <= 100 * hours()                                                                              |

  Scenario Outline: A check refuses a new form at its position, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check refuses "<message>" at position <position>

    Examples:
      | case                         | expression                                          | position | message                                                                                                                  |
      | a product of variables       | Generator.p * Generator.p_nom <= 5                  | 12       | Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number. |
      | a variable in min            | min(Generator.p) >= 1                               | 0        | `min` works over inputs only, and `Generator.p` is a variable.                                                           |
      | a result                     | Generator.p_nom_opt >= 1                            | 10       | `Generator.p_nom_opt` is a result, which a constraint can't use. Write `Generator.p_nom`.                                |
      | a result through a reference | Generator.bus.marginal_price >= 1                   | 14       | `Bus.marginal_price` is a result, which a constraint can't use.                                                          |
      | a result through a filter    | Generator[bus.marginal_price > 1].p <= 5            | 10       | A filter reads inputs only, and `Bus.marginal_price` is a result.                                                        |
      | a measure                    | supply(Generator[carrier=\"wind\"]) >= 1            | 0        | `supply` is a result, which a constraint can't use.                                                                      |
      | objective()                  | objective() >= 1                                    | 0        | `objective` is a result, which a constraint can't use.                                                                   |
      | a condition                  | count(Generator.p_nom > 1) >= 1                     | 6        | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.               |
      | where                        | where(Generator.p_nom > 1, Generator.p_nom) >= 1    | 0        | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.               |
      | a text key compared          | Generator[carrier > 1].p <= 5                       | 10       | `carrier` is text, so it can't be compared with `>`.                                                                     |
      | like on a number             | Generator[p_nom like \"1*\"].p <= 5                 | 10       | `p_nom` is a number, so `like` can't match it.                                                                           |
      | a filter on a series input   | Generator[p_max_pu > 0.5].p_nom <= 5                | 10       | `p_max_pu` can hold a value per timestep, so it can't select components. A filter keeps or drops a whole component.       |
      | an empty reference           | Load.carrier.co2_emissions >= 0                     | 5        | Load `demand` names no carrier.                                                                                          |
      | a reference to nothing       | Generator[\"gas\"].carrier.co2_emissions >= 0       | 17       | Generator `gas` names carrier `gas`, which the network does not hold.                                                    |
      | sides that share no link     | Link[carrier=\"battery charger\"].p_nom == Link[carrier=\"battery discharger\"].p_nom | 38 | The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row. |

  Scenario Outline: A check refuses a link whose bus names nothing the network holds, <case>
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And network "baseline" of "acme" is given {"component_type": "Link", "name": "orphan", "bus0": "nowhere", "bus1": "zone_2"} below HTTP
    When the constraints [{"name": "c", "expression": "<expression>"}] are checked against the network
    Then the API answers 200
    And the check refuses "Link `orphan` names bus0 `nowhere`, which the network does not hold." at position <position>

    Examples:
      | case              | expression                          | position |
      | a step in a value through bus0 | Link.bus0.v_nom >= 1        | 5        |
      | a step in a filter through bus | Link[bus.v_nom >= 1].p_nom <= 5 | 5    |

  # Only one name written alone drops the component dimension; a filter that happens to
  # match one link keeps it, so the shape never depends on the data.
  Scenario: One named link has no component dimension, while a filter matching one link keeps it
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints [{"name": "named", "expression": "Link[\"discharger\"].p_nom == Link[\"charger_c\"].p_nom"}] are checked against the network
    Then the API answers 200
    And the check finds no problem
    When the constraints [{"name": "filtered", "expression": "Link[carrier=\"battery discharger\"].p_nom == Link[name in (charger_c)].p_nom"}] are checked against the network
    Then the check refuses "The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row." at position 41

  Scenario: A save refuses a new form at its position, and keeps the network as it was
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    And the network's current version is remembered
    When the constraints of the network are replaced with [{"name": "c", "expression": "Generator.p * Generator.p_nom <= 5"}]
    Then the API answers 422
    And the problem is a "invalid-constraints"
    And the refusal locates "body.constraints.0.expression" at position 12
    And the refusal says "Two variables can't be multiplied"
    And the network is still at the version that was remembered

  Scenario: A save keeps a new form PyPSA checks
    Given a running API against an empty warehouse
    And project "acme" holds the battery network "baseline"
    When the constraints of the network are replaced with [{"name": "c", "expression": "Link[\"charger_a\"].p_nom == 0.95 * Link[\"discharger\"].p_nom"}]
    Then the API answers 200
