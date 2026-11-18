Feature: Components with more ports than the framework lists
  PyPSA lets a link or a process grow extra ports, bus2, efficiency2 and so on, in each
  network. Sector-coupling models need them: power-to-gas, combined heat and power, an
  electrolyser that recovers waste heat. A port is numbered from 2 upwards and need not
  follow the port before it. A value on a port may vary over time exactly when the value it
  grows from may. A name that is not a port is still refused.

  Scenario: An electrolyser that recovers waste heat is added
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller adds link "electrolyser" from bus "elec" to bus "h2" and bus "heat", with an efficiency2 of 0.2
    Then link "electrolyser" is connected to bus "heat" through bus2
    And link "electrolyser" has an efficiency2 of 0.2

  Scenario: A process that takes gas to electricity and heat is added
    Given a project with an empty network
    And the network holds bus "gas"
    And the network holds bus "elec"
    And the network holds bus "heat"
    When the modeller adds process "chp" from bus "gas" to bus "elec" and bus "heat", with a rate2 of 0.45
    Then process "chp" is connected to bus "heat" through bus2
    And process "chp" has a rate2 of 0.45

  Scenario: A value on an extra port may vary over time
    Given a project with an empty network over 3 snapshots
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller plans to add link "electrolyser" from bus "elec" to bus "h2" and bus "heat"
    And the modeller plans to set the efficiency2 of link "electrolyser" to 0.1, 0.2, 0.3
    And the modeller saves the planned edits as one change
    Then the efficiency2 series of link "electrolyser" is 0.1, 0.2, 0.3

  Scenario: A mistyped attribute is refused
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller adds link "candidate" from bus "elec" to bus "h2", with bus "heat" at its p_nomm
    Then the addition is refused because link "candidate" has no attribute p_nomm

  Scenario Outline: A port named <port> is accepted
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller adds link "candidate" from bus "elec" to bus "h2", with bus "heat" at its <port>
    Then link "candidate" is connected to bus "heat" through <port>

    Examples:
      | port    |
      | bus2    |
      | bus9    |
      | bus1000 |

  Scenario Outline: A name that is not a port, <port>, is refused
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller adds link "candidate" from bus "elec" to bus "h2", with bus "heat" at its <port>
    Then the addition is refused because link "candidate" has no attribute <port>

    Examples:
      | port  |
      | bus02 |
      | bus1x |
      | bus   |

  Scenario: Ports need not follow one another
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    When the modeller adds link "candidate" from bus "elec" to bus "h2", with bus "heat" at its bus5
    Then link "candidate" is connected to bus "heat" through bus5

  Scenario: A port may be declared without a bus
    Given a project with an empty network
    And the network holds bus "elec"
    And the network holds bus "h2"
    When the modeller adds link "spare" from bus "elec" to bus "h2", with no bus at its bus2
    Then link "spare" is connected to no bus through bus2

  Scenario: A value on an extra port of a link the network holds may vary over time
    Given a project with an empty network over 3 snapshots
    And the network holds bus "elec"
    And the network holds bus "h2"
    And the network holds bus "heat"
    And the network holds link "electrolyser" from bus "elec" to bus "h2" and bus "heat"
    When the modeller plans to set the efficiency2 of link "electrolyser" to 0.1, 0.2, 0.3
    And the modeller saves the planned edits as one change
    Then the efficiency2 series of link "electrolyser" is 0.1, 0.2, 0.3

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

  Scenario: A value on an extra port of a process may vary over time
    Given a project with an empty network over 3 snapshots
    And the network holds bus "gas"
    And the network holds bus "elec"
    And the network holds bus "heat"
    When the modeller plans to add process "chp" from bus "gas" to bus "elec" and bus "heat"
    And the modeller plans to set the rate2 of process "chp" to 0.1, 0.2, 0.3
    And the modeller saves the planned edits as one change
    Then the rate2 series of process "chp" is 0.1, 0.2, 0.3
