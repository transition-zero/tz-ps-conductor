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

  Scenario: PyPSA publishes each quantity a constraint may name, with its kind and filter keys
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "pypsa" is read
    Then the API answers 200
    And the vocabulary lists these quantities in this order
      | name                   | kind     | filter_keys                    |
      | Generator.p_nom        | capacity | name, carrier, bus             |
      | Line.s_nom             | capacity | name, carrier, bus, bus0, bus1 |
      | Link.p_nom             | capacity | name, carrier, bus, bus0, bus1 |
      | Process.p_nom          | capacity | name, carrier, bus, bus0, bus1 |
      | StorageUnit.p_nom      | capacity | name, carrier, bus             |
      | Store.e_nom            | capacity | name, carrier, bus             |
      | Transformer.s_nom      | capacity | name, bus, bus0, bus1          |
      | Generator.p            | dispatch | name, carrier, bus             |
      | Link.p0                | dispatch | name, carrier, bus, bus0, bus1 |
      | Link.p1                | dispatch | name, carrier, bus, bus0, bus1 |
      | StorageUnit.p_dispatch | dispatch | name, carrier, bus             |
      | Load.p_set             | input    | name, carrier, bus             |
    And the vocabulary's filter keys are "name, carrier, bus, bus0, bus1"

  Scenario: Calliope publishes its variables on TechNode and Tech, with their kind and filter keys
    Given a running API against an empty warehouse
    When the constraint vocabulary of framework "calliope" is read
    Then the API answers 200
    And the vocabulary lists these quantities in this order
      | name                 | kind       | filter_keys            |
      | TechNode.flow_cap    | investment | nodes, techs, carriers |
      | TechNode.storage_cap | investment | nodes, techs           |
      | TechNode.flow_out    | dispatch   | nodes, techs, carriers |
      | TechNode.flow_in     | dispatch   | nodes, techs, carriers |
      | Tech.flow_cap        | investment | nodes, techs, carriers |
      | Tech.storage_cap     | investment | nodes, techs           |
      | Tech.flow_out        | dispatch   | nodes, techs, carriers |
      | Tech.flow_in         | dispatch   | nodes, techs, carriers |
    And the vocabulary's filter keys are "nodes, techs, carriers"

  Scenario: A framework that takes no custom constraints publishes an empty vocabulary
    Given a running API against an empty warehouse
    And a stub framework "plain-fw" that takes no constraints is installed
    When the constraint vocabulary of framework "plain-fw" is read
    Then the API answers 200
    And the vocabulary lists no quantities and no filter keys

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
