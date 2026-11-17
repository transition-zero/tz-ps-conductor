Feature: Submitting a run
  A run the modeller submits solves the network, and the modeller reads the dispatch
  the solver reported once the run ends.

  Scenario: A run reports the dispatch the solver reported
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the solver reports generator "gas" at 7
    When the modeller submits a run
    Then the run succeeds
    And generator "gas" is dispatched at 7

  Scenario: A run is solved for the demand the network holds
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30
    When the modeller submits a run
    Then the run succeeds
    And generator "gas" is dispatched at 30

  Scenario: A run cancelled while it solves ends cancelled
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    And the modeller cancels the run
    Then the run is cancelled
