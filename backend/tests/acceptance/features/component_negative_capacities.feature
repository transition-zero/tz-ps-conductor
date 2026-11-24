Feature: Capacities below zero
  A capacity, or a bound on one, may be set below zero, as PyPSA allows. The write is
  saved, and warns of each capacity it sets below zero, naming the value as saved.

  Scenario Outline: A <type> added with a <attribute> below zero is saved, with a warning
    Given a project with an empty network
    And the network holds bus "b"
    When the modeller adds <type> "x" on bus "b" with a <attribute> of -900
    Then the addition warns that the <attribute> of <type> "x" is -900.0, below zero
    And the network holds <type> "x"

    Examples:
      | type      | attribute |
      | generator | p_nom     |
      | generator | p_nom_min |
      | generator | p_nom_max |
      | generator | p_nom_set |
      | store     | e_nom     |
      | store     | e_nom_mod |

  Scenario: A carrier added with a max_growth below zero is saved, with a warning
    Given a project with an empty network
    When the modeller adds carrier "wind" with a max_growth of -900
    Then the addition warns that the max_growth of carrier "wind" is -900.0, below zero

  Scenario: A change to a capacity below zero is saved, with a warning
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a p_nom of -5
    Then the change warns that the p_nom of generator "gas" is -5.0, below zero
    And generator "gas" has a p_nom of -5

  Scenario: A capacity of zero is saved with no warning
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a p_nom of 0
    Then the change warns of nothing

  Scenario: A value below zero that is not a capacity is saved with no warning
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a marginal_cost of -5
    Then the change warns of nothing

  @http_only
  Scenario: A write that leaves a component alone does not warn of it again
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a p_nom of -5
    And the modeller adds carrier "wind"
    Then the addition warns of nothing

  Scenario: A change that only clears a value warns of a capacity it leaves below zero
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a p_nom of -5
    And the modeller changes generator "gas" to a marginal_cost of 3
    And the modeller clears the marginal_cost of generator "gas"
    Then the change warns that the p_nom of generator "gas" is -5.0, below zero

  Scenario: The warning names the value as saved, at full precision
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes generator "gas" to a p_nom of -900.0001
    Then the change warns that the p_nom of generator "gas" is -900.0001, below zero

  Scenario: A change of several edits warns of a component it adds with a capacity below zero
    Given a project with an empty network
    When the modeller plans to add bus "b"
    And the modeller plans to add generator "g" on bus "b" with a p_nom of -1
    And the modeller saves the planned edits as one change
    Then the edits warn that the p_nom of generator "g" is -1.0, below zero

  Scenario: A file holding a capacity below zero is imported, with a warning
    Given a project
    And a PyPSA file holding generator "gas" with a p_nom of -900
    When the modeller imports that file
    Then the import warns only that the p_nom of generator "gas" is -900.0, below zero
    And the imported generator "gas" has a p_nom of -900
