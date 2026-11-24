Feature: What a component must be given
  A component must be given each attribute that the framework requires and fills nothing
  for. An attribute the framework fills itself, such as the model of a transformer, may be
  left out. An attribute nobody sets holds no value: the framework's default says what a
  solve will use, and is not saved as if the modeller had written it.

  Scenario: A transformer given only its two buses is added, and holds nothing more
    Given a project with an empty network
    And the network holds bus "a"
    And the network holds bus "b"
    When the modeller adds transformer "t1" from bus "a" to bus "b"
    Then the network holds transformer "t1"
    And transformer "t1" holds nothing of its own but bus0 and bus1

  Scenario: A transformer given only one of its buses is not added
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller adds transformer "t2" from bus "a" alone
    Then the addition is refused because transformer "t2" lacks a bus1
    And the network holds no transformer "t2"

  Scenario: A generator added without a nominal power holds none
    Given a project with an empty network
    And the network holds bus "a"
    When the modeller adds generator "g1" on bus "a"
    Then generator "g1" holds no p_nom of its own
