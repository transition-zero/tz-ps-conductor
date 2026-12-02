# Bound to tests/steps/framework_description.py and run by tests/test_features.py. The
# running API and the status and problem steps are api_lifecycle's.

Feature: Describing the installed frameworks over HTTP

  Scenario: The installed frameworks are listed with their versions
    Given a running API against an empty warehouse
    When the frameworks are listed
    Then the API answers 200
    And the listing holds framework "PyPSA" at version "1.4.0"
    And every listed framework carries a sha256 revision and a count of its component types

  Scenario Outline: A framework is read under any casing, and named in its declared spelling
    Given a running API against an empty warehouse
    When framework "<segment>" is read
    Then the API answers 200
    And the framework body names "PyPSA" at version "1.4.0"

    Examples:
      | segment |
      | pypsa   |
      | PYPSA   |
      | PyPSA   |

  # The revision PyPSA 1.3.0's description had on main, which cannot be computed once 1.4.0
  # is installed.
  Scenario: The framework revision is not the one PyPSA 1.3.0 gave
    Given a running API against an empty warehouse
    When framework "pypsa" is read
    Then the API answers 200
    And the framework body's revision is not "sha256:bf6c9665191ae3d82be983326ec1a4d584dfb7233097158fb10b775628a92260"

  Scenario: A framework this deployment lacks is not found
    Given a running API against an empty warehouse
    When framework "genx" is read
    Then the API answers 404
    And the problem is a "framework-not-found"

  Scenario: A framework is served with its revision as the ETag, to be revalidated before reuse
    Given a running API against an empty warehouse
    When framework "pypsa" is read
    Then the API answers 200
    And the ETag is the framework's revision
    And the response must be revalidated before it is reused

  Scenario Outline: A framework revalidated with the <form> ETag it was served answers 304
    Given a running API against an empty warehouse
    When framework "pypsa" is read
    And framework "pypsa" is read again with the <form> ETag it was served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused

    Examples:
      | form   |
      | strong |
      | weak   |

  Scenario: A framework revalidated with an ETag it was not served answers the body
    Given a running API against an empty warehouse
    When framework "pypsa" is read with the ETag '"sha256:stale"'
    Then the API answers 200
    And the framework body names "PyPSA" at version "1.4.0"

  Scenario: The listing revalidated with the ETag it was served answers 304
    Given a running API against an empty warehouse
    When the frameworks are listed
    Then the response must be revalidated before it is reused
    When the frameworks are listed again with the strong ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served

  Scenario Outline: <read> leaves out every description unless asked for them, and moves its ETag with the asking
    Given a running API against an empty warehouse
    When <read> of framework "pypsa" is read without asking for descriptions
    Then the API answers 200
    And no object in the body carries a description
    When <read> of framework "pypsa" is read asking for descriptions
    Then the API answers 200
    And every type, field and option in the body carries its description
    And the ETag is not the one the first read was served

    Examples:
      | read                        |
      | the component type list     |
      | component type "generators" |
      | the solve options           |

  Scenario: A framework's component types are listed in url token order
    Given a running API against an empty warehouse
    When the component type list of framework "pypsa" is read asking for descriptions
    Then the API answers 200
    And the listing holds 15 component types, in url token order
    And each listed type carries its spellings, description, field count and display

  Scenario Outline: A component type is listed and described with how a client draws and lists it
    Given a running API against an empty warehouse
    When the component type list of framework "pypsa" is read
    Then the API answers 200
    And listed type "<url_token>" is drawn as "<glyph>" at rank <rank>, listed "<visibility>"
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And the type is drawn as "<glyph>" at rank <rank>, listed "<visibility>"

    Examples:
      | url_token          | glyph         | rank | visibility   |
      | buses              | node          | 10   | always       |
      | stores             | store         | 80   | when_present |
      | line_types         | standard_type | 140  | on_expand    |
      | carriers           | carrier       | 90   | always       |
      | global_constraints | constraint    | 100  | always       |

  # A standard-type table follows the type that names it, whatever its rank.
  Scenario: Every PyPSA component type is listed in a section, sections and types in a stable order
    Given a running API against an empty warehouse
    When the component type list of framework "pypsa" is read
    Then the API answers 200
    And the listed types fall in these sections, in this order
      | section           | types                                                         |
      | nodes             | buses, shunt_impedances                                       |
      | branches          | lines, line_types, links, processes, transformers, transformer_types |
      | supply_and_demand | generators, loads                                             |
      | storage           | storage_units, stores                                         |
      | network           | carriers, global_constraints, shapes                          |
    And listed type "line_types" is listed under "lines"
    And listed type "transformer_types" is listed under "transformers"

  Scenario: A component type is described with its section and the type it is listed under
    Given a running API against an empty warehouse
    When component type "line_types" of framework "pypsa" is read
    Then the API answers 200
    And the type is listed in section "branches" under "lines"

  Scenario: A component type is described with the facts its parameter types hold
    Given a running API against an empty warehouse
    When component type "generators" of framework "pypsa" is read asking for descriptions
    Then the API answers 200
    And the body describes "Generator" at url token "generators"
    And its fields are the Generator's parameter types, in declared order
    And no field's description carries its unit

  # Required means a write must set the field: PyPSA's required `model` has a default
  # it fills itself, so a write may omit it. Units of `n/a` and `nan` mean none.
  Scenario Outline: A field carries its unit, its default and whether a write must set it
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And field "<field>" has unit <unit>, default <default> and required <required>

    Examples:
      | url_token    | field               | unit | default    | required |
      | generators   | p_nom               | "MW" | 0          | false    |
      | generators   | p_nom_max           | "MW" | "Infinity" | false    |
      | generators   | bus                 | null | null       | true     |
      | transformers | model               | null | "t"        | false    |
      | carriers     | max_relative_growth | null | 0          | false    |

  Scenario: A field whose framework states no unit, default, requirement, curve or reference carries nulls
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a field "v_nom"
    When component type "buses" of framework "stub-fw" is read
    Then the API answers 200
    And field "v_nom" has unit null, default null and required null
    And field "v_nom" has curve null
    And field "v_nom" has references null
    And field "v_nom" has default rank null
    And field "v_nom" has group null and paired input null
    And the type has no port families
    And the type is referenced by no field

  Scenario: A field carries its attribute group, and an output the input it sits after
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Generator" at "generators" whose output "p_nom_opt" sits after its input "p_nom" in group "capacity"
    When component type "generators" of framework "stub-fw" is read
    Then the API answers 200
    And field "p_nom" has group "capacity" and paired input null
    And field "p_nom_opt" has group "capacity" and paired input "p_nom"

  Scenario Outline: A component type ranks the fields a grid shows by default
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And its ranked inputs are, in rank order, <inputs>
    And its ranked outputs are, in rank order, <outputs>

    Examples:
      | url_token          | inputs                                                                                                      | outputs                     |
      | generators         | bus, carrier, p_nom, p_nom_extendable, p_nom_max, capital_cost, marginal_cost, marginal_cost_quadratic, efficiency, p_max_pu, p_min_pu | p, p_nom_opt |
      | lines              | bus0, bus1, type, length, x, r, s_nom, s_nom_extendable, s_nom_max, capital_cost, s_max_pu                  | p0, p1, s_nom_opt           |
      | global_constraints | type, carrier_attribute, sense, constant, bus                                                               | mu                          |
      | carriers           | co2_emissions, nice_name, color                                                                             | none                        |

  Scenario Outline: A field a modeller seldom sets carries no default rank
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And field "<field>" has default rank null

    Examples:
      | url_token     | field       |
      | generators    | committable |
      | generators    | active      |
      | generators    | build_year  |
      | storage_units | inflow      |

  Scenario Outline: A Calliope component type ranks the inputs a modeller must look at
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "calliope" is read
    Then the API answers 200
    And its ranked inputs are, in rank order, <inputs>
    And its ranked outputs are, in rank order, none

    Examples:
      | url_token  | inputs                                                                                                                                                                              |
      | techs      | base_tech, carrier_in, carrier_out, link_from, link_to, flow_cap_max, storage_cap_max, lifetime, source_use_max, source_use_equals, sink_use_equals, flow_out_eff, cost_flow_cap, cost_storage_cap, cost_flow_out, cost_interest_rate|
      | tech_nodes | tech, node, flow_cap_max, storage_cap_max, lifetime, source_use_max, source_use_equals, sink_use_equals, flow_out_eff, cost_flow_cap, cost_storage_cap, cost_flow_out, cost_interest_rate      |
      | nodes      | latitude, longitude                                                                                                                                                                 |
      | globals    | mode, objective, ensure_feasibility                                                                                                                                                 |

  # A curve's x is the quantity its breakpoints measure, which is not always the capacity
  # that scales it: a Store's marginal cost varies against p_pu but is scaled by e_nom.
  Scenario Outline: A field that can hold a curve says what the curve varies against
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And field "<field>" has curve <curve>

    Examples:
      | url_token     | field         | curve                                                           |
      | generators    | marginal_cost | {"x": "p_pu", "scaled_by": "p_nom", "one_sign": false}          |
      | generators    | capital_cost  | {"x": "p_nom", "scaled_by": null, "one_sign": false}            |
      | generators    | efficiency    | {"x": "p_pu", "scaled_by": "p_nom", "one_sign": true}           |
      | generators    | p_max_pu      | null                                                            |
      | storage_units | marginal_cost | {"x": "p_dispatch_pu", "scaled_by": "p_nom", "one_sign": false} |
      | stores        | marginal_cost | {"x": "p_pu", "scaled_by": "e_nom", "one_sign": false}          |
      | processes     | rate1         | {"x": "p_pu", "scaled_by": "p_nom", "one_sign": true}           |
      | processes     | rate0         | {"x": "p_pu", "scaled_by": "p_nom", "one_sign": true}           |

  # A family grows a numbered field per port beyond its base: bus2, bus3 on a Link.
  Scenario Outline: A multi-port type lists the port families its fields grow from
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And the type's port families are the <component_type>'s
    And it has the <direction> port family "<family>" based on "<base>"

    Examples:
      | url_token | component_type | direction | family     | base       |
      | links     | Link           | input     | bus        | bus1       |
      | links     | Link           | input     | efficiency | efficiency |
      | links     | Link           | output    | p          | p1         |
      | processes | Process        | input     | rate       | rate1      |

  Scenario: A type whose fields grow no ports lists no port families
    Given a running API against an empty warehouse
    When component type "generators" of framework "pypsa" is read
    Then the API answers 200
    And the type has no port families

  # A family's pattern is how a client tells a member from any other name: PyPSA's
  # numbered ports and Calliope's bracketed dimensions are both members of a family.
  Scenario Outline: A component type lists its families with their patterns
    Given a running API against an empty warehouse
    When a client gets the <framework> <type> component type
    Then its families include "<family>" with a pattern that fully matches "<member>"
    And the pattern does not match "<non member>"

    Examples:
      | framework | type | family        | member                        | non member     |
      | calliope  | Tech | cost_flow_cap | cost_flow_cap[costs=monetary] | cost_flow_capx |
      | pypsa     | Link | efficiency    | efficiency2                   | efficiency1    |

  # A person reads the members, not the pattern. PyPSA's start at the type's first extra
  # port; a Calliope output names the dimensions it is solved over, and an input any.
  Scenario Outline: A component type lists its families' members in a readable form
    Given a running API against an empty warehouse
    When a client gets the <framework> <type> component type
    Then its family "<family>" lists its members as "<members>"

    Examples:
      | framework | type     | family        | members                           |
      | pypsa     | Link     | bus           | bus2, bus3, …                     |
      | pypsa     | Process  | rate          | rate2, rate3, …                   |
      | calliope  | Tech     | flow_out      | flow_out[carriers=…, nodes=…]     |
      | calliope  | TechNode | flow_out      | flow_out[carriers=…]              |
      | calliope  | Tech     | cost_flow_cap | cost_flow_cap[dimension=label, …] |

  Scenario: A family whose framework gives no members reads as its name and an ellipsis
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a port family "port" based on "v_nom"
    When component type "buses" of framework "stub-fw" is read
    Then its family "port" lists its members as "port…"

  Scenario: A component type read moves its ETag when only a family's members change
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a port family "port" based on "v_nom"
    When component type "buses" of framework "stub-fw" is read
    And the stub framework's port family "port" lists its members as "port2, port3, …"
    And component type "buses" of framework "stub-fw" is read again with the strong ETag it was served
    Then the API answers 200
    And the ETag is not the one the first read was served

  Scenario: A Calliope component body with a bracketed attribute conforms to the contract
    Given a Calliope Tech holding "cost_flow_cap[costs=monetary]"
    When the component and its type's description are read over HTTP
    Then both responses validate against contracts/openapi/core-api.yaml, including the required PortFamily pattern

  # A reference's value is the name of a component of the target type. Required: PyPSA
  # refuses a solve when that component is absent. Advisory: it only warns. A line's type
  # may instead name a standard type from the framework's shipped catalogue.
  Scenario Outline: A field that names another component says which type it names
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And field "<field>" has references <references>

    Examples:
      | url_token          | field             | references                                                                                                                                                  |
      | generators         | bus               | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": false}         |
      | lines              | bus0              | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": false}         |
      | links              | bus1              | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": false}         |
      | global_constraints | bus               | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "advisory", "also_catalogue": false}         |
      | generators         | carrier           | {"kind": "component", "component_types": ["Carrier"], "type_from_field": null, "component_type": null, "strength": "advisory", "also_catalogue": false}     |
      | lines              | type              | {"kind": "component", "component_types": ["LineType"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": true}     |
      | transformers       | type              | {"kind": "component", "component_types": ["TransformerType"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": true} |
      | shapes             | idx               | {"kind": "component", "component_types": [], "type_from_field": "component", "component_type": null, "strength": "advisory", "also_catalogue": false}      |
      | global_constraints | carrier_attribute | {"kind": "attribute", "component_types": [], "type_from_field": null, "component_type": "Carrier", "strength": null, "also_catalogue": false}               |
      | generators         | p_nom             | null                                                                                                                                                        |
      | generators         | type              | null                                                                                                                                                        |

  # A capacity with an `_extendable` switch is always a variable in a constraint, even
  # when a component fixes it.
  Scenario Outline: A field says whether an expression reads it as an input, a variable or a result
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "<framework>" is read
    Then the API answers 200
    And field "<field>" has kind "<kind>"

    Examples:
      | framework | url_token  | field                      | kind     |
      | pypsa     | generators | p_nom                      | variable |
      | pypsa     | generators | p                          | variable |
      | pypsa     | generators | p_max_pu                   | input    |
      | pypsa     | generators | carrier                    | input    |
      | pypsa     | generators | p_nom_opt                  | result   |
      | pypsa     | generators | mu_upper                   | result   |
      | pypsa     | buses      | marginal_price             | result   |
      | pypsa     | lines      | s_nom                      | variable |
      | pypsa     | lines      | p0                         | variable |
      | pypsa     | lines      | s_nom_opt                  | result   |
      | pypsa     | links      | p1                         | variable |
      | pypsa     | stores     | e                          | variable |
      | pypsa     | loads      | p_set                      | input    |
      | pypsa     | loads      | p                          | result   |
      | calliope  | tech_nodes | flow_cap                   | variable |
      | calliope  | tech_nodes | flow_cap_max               | input    |
      | calliope  | tech_nodes | node                       | input    |
      | calliope  | tech_nodes | cost_investment_annualised | result   |
      | calliope  | techs      | capacity_factor            | result   |
      | calliope  | globals    | objective                  | input    |

  # Every member of the bus family, bus2 and on, names a bus as bus1 does.
  Scenario Outline: A port family that names another component says which type it names
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And port family "<family>" has references <references>

    Examples:
      | url_token | family     | references                                                                                                                                          |
      | links     | bus        | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": false} |
      | processes | bus        | {"kind": "component", "component_types": ["Bus"], "type_from_field": null, "component_type": null, "strength": "required", "also_catalogue": false} |
      | links     | efficiency | null                                                                                                                                                |
      | links     | p          | null                                                                                                                                                |

  Scenario Outline: A component type lists the fields that name it
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And the type is referenced by <referrers>

    Examples:
      | url_token  | referrers                                                                                          |
      | buses      | "Generator.bus", "Line.bus0", "Line.bus1", "Link.bus0", "Link.bus1", "GlobalConstraint.bus"        |
      | carriers   | "Bus.carrier", "Generator.carrier", "Line.carrier", "Link.carrier", "Load.carrier", "Store.carrier" |
      | line_types | "Line.type"                                                                                        |

  # Link's bus2, bus3 and on, and Process's, each name a bus, as bus1 does.
  Scenario: A port family whose members name the type is listed among its referrers
    Given a running API against an empty warehouse
    When component type "buses" of framework "pypsa" is read
    Then the API answers 200
    And the type is referenced by the "bus" port family of "Link" and "Process"

  Scenario: A port family among a type's referrers carries the family's pattern
    Given a running API against an empty warehouse
    When component type "buses" of framework "pypsa" is read
    Then the API answers 200
    And the "bus" port family of "Link" is listed among the referrers with its pattern
    And the referrer "Generator.bus" carries no pattern

  # A Shape's idx names a component of whichever type its own component field holds, so
  # it can name a component of any type.
  Scenario Outline: A Shape's idx is listed among the referrers of every type
    Given a running API against an empty warehouse
    When component type "<url_token>" of framework "pypsa" is read
    Then the API answers 200
    And the type is referenced by "Shape.idx"

    Examples:
      | url_token |
      | buses     |
      | lines     |

  Scenario: A type's referrers are listed by url token, then in declared order
    Given a running API against an empty warehouse
    When component type "buses" of framework "pypsa" is read
    Then the API answers 200
    And the type's referrers are in url token order, then in declared order

  Scenario: A type's referrers are in url token order whatever order the framework declares them in
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring "Load" at "loads", then "Generator" at "generators", each naming a "Bus" at "buses"
    When component type "buses" of framework "stub-fw" is read
    Then the API answers 200
    And the type's referrers are exactly "Generator.bus", "Load.bus"

  # carrier_attribute names one of a Carrier's attributes, not a Carrier.
  Scenario: A field naming an attribute is not a referrer
    Given a running API against an empty warehouse
    When component type "carriers" of framework "pypsa" is read
    Then the API answers 200
    And the type is not referenced by "GlobalConstraint.carrier_attribute"

  Scenario: A type no field names is referenced by a Shape's idx alone
    Given a running API against an empty warehouse
    When component type "generators" of framework "pypsa" is read
    Then the API answers 200
    And the type's referrers are exactly "Shape.idx"

  Scenario Outline: A component type the framework does not declare is not found
    Given a running API against an empty warehouse
    When component type "<segment>" of framework "pypsa" is read
    Then the API answers 404
    And the problem is a "component-type-not-found"

    Examples:
      | segment   |
      | widgets   |
      | Generator |

  Scenario Outline: The component types of a framework this deployment lacks are not found
    Given a running API against an empty warehouse
    When <read> of framework "genx" is read
    Then the API answers 404
    And the problem is a "framework-not-found"

    Examples:
      | read                                 |
      | the component type list              |
      | component type "generators"          |
      | the standard types of "line_types"   |

  Scenario Outline: <read> is served with its framework's revision as the ETag
    Given a running API against an empty warehouse
    When <read> of framework "pypsa" is read
    Then the API answers 200
    And the ETag is framework "pypsa"'s revision, quoted
    And the response must be revalidated before it is reused
    When <read> of framework "pypsa" is read again with the strong ETag it was served
    Then the API answers 304
    And the response carries no body

    Examples:
      | read                                 |
      | the standard types of "line_types"   |

  Scenario Outline: <read> is revalidated by the ETag it was served, and not by the framework's revision it was served under before descriptions were opt-in
    Given a running API against an empty warehouse
    When <read> of framework "pypsa" is read
    Then the API answers 200
    And the ETag is not framework "pypsa"'s revision, quoted
    And the response must be revalidated before it is reused
    When <read> of framework "pypsa" is read again with the strong ETag it was served
    Then the API answers 304
    When <read> of framework "pypsa" is read with the framework's revision as its ETag
    Then the API answers 200

    Examples:
      | read                        |
      | the component type list     |
      | component type "generators" |

  Scenario Outline: <read> moves its ETag when a framework's fields change
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a field "v_nom"
    When <read> of framework "stub-fw" is read
    And the stub framework's field "v_nom" is described differently
    And <read> of framework "stub-fw" is read again with the strong ETag it was served
    Then the API answers 200
    And the ETag is not the one the first read was served

    Examples:
      | read                             |
      | the component type list          |
      | component type "buses"           |
      | the standard types of "buses"    |

  Scenario Outline: <read> moves its ETag when a framework's standard types change
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a field "v_nom"
    When <read> of framework "stub-fw" is read
    And the stub framework ships a standard type "shipped" for "Bus"
    And <read> of framework "stub-fw" is read again with the strong ETag it was served
    Then the API answers 200
    And the ETag is not the one the first read was served

    Examples:
      | read                             |
      | the component type list          |
      | component type "buses"           |
      | the standard types of "buses"    |

  Scenario Outline: The standard types a framework ships for <read> are listed by name
    Given a running API against an empty warehouse
    When the standard types of "<read>" of framework "pypsa" are read
    Then the API answers 200
    And the standard types listed are the "<read>" the framework ships, by name

    Examples:
      | read              |
      | line_types        |
      | transformer_types |

  Scenario: A standard type is listed with the values the framework ships for it
    Given a running API against an empty warehouse
    When the standard types of "line_types" of framework "pypsa" are read
    Then the API answers 200
    And standard type "149-AL1/24-ST1A 10.0" has "r_per_length" 0.194, "f_nom" 50 and "mounting" "ol"

  Scenario: A component type the framework ships no standard types for lists none
    Given a running API against an empty warehouse
    When the standard types of "generators" of framework "pypsa" are read
    Then the API answers 200
    And no standard types are listed

  Scenario: The standard types of a component type the framework does not declare are not found
    Given a running API against an empty warehouse
    When the standard types of "widgets" of framework "pypsa" are read
    Then the API answers 404
    And the problem is a "component-type-not-found"

  Scenario: The old component-type catalogue is gone
    Given a running API against an empty warehouse
    When GET /api/component-types is requested
    Then the API answers 404
    And the problem is a "not-found"
