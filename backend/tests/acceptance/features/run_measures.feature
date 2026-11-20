Feature: The measures a run computed
  A run's measure adds up the value of each component into the groups the modeller
  names, such as by carrier or by bus, over the whole run or in each snapshot.

  The "two-bus" network holds generators "wind_north" of 20 MW and the cheaper
  "gas_north" at bus "north", the dearer "gas_south" at bus "south", a load at each bus,
  and link "north_south" from bus "north" to bus "south". Over its two snapshots the wind
  supplies 40 and the gas at north 40, 20 of which the link carries to bus "south".

  Scenario: A measure is summed over the components of each carrier and bus
    Given a project with the "two-bus" network
    When the modeller solves the network
    Then the run's supply of the generators by carrier and bus is
      | carrier | bus   | supply |
      | gas     | north | 40     |
      | gas     | south | 0      |
      | wind    | north | 40     |

  Scenario: A measure narrowed to one carrier holds only that carrier's components
    Given a project with the "two-bus" network
    When the modeller solves the network
    Then the run's supply of carrier "gas" by bus is
      | bus   | supply |
      | north | 40     |
      | south | 0      |

  Scenario: A link supplies the bus it delivers into, and withdraws from the bus it draws on
    Given a project with the "two-bus" network
    When the modeller solves the network
    Then the run's supply of the links by bus is
      | bus   | supply |
      | north | 0      |
      | south | 20     |
    And the run's withdrawal of the links by bus is
      | bus   | withdrawal |
      | north | 20         |
      | south | 0          |

  Scenario: A measure over time holds each group's value in each snapshot
    Given a project with the "two-bus" network
    When the modeller solves the network
    Then the run's supply of the generators by carrier in each snapshot is
      | carrier | supply |
      | gas     | 20, 20 |
      | wind    | 20, 20 |

  Scenario: A capacity holds one value for the whole run and none in each snapshot
    Given a project with the "two-bus" network
    When the modeller solves the network
    Then the run's installed_capacity of the generators by carrier is
      | carrier | installed_capacity |
      | gas     | 200                |
      | wind    | 20                 |
    And the run's installed_capacity holds no value in each snapshot
