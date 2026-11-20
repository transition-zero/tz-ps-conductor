Feature: A modeller reads what an installed framework describes
  Each installed framework describes its component types: their fields, the port families
  a multi-port type grows, what each field names, and the standard types it ships. A
  framework and a component type are named as the modeller names them, whatever the case.

  Scenario: The installed frameworks are listed with their versions
    Then the installed frameworks include "PyPSA" at version "1.4.0"

  Scenario Outline: A framework is read under any casing, and named in its declared spelling
    Then framework "<spelling>" reads as "PyPSA" at version "1.4.0"

    Examples:
      | spelling |
      | pypsa    |
      | PYPSA    |
      | PyPSA    |

  Scenario: A framework this deployment lacks is refused as not installed
    Then framework "genx" is refused as not installed

  Scenario: A framework counts its component types
    Then PyPSA declares 15 component types

  Scenario: A component type the framework does not declare is refused
    Then the PyPSA component type "Widget" is refused as not declared

  Scenario: A field's description does not repeat its unit
    Then no field of the PyPSA "Generator" names its unit in its description

  # Required means a write must set the field: PyPSA's required `model` has a default
  # it fills itself, so a write may omit it. Units of `n/a` and `nan` mean none.
  Scenario Outline: A field carries its unit, its default and whether a write must set it
    Then field "<field>" of the PyPSA "<component_type>" has unit <unit>, default <default> and required <required>

    Examples:
      | component_type | field               | unit | default    | required |
      | Generator      | p_nom               | "MW" | 0          | false    |
      | Generator      | p_nom_max           | "MW" | "Infinity" | false    |
      | Generator      | bus                 | none | none       | true     |
      | Transformer    | model               | none | "t"        | false    |
      | Carrier        | max_relative_growth | none | 0          | false    |

  Scenario Outline: A component type ranks the fields a grid shows by default
    Then the PyPSA "<component_type>" ranks its inputs <inputs>
    And the PyPSA "<component_type>" ranks its outputs <outputs>

    Examples:
      | component_type   | inputs                                                                                                                                 | outputs          |
      | Generator        | bus, carrier, p_nom, p_nom_extendable, p_nom_max, capital_cost, marginal_cost, marginal_cost_quadratic, efficiency, p_max_pu, p_min_pu | p, p_nom_opt     |
      | Line             | bus0, bus1, type, length, x, r, s_nom, s_nom_extendable, s_nom_max, capital_cost, s_max_pu                                             | p0, p1, s_nom_opt |
      | GlobalConstraint | type, carrier_attribute, sense, constant, bus                                                                                          | mu               |
      | Carrier          | co2_emissions, nice_name, color                                                                                                        | none             |

  Scenario Outline: A field a modeller seldom sets carries no default rank
    Then field "<field>" of the PyPSA "<component_type>" has no default rank

    Examples:
      | component_type | field       |
      | Generator      | committable |
      | Generator      | active      |
      | Generator      | build_year  |
      | StorageUnit    | inflow      |

  # A curve's x is the quantity its breakpoints measure, which is not always the capacity
  # that scales it: a Store's marginal cost varies against p_pu but is scaled by e_nom.
  Scenario Outline: A field that can hold a curve says what the curve varies against
    Then field "<field>" of the PyPSA "<component_type>" takes a curve along "<x>", scaled by <scaled_by>, of <sign>

    Examples:
      | component_type | field         | x             | scaled_by | sign        |
      | Generator      | marginal_cost | p_pu          | "p_nom"   | either sign |
      | Generator      | capital_cost  | p_nom         | nothing   | either sign |
      | Generator      | efficiency    | p_pu          | "p_nom"   | one sign    |
      | StorageUnit    | marginal_cost | p_dispatch_pu | "p_nom"   | either sign |
      | Store          | marginal_cost | p_pu          | "e_nom"   | either sign |
      | Process        | rate1         | p_pu          | "p_nom"   | one sign    |
      | Process        | rate0         | p_pu          | "p_nom"   | one sign    |

  Scenario: A field that takes no curve says so
    Then field "p_max_pu" of the PyPSA "Generator" takes no curve

  # A family grows a numbered field per port beyond its base: bus2, bus3 on a Link.
  Scenario Outline: A multi-port type lists the port families its fields grow from
    Then the PyPSA "<component_type>" has the <direction> port family "<family>" based on "<base>"

    Examples:
      | component_type | direction | family     | base       |
      | Link           | input     | bus        | bus1       |
      | Link           | input     | efficiency | efficiency |
      | Link           | output    | p          | p1         |
      | Process        | input     | rate       | rate1      |

  Scenario: A type whose fields grow no ports lists no port families
    Then the PyPSA "Generator" has no port families

  # A family's pattern is how a client tells a member from any other name: PyPSA's
  # numbered ports and Calliope's bracketed dimensions are both members of a family.
  Scenario Outline: A port family's pattern tells its members from any other name
    Then the <framework> "<component_type>" family "<family>" has a pattern that matches "<member>" and not "<non_member>"

    Examples:
      | framework | component_type | family        | member                        | non_member     |
      | Calliope  | Tech           | cost_flow_cap | cost_flow_cap[costs=monetary] | cost_flow_capx |
      | PyPSA     | Link           | efficiency    | efficiency2                   | efficiency1    |

  # A person reads the members, not the pattern. PyPSA's start at the type's first extra
  # port; a Calliope output names the dimensions it is solved over, and an input any.
  Scenario Outline: A port family lists its members in a readable form
    Then the <framework> "<component_type>" family "<family>" lists its members as "<members>"

    Examples:
      | framework | component_type | family        | members                           |
      | PyPSA     | Link           | bus           | bus2, bus3, …                     |
      | PyPSA     | Process        | rate          | rate2, rate3, …                   |
      | Calliope  | Tech           | flow_out      | flow_out[carriers=…, nodes=…]     |
      | Calliope  | TechNode       | flow_out      | flow_out[carriers=…]              |
      | Calliope  | Tech           | cost_flow_cap | cost_flow_cap[dimension=label, …] |

  # A reference's value is the name of a component of the target type. Required: PyPSA
  # refuses a solve when that component is absent. Advisory: it only warns.
  Scenario Outline: A field that names another component says which type it names
    Then field "<field>" of the PyPSA "<component_type>" names a <strength> "<target>"

    Examples:
      | component_type   | field   | strength | target  |
      | Generator        | bus     | required | Bus     |
      | Line             | bus0    | required | Bus     |
      | Link             | bus1    | required | Bus     |
      | GlobalConstraint | bus     | advisory | Bus     |
      | Generator        | carrier | advisory | Carrier |

  # A line's type may instead name a standard type from the framework's shipped catalogue.
  Scenario Outline: A field that names a type may name a standard type in its place
    Then field "type" of the PyPSA "<component_type>" names a required "<target>" or a standard type

    Examples:
      | component_type | target          |
      | Line           | LineType        |
      | Transformer    | TransformerType |

  # A Shape's idx names a component of whichever type its own component field holds.
  Scenario: A Shape's idx names a component of the type its component field holds
    Then field "idx" of the PyPSA "Shape" names an advisory component of the type its field "component" holds

  # carrier_attribute names one of a Carrier's attributes, not a Carrier.
  Scenario: A field may name an attribute of another type rather than a component
    Then field "carrier_attribute" of the PyPSA "GlobalConstraint" names an attribute of a "Carrier"

  Scenario Outline: A field that names nothing says so
    Then field "<field>" of the PyPSA "Generator" names nothing

    Examples:
      | field |
      | p_nom |
      | type  |

  # A capacity with an `_extendable` switch is always a variable in a constraint, even
  # when a component fixes it.
  Scenario Outline: A field says whether an expression reads it as an input, a variable or a result
    Then field "<field>" of the <framework> "<component_type>" is read by an expression as <kind>

    Examples:
      | framework | component_type | field                      | kind       |
      | PyPSA     | Generator      | p_nom                      | a variable |
      | PyPSA     | Generator      | p                          | a variable |
      | PyPSA     | Generator      | p_max_pu                   | an input   |
      | PyPSA     | Generator      | carrier                    | an input   |
      | PyPSA     | Generator      | p_nom_opt                  | a result   |
      | PyPSA     | Generator      | mu_upper                   | a result   |
      | PyPSA     | Bus            | marginal_price             | a result   |
      | PyPSA     | Line           | s_nom                      | a variable |
      | PyPSA     | Line           | p0                         | a variable |
      | PyPSA     | Line           | s_nom_opt                  | a result   |
      | PyPSA     | Link           | p1                         | a variable |
      | PyPSA     | Store          | e                          | a variable |
      | PyPSA     | Load           | p_set                      | an input   |
      | PyPSA     | Load           | p                          | a result   |
      | Calliope  | TechNode       | flow_cap                   | a variable |
      | Calliope  | TechNode       | flow_cap_max               | an input   |
      | Calliope  | TechNode       | node                       | an input   |
      | Calliope  | TechNode       | cost_investment_annualised | a result   |
      | Calliope  | Tech           | capacity_factor            | a result   |
      | Calliope  | Global         | objective                  | an input   |

  # Every member of the bus family, bus2 and on, names a bus as bus1 does.
  Scenario Outline: A port family that names another component says which type it names
    Then port family "bus" of the PyPSA "<component_type>" names a required "Bus"

    Examples:
      | component_type |
      | Link           |
      | Process        |

  Scenario Outline: A port family that names nothing says so
    Then port family "<family>" of the PyPSA "Link" names nothing

    Examples:
      | family     |
      | efficiency |
      | p          |

  Scenario Outline: A component type lists the fields that name it
    Then the PyPSA "<component_type>" is named by <referrers>

    Examples:
      | component_type | referrers                                                                                       |
      | Bus            | Generator.bus, Line.bus0, Line.bus1, Link.bus0, Link.bus1, GlobalConstraint.bus                 |
      | Carrier        | Bus.carrier, Generator.carrier, Line.carrier, Link.carrier, Load.carrier, Store.carrier         |
      | LineType       | Line.type                                                                                       |

  # Link's bus2, bus3 and on, and Process's, each name a bus, as bus1 does. A family is
  # listed with its pattern, and a single field with none.
  Scenario: A port family whose members name the type is listed among its referrers
    Then the PyPSA "Bus" is named by the "bus" port family of "Link" and "Process", each with its pattern

  # A Shape's idx names a component of whichever type its own component field holds, so
  # it can name a component of any type.
  Scenario Outline: A Shape's idx is listed among the referrers of every type
    Then the PyPSA "<component_type>" is named by Shape.idx

    Examples:
      | component_type |
      | Bus            |
      | Line           |

  Scenario: A type's referrers list each type's fields before its port families
    Then the PyPSA "Bus" lists its referrers by url token, then in declared order

  @calliope
  Scenario: A type's referrers are listed by url token, not by the name of their type
    Then the Calliope "Node" lists its referrers by url token, then in declared order

  Scenario: A field naming an attribute is not a referrer
    Then the PyPSA "Carrier" is not named by GlobalConstraint.carrier_attribute

  Scenario: A type no field names is named by a Shape's idx alone
    Then the PyPSA "Generator" is named by Shape.idx alone

  Scenario Outline: The standard types a framework ships are listed by name
    Then the PyPSA standard types of "<component_type>" are the ones PyPSA ships, by name

    Examples:
      | component_type  |
      | LineType        |
      | TransformerType |

  Scenario: A standard type is listed with the values the framework ships for it
    Then the PyPSA standard type "149-AL1/24-ST1A 10.0" of "LineType" has r_per_length 0.194, f_nom 50 and mounting "ol"

  Scenario: A component type the framework ships no standard types for lists none
    Then the PyPSA "Generator" has no standard types
