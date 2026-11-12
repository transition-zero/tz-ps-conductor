# Bound to tests/steps/constraint_vocabulary.py and run by tests/test_features.py. The
# running API, the framework read and the status and problem steps are api_lifecycle's
# and framework_description's.

Feature: Publishing what a custom constraint may name

  Scenario: A framework says whether its networks take custom constraints
    Given a running API against an empty warehouse
    When framework "pypsa" is read
    Then the API answers 200
    And the framework takes custom constraints

  Scenario: A framework that takes no custom constraints says so
    Given a running API against an empty warehouse
    And a stub framework "plain-fw" that takes no constraints is installed
    When framework "plain-fw" is read
    Then the API answers 200
    And the framework takes no custom constraints

  # A capacity with an `_extendable` switch is a variable even where a component fixes it.
  # An input is named only where it may vary over time; a result never is.
  Scenario: PyPSA publishes each variable and each input that may vary over time, with its kind and filter keys
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "pypsa" is read
    Then the API answers 200
    And the vocabulary includes these quantities
      | name                        | kind     | filter_keys                    |
      | Generator.p_nom             | variable | name, carrier, bus             |
      | Generator.p                 | variable | name, carrier, bus             |
      | Generator.p_max_pu          | input    | name, carrier, bus             |
      | Generator.marginal_cost     | input    | name, carrier, bus             |
      | Line.s_nom                  | variable | name, carrier, bus, bus0, bus1 |
      | Line.p0                     | variable | name, carrier, bus, bus0, bus1 |
      | Transformer.p1              | variable | name, bus, bus0, bus1          |
      | Link.p0                     | variable | name, carrier, bus, bus0, bus1 |
      | Link.p1                     | variable | name, carrier, bus, bus0, bus1 |
      | Load.p_set                  | input    | name, carrier, bus             |
      | StorageUnit.p_dispatch      | variable | name, carrier, bus             |
      | StorageUnit.state_of_charge | variable | name, carrier, bus             |
      | Store.e                     | variable | name, carrier, bus             |
      | Store.e_nom                 | variable | name, carrier, bus             |
    And the vocabulary lists none of "Generator.p_nom_opt, Generator.mu_upper, Bus.marginal_price, Line.s_nom_opt, Generator.capital_cost, Generator.carrier, Generator.p_nom_extendable"
    And the vocabulary lists each type's variables before its inputs, in the order the types are declared
    And the vocabulary's filter keys are "name, carrier, bus, bus0, bus1"
    And the vocabulary's measure keys are "carrier, bus, bus0, bus1"

  # No run value holds a carrier yet, so Calliope's measures take no `carriers` key.
  Scenario: Calliope publishes its variables on TechNode and Tech, with their kind and filter keys
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "calliope" is read
    Then the API answers 200
    And the vocabulary lists these quantities in this order
      | name                 | kind     | filter_keys                  |
      | TechNode.flow_cap    | variable | name, nodes, techs, carriers |
      | TechNode.storage_cap | variable | name, nodes, techs           |
      | TechNode.flow_out    | variable | name, nodes, techs, carriers |
      | TechNode.flow_in     | variable | name, nodes, techs, carriers |
      | Tech.flow_cap        | variable | name, nodes, techs, carriers |
      | Tech.flow_out        | variable | name, nodes, techs, carriers |
      | Tech.flow_in         | variable | name, nodes, techs, carriers |
    And the vocabulary's filter keys are "name, nodes, techs, carriers"
    And the vocabulary's measure keys are "nodes, techs"

  Scenario: A framework that takes no custom constraints publishes an empty vocabulary
    Given a running API against an empty warehouse
    And a stub framework "plain-fw" that takes no constraints is installed
    When the constraint vocabulary of framework "plain-fw" is read
    Then the API answers 200
    And the vocabulary lists no quantities and no keys

  Scenario: The vocabulary is revalidated before reuse, and answers 304 while current
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "pypsa" is read
    Then the response must be revalidated before it is reused
    When the constraint vocabulary of framework "pypsa" is read again with the ETag it was served
    Then the API answers 304
    And the response carries no body

  Scenario: The vocabulary of a framework this deployment lacks is not found
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "genx" is read
    Then the API answers 404
    And the problem is a "framework-not-found"
