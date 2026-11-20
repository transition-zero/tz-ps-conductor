Feature: What an import of a network file warns of

  An import carries over what it can. A value the framework refuses, a row with no name
  or a constraint the network refuses is left out, and the import warns of it.

  Scenario: A file holding only valid values imports with no warnings
    Given a project
    And a network file holding only valid values
    When the modeller imports the file as network "iberia"
    Then the import warns of nothing
    And generator "g1" holds no p_max_pu of its own
    And generator "g1" has a p_nom of 50

  Scenario: A value the framework refuses is left unset and warned of
    Given a project
    And a network file holding text where generator "g0" takes a number
    When the modeller imports the file as network "iberia"
    Then the import warns only that it left out the value at "Generator.g0.p_nom", naming "'lots'" and "valid number"
    And generator "g0" holds no p_nom of its own
    And generator "g0" has a marginal_cost of 7
    And generator "g1" has a p_nom of 50

  Scenario: A series the framework refuses is left out and warned of
    Given a project
    And a network file holding text in the p_max_pu series of generator "g0"
    When the modeller imports the file as network "iberia"
    Then the import warns only that it left out the value at "Generator.g0.p_max_pu", naming "'a'" and "valid number"
    And the network holds no p_max_pu series for generator "g0"
    And the p_max_pu series of generator "g1" is 1, 0.5, 0.25

  Scenario: A row with no name is left out and warned of at its type
    Given a project
    And a network file holding a carrier with no name
    When the modeller imports the file as network "iberia"
    Then the import warns only of "co2_emissions" at "Carrier"
    And the network holds carrier "coal"

  Scenario: A component name with whitespace at its end imports without it and is warned of
    Given a project
    And a network file holding a generator whose name ends with whitespace
    When the modeller imports the file as network "iberia"
    Then the import warns only of "'g\xa0'" at "Generator.g"
    And the p_max_pu series of generator "g" is 1, 0.5, 0.25

  Scenario: A component whose name is another's once stripped is left out and warned of
    Given a project
    And a network file holding a generator whose name is another's once stripped
    When the modeller imports the file as network "iberia"
    Then the import warns only of "'g0\xa0' was not imported" at "Generator.g0"
    And generator "g0" has a p_nom of 100

  # PyPSA writes `n.meta["conductor"]["constraints"]` into the file as JSON, which is how a
  # PyPSA user carries constraints. A file from before the rename holds them under
  # `composer`, which the import reads when `conductor` is absent.
  Scenario: A file carrying constraints in its meta imports them
    Given a project
    And a network file carrying the constraints "cap" and "share" in its meta
    When the modeller imports the file as network "iberia"
    Then the import warns of nothing
    And the network holds the constraints "cap, share"
    And constraint "cap" reads "sum(Generator.p_nom) <= 200" described as "Fleet capacity"

  Scenario: A file carrying constraints under both meta keys imports those of the newer key
    Given a project
    And a network file carrying "cap" under the conductor key and "share" under the composer key
    When the modeller imports the file as network "iberia"
    Then the import warns of nothing
    And the network holds the constraints "cap"

  Scenario: A file with no constraints in its meta imports none
    Given a project
    And a network file holding only valid values
    When the modeller imports the file as network "iberia"
    Then the network holds no constraints

  Scenario: A constraint the network refuses is left out and warned of
    Given a project
    And a network file carrying the constraint "cap" and one naming a component type PyPSA lacks
    When the modeller imports the file as network "iberia"
    Then the import warns only of "PyPSA has no component type `Foo`" at "constraints.broken.expression"
    And the network holds the constraints "cap"

  Scenario Outline: Constraints the meta cannot hold are one warning, <case>
    Given a project
    And a network file whose <meta>
    When the modeller imports the file as network "iberia"
    Then the import warns only of "<message>" at "constraints"
    And the network holds no constraints

    Examples:
      | case                     | meta                                | message         |
      | not a list               | constraints are not a list          | must be a list  |
      | null                     | constraints are null                | must be a list  |
      | a composer not an object | composer value is not an object     | must be an object |

  Scenario: A constraint whose name another holds in any case is left out and warned of
    Given a project
    And a network file carrying the constraints "cap" and "CAP" in its meta
    When the modeller imports the file as network "iberia"
    Then the import warns only of "repeats the name `CAP`" at "constraints"
    And the network holds the constraints "cap"

  Scenario Outline: A meta that is not a JSON object is warned of, and the import goes on, <case>
    Given a project
    And a network file whose meta is <case>
    When the modeller imports the file as network "iberia"
    Then the import warns only of "<message>" at "meta"
    And the network holds no constraints

    Examples:
      | case        | message           |
      | not JSON    | not valid JSON    |
      | a JSON list | not a JSON object |
