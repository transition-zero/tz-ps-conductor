Feature: Derived values over weighted snapshots

  Scenario: A capacity factor counts the hours each snapshot stands for
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the capacity factor of generator "wind" is PyPSA's for the "three-hourly expansion" network

  Scenario: Curtailment is in energy, not power
    Given a project with the "three-hourly CO2 limit" network
    When the modeller solves the network
    Then the derived value "sum(curtailment)" of generator "wind" is PyPSA's for the "three-hourly CO2 limit" network

  Scenario: A sum over time of a measure weights it once
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(supply)" of generator "wind" is the total supply of generator "wind"
