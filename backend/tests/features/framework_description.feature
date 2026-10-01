# Bound to tests/steps/framework_description.py and run by tests/test_features.py. The
# running API and the status and problem steps are api_lifecycle's.

Feature: Describing the installed frameworks over HTTP

  Scenario: The installed frameworks are listed with their versions
    Given a running API against an empty warehouse
    When the frameworks are listed
    Then the API answers 200
    And the listing holds framework "PyPSA" at version "1.3.0"
    And every listed framework carries a sha256 revision and a count of its component types

  Scenario Outline: A framework is read under any casing, and named in its declared spelling
    Given a running API against an empty warehouse
    When framework "<segment>" is read
    Then the API answers 200
    And the framework body names "PyPSA" at version "1.3.0"

    Examples:
      | segment |
      | pypsa   |
      | PYPSA   |
      | PyPSA   |

  Scenario: A framework this deployment lacks is refused
    Given a running API against an empty warehouse
    When framework "calliope" is read
    Then the API answers 422
    And the problem is a "unknown-framework"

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
    And the framework body names "PyPSA" at version "1.3.0"

  Scenario: The listing revalidated with the ETag it was served answers 304
    Given a running API against an empty warehouse
    When the frameworks are listed
    Then the response must be revalidated before it is reused
    When the frameworks are listed again with the strong ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served

  Scenario: A framework's component types are listed in url token order
    Given a running API against an empty warehouse
    When the component type list of framework "pypsa" is read
    Then the API answers 200
    And the listing holds 15 component types, in url token order
    And each listed type carries its spellings, description and field count

  Scenario: A component type is described with the facts its parameter types hold
    Given a running API against an empty warehouse
    When component type "generators" of framework "pypsa" is read
    Then the API answers 200
    And the body describes "Generator" at url token "generators"
    And its fields are the Generator's parameter types, in declared order
    And no field's description carries its unit
    And no field carries a reference yet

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

  Scenario: A field whose framework states no unit, default, requirement or curve carries nulls
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a field "v_nom"
    When component type "buses" of framework "stub-fw" is read
    Then the API answers 200
    And field "v_nom" has unit null, default null and required null
    And field "v_nom" has curve null
    And the type has no port families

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

  Scenario Outline: A component type the framework does not declare is refused
    Given a running API against an empty warehouse
    When component type "<segment>" of framework "pypsa" is read
    Then the API answers 422
    And the problem is a "unknown-component-type"

    Examples:
      | segment   |
      | widgets   |
      | Generator |

  Scenario Outline: The component types of a framework this deployment lacks are refused
    Given a running API against an empty warehouse
    When <read> of framework "calliope" is read
    Then the API answers 422
    And the problem is a "unknown-framework"

    Examples:
      | read                           |
      | the component type list        |
      | component type "generators"    |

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
      | read                           |
      | the component type list        |
      | component type "generators"    |

  Scenario Outline: <read> moves its ETag when a framework's fields change
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Bus" at "buses" with a field "v_nom"
    When <read> of framework "stub-fw" is read
    And the stub framework's field "v_nom" is described differently
    And <read> of framework "stub-fw" is read again with the strong ETag it was served
    Then the API answers 200
    And the ETag is not the one the first read was served

    Examples:
      | read                      |
      | the component type list   |
      | component type "buses"    |

  Scenario: The old component-type catalogue is gone
    Given a running API against an empty warehouse
    When GET /api/component-types is requested
    Then the API answers 404
    And the problem is a "not-found"
