Feature: What a custom constraint may name
  A framework says whether its networks take custom constraints, and publishes the
  quantities a constraint may name, so that a client can offer them as the modeller types.
  Each quantity is a variable the solve chooses, or an input that may vary over time, with
  the keys that filter its components. A result is never named. The framework also
  publishes the keys a run's measures may be grouped and filtered by.

  Scenario: PyPSA networks take custom constraints
    Then the PyPSA framework takes custom constraints

  # A capacity with an `_extendable` switch is a variable even where a component fixes it.
  # An input is named only where it may vary over time; a result never is.
  Scenario: PyPSA publishes each variable and each input that may vary over time, with its kind and filter keys
    Then the PyPSA constraint vocabulary includes these quantities
      | name                        | kind     | filter keys                    |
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
    And the PyPSA constraint vocabulary names none of Generator.p_nom_opt, Generator.mu_upper, Bus.marginal_price, Line.s_nom_opt, Generator.capital_cost, Generator.carrier and Generator.p_nom_extendable
    And the PyPSA constraint vocabulary lists the quantities of Bus, Generator, Line, Link, Load, Process, StorageUnit, Store and Transformer in that order, each type's variables before its inputs
    And the PyPSA constraint vocabulary filters by name, carrier, bus, bus0 and bus1
    And the PyPSA measures group by carrier, bus, bus0 and bus1

  # No run value holds a carrier yet, so Calliope's measures take no `carriers` key.
  @calliope
  Scenario: Calliope publishes its variables on TechNode and Tech, with their kind and filter keys
    Then the Calliope constraint vocabulary lists these quantities in this order
      | name                 | kind     | filter keys                  |
      | TechNode.flow_cap    | variable | name, nodes, techs, carriers |
      | TechNode.storage_cap | variable | name, nodes, techs           |
      | TechNode.flow_out    | variable | name, nodes, techs, carriers |
      | TechNode.flow_in     | variable | name, nodes, techs, carriers |
      | Tech.flow_cap        | variable | name, nodes, techs, carriers |
      | Tech.flow_out        | variable | name, nodes, techs, carriers |
      | Tech.flow_in         | variable | name, nodes, techs, carriers |
    And the Calliope constraint vocabulary filters by name, nodes, techs and carriers
    And the Calliope measures group by nodes and techs

  Scenario: The constraint vocabulary of a framework this deployment lacks is refused as not installed
    Then the constraint vocabulary of framework "genx" is refused as not installed
