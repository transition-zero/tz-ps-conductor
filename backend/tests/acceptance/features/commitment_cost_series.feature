Feature: Start-up and shut-down costs that vary over time
  The modeller gives a committable generator a start-up and a shut-down cost at each
  snapshot, and the solve charges each at the snapshot where the generator starts or stops.

  The "commitment" network is one bus over three snapshots, a load "demand" of 0, 100 then
  0, and a committable generator "gas" of 100 that runs at full output whenever it is on.
  So "gas" starts up at the second snapshot and shuts down at the third, whatever its costs.

  Scenario: Start-up and shut-down cost series read back as set
    Given a project with the "commitment" network
    When the modeller changes the series, setting the start_up_cost of generator "gas" to 100, 200, 400 and the shut_down_cost of generator "gas" to 70, 30, 10
    Then the start_up_cost series of generator "gas" is 100, 200, 400
    And the shut_down_cost series of generator "gas" is 70, 30, 10

  # Charged: 200 for the start-up at the second snapshot and 10 for the shut-down at the
  # third. Each pair of one start-up and one shut-down cost sums to a different value, so
  # the objective names the two snapshots that were charged.
  Scenario: A solve charges the start-up and shut-down costs of the snapshots where they happen
    Given a project with the "commitment" network
    And the modeller has changed the series, setting the start_up_cost of generator "gas" to 100, 200, 400 and the shut_down_cost of generator "gas" to 70, 30, 10
    When the modeller solves the network
    Then the run succeeds
    And generator "gas" produces 0, 100, 0
    And the objective is 210

  # The shut-down cost is unset, so its default of 0 applies at the third snapshot.
  Scenario: A single start-up cost still solves
    Given a project with the "commitment" network
    And the network's generator "gas" has a start_up_cost of 150
    Then generator "gas" has a start_up_cost of 150
    When the modeller solves the network
    Then the run succeeds
    And the objective is 150

  Scenario: A start-up cost series too short for the snapshots is refused
    Given a project with the "commitment" network
    When the modeller changes the series, setting the start_up_cost of generator "gas" to 100, 200
    Then the change is refused for the start_up_cost of generator "gas", because it holds 2 values for 3 snapshots
