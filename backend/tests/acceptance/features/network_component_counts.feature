Feature: Counting a network's components
  A network counts its components by type, read alone and in its project's listing, so the
  modeller sees what it holds without reading a component.

  Scenario: A network counts its components by type
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds bus "zone_2"
    And the network holds generator "gas" on bus "zone_1"
    Then network "baseline" counts 2 buses and 1 generator
    And the project lists network "baseline" counting 2 buses and 1 generator

  Scenario: A network that holds no component counts none
    Given a project with an empty network
    Then network "baseline" counts no components
