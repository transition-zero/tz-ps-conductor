Feature: Values that may not vary over time on a component with extra ports
  A value on an extra port may vary over time because the value it grows from may. A value
  that is neither a port nor an attribute the framework declares may not vary over time.

  Scenario: A value that is neither a port nor declared may not vary over time
    Given a project with an empty network over 3 snapshots
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    And the network holds link "electrolyser" from bus "elec" to bus "h2" and bus "heat"
    When the modeller plans to set the marginal_cost2x of link "electrolyser" to 0.1, 0.2, 0.3
    And the modeller saves the planned edits as one change
    Then the edits are refused because the marginal_cost2x of link "electrolyser" cannot vary over time
    And the edits make no new version of the network
