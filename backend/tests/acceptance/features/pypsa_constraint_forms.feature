Feature: PyPSA checks the new forms of a custom constraint by their kinds and shapes
  Beyond a sum compared with a number, a constraint can name one component, multiply by an
  input, step from a component to the one it names, filter by any input, and keep time.
  PyPSA checks each form, as a check and as a save. The battery network is the one
  pypsa_constraint_check.feature describes. It holds no Carrier, and its load names no
  carrier.

  Scenario Outline: A new form checks with no problem: <case>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "c" of "<expression>"
    Then the check finds nothing wrong with constraint "c"

    Examples:
      | case                         | expression                                                                                          |
      | one name on each side        | Link["charger_a"].p_nom == 0.95 * Link["discharger"].p_nom                                          |
      | one name filter on each side | Link[name="charger_a"].p_nom == 0.95 * Link[name="discharger"].p_nom                                |
      | a product with an input      | Generator.p <= Generator.p_max_pu * Generator.p_nom                                                 |
      | division by an input         | sum(Generator.p) / max(Generator.p_max_pu) <= 5                                                     |
      | a function over inputs       | Generator.p_nom >= min(Generator.capital_cost)                                                      |
      | a step in a value            | Generator.p_nom >= Generator.bus.v_nom                                                              |
      | a step in a filter           | Generator[bus.v_nom >= 1].p <= 5                                                                    |
      | each other filter operator   | Generator[carrier != "gas", carrier not in (coal), carrier like "W*", p_nom < 1, p_nom <= 0].p_nom <= 5 |
      | sums that keep time          | sum(Generator.p, over=components) >= 0.3 * sum(Load.p_set, over=components)                         |
      | one component per timestep   | Generator["wind"].p <= 50                                                                           |
      | the total timestep weight    | sum(Generator.p) <= 100 * total_timestep_weight()                                                   |
      | hours(), its other name      | sum(Generator.p) <= 100 * hours()                                                                   |

  Scenario Outline: A check refuses a new form at its position: <case>
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "c" of "<expression>"
    Then the check finds constraint "c" wrong at characters <position> to <end>: <message>

    Examples:
      | case                         | expression                                                                     | position | end | message                                                                                                                      |
      | a product of variables       | Generator.p * Generator.p_nom <= 5                                             | 12       | 13  | Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number. |
      | a variable in min            | min(Generator.p) >= 1                                                          | 0        | 16  | `min` works over inputs only, and `Generator.p` is a variable.                                                               |
      | a result                     | Generator.p_nom_opt >= 1                                                       | 10       | 19  | `Generator.p_nom_opt` is a result, which a constraint can't use. Write `Generator.p_nom`.                                    |
      | a result through a reference | Generator.bus.marginal_price >= 1                                              | 14       | 28  | `Bus.marginal_price` is a result, which a constraint can't use.                                                              |
      | a result through a filter    | Generator[bus.marginal_price > 1].p <= 5                                       | 10       | 32  | A filter reads inputs only, and `Bus.marginal_price` is a result.                                                            |
      | a measure                    | supply(Generator[carrier="wind"]) >= 1                                         | 0        | 33  | `supply` is a result, which a constraint can't use.                                                                          |
      | objective()                  | objective() >= 1                                                               | 0        | 11  | `objective` is a result, which a constraint can't use.                                                                       |
      | a condition                  | count(Generator.p_nom > 1) >= 1                                                | 6        | 25  | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.                   |
      | where                        | where(Generator.p_nom > 1, Generator.p_nom) >= 1                               | 0        | 43  | A constraint can't hold a condition. Conditions work in derived values, inside `count`, `mean` or `where`.                   |
      | a text key compared          | Generator[carrier > 1].p <= 5                                                  | 10       | 21  | `carrier` is text, so it can't be compared with `>`.                                                                         |
      | like on a number             | Generator[p_nom like "1*"].p <= 5                                              | 10       | 25  | `p_nom` is a number, so `like` can't match it.                                                                               |
      | a filter on a series input   | Generator[p_max_pu > 0.5].p_nom <= 5                                           | 10       | 24  | `p_max_pu` can hold a value per timestep, so it can't select components. A filter keeps or drops a whole component.           |
      | an empty reference           | Load.carrier.co2_emissions >= 0                                                | 5        | 12  | Load `demand` names no carrier.                                                                                              |
      | a reference to nothing       | Generator["gas"].carrier.co2_emissions >= 0                                    | 17       | 24  | Generator `gas` names carrier `gas`, which the network does not hold.                                                        |
      | sides that share no link     | Link[carrier="battery charger"].p_nom == Link[carrier="battery discharger"].p_nom | 38    | 40  | The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row.          |

  # Only one name written alone drops the component dimension. A filter that happens to
  # match one link keeps it, so the shape never depends on the data.
  Scenario: One named link has no component dimension, while a filter matching one link keeps it
    Given a project with the PyPSA battery network
    When the modeller checks the constraint "named" of "Link["discharger"].p_nom == Link["charger_c"].p_nom"
    Then the check finds nothing wrong with constraint "named"
    When the modeller checks the constraint "filtered" of "Link[carrier="battery discharger"].p_nom == Link[name in (charger_c)].p_nom"
    Then the check finds constraint "filtered" wrong at characters 41 to 43: The two sides share no component. Each side's components are aligned by name, so a constraint over both has no row.

  Scenario: A save refuses a new form at its position, and saves nothing
    Given a project with the PyPSA battery network
    When the modeller sets the constraints
      | name | expression                         |
      | c    | Generator.p * Generator.p_nom <= 5 |
    Then constraint "c" is refused at characters 12 to 13: Two variables can't be multiplied
    And the network has no new version

  Scenario: A save keeps a new form PyPSA checks
    Given a project with the PyPSA battery network
    When the modeller sets the constraints
      | name | expression                                                 |
      | c    | Link["charger_a"].p_nom == 0.95 * Link["discharger"].p_nom |
    Then the network has a new version
    And the network holds the constraints
      | name | expression                                                 |
      | c    | Link["charger_a"].p_nom == 0.95 * Link["discharger"].p_nom |
