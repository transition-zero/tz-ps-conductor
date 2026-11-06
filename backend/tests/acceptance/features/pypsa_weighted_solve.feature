Feature: A PyPSA solve counts the hours each snapshot stands for

  Scenario Outline: A solve over weighted snapshots gives PyPSA's objective
    Given a project with the "<template>" network
    When the modeller solves the network
    Then the run succeeds
    And the objective is PyPSA's objective for the "<template>" network

    Examples:
      | template               |
      | model energy           |
      | three-hourly expansion |
      | three-hourly CO2 limit |
      | unequal weightings     |

  Scenario: Maintenance lasts the hours it is given, not that many snapshots
    Given a project with the "three-hourly maintenance" network
    When the modeller solves the network
    Then the run succeeds
    And generator "coal" generates nothing in exactly 2 snapshots

  Scenario: A delayed link delivers after the hours of its delay
    Given a project with the "three-hourly pipeline" network
    When the modeller solves the network
    Then the run succeeds
    And link "pipeline" delivers what it takes in each snapshot 2 snapshots later

  Scenario: A bus price is per MWh, not per snapshot
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the run succeeds
    And the price at each bus in each snapshot is PyPSA's for the "unequal weightings" network

  Scenario: A solve with an objective weighting of 0 at any snapshot is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set the objective weighting to 3, 0, 3, 3
    When the modeller solves the network
    Then the solve is refused because the objective weighting is 0 at the 2nd snapshot

  Scenario: A generators weighting of 0 solves
    Given a project with the "three-hourly expansion" network
    And the modeller has set the generators weighting to 3, 0, 3, 3, 3, 3, 3, 3
    When the modeller solves the network
    Then the run succeeds
