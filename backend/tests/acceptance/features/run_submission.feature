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

  Scenario: A run names the network and the version it solved
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run names the network at the version it held when the run was submitted

  Scenario: A run submitted with no method solves with the framework's default method
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run solves with method "optimize"

  Scenario: A run keeps the method it was submitted with
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with method "optimize"
    Then the run solves with method "optimize"

  Scenario: A method the network's framework does not declare is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with method "plan"
    Then the run is refused because the framework has no such method

  Scenario: A run of a project that does not exist is refused
    When the modeller submits a run of network "baseline" of project "ghost"
    Then the run is refused because the project does not exist

  Scenario: A run of a network the project does not hold is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run of network "absent"
    Then the run is refused because the network does not exist

  Scenario: The results of a run still solving are refused
    Given a project with the "single-snapshot dispatch" network
    And the solver keeps solving until the run is cancelled
    When the modeller submits a run
    Then the results of the run are refused because the run has not succeeded
    When the modeller cancels the run
    Then the run is cancelled

  Scenario: The results of a run that failed are refused
    Given a project with the "single-snapshot dispatch" network
    And the network's load "demand" demands 300
    When the modeller submits a run
    Then the run fails because the network is infeasible
    And the results of the run are refused because the run has not succeeded
