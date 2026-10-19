# Bound to tests/steps/commitment_cost_series.py and run by tests/test_features.py.
#
# The commitment network is one bus "zone_1" over the three timesteps "t0", "t1" and "t2",
# with a load "demand" whose p_set is 0, 100 and 0 MW, and a committable generator "gas"
# of 100 MW with a p_min_pu of 1.0, a marginal_cost of 0 and an up_time_before of 0. "gas"
# produces exactly 100 MW whenever it is on, so the schedule is forced whatever the costs:
# off at t0, on at t1 and off at t2. It starts up in t1 and shuts down in t2, and nothing
# else switches. An up_time_before of 0 means "gas" was off before t0, so no shut-down is
# charged there.

Feature: Start-up and shut-down cost series on a committable generator

  Scenario: Start-up and shut-down cost series on a Generator save and read back as written
    Given a running API against an empty warehouse
    And project "acme" holds the commitment network over timesteps "t0, t1, t2"
    When the series change {"generators": {"start_up_cost": {"gas": [100.0, 200.0, 400.0]}, "shut_down_cost": {"gas": [70.0, 30.0, 10.0]}}} is sent
    Then the API answers 200
    When the series of network "baseline" of "acme" are read
    Then the API answers 200
    And the read gives generator "gas" a start_up_cost of 100.0, 200.0 then 400.0
    And the read gives generator "gas" a shut_down_cost of 70.0, 30.0 then 10.0

  # Charged: 200 for the start-up at t1 and 10 for the shut-down at t2. Each pair of one
  # start-up cost and one shut-down cost sums to a different value, so the objective names
  # the two snapshots that were charged.
  Scenario: A Generator with start-up and shut-down cost series solves to the objective worked out by hand
    Given a running API against an empty warehouse
    And project "acme" holds the commitment network over timesteps "t0, t1, t2"
    And the series change {"generators": {"start_up_cost": {"gas": [100.0, 200.0, 400.0]}, "shut_down_cost": {"gas": [70.0, 30.0, 10.0]}}} was sent
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p of 0.0, 100.0 then 0.0
    And the objective is 210.0

  # The shut-down cost is unset, so its framework default of 0 applies at t2.
  Scenario: A constant start-up cost on a Generator still saves and solves
    Given a running API against an empty warehouse
    And project "acme" holds the commitment network over timesteps "t0, t1, t2", with a start_up_cost of 150.0 on generator "gas"
    Then the generator body for "gas" carries a start_up_cost of 150
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 150.0

  Scenario: A start-up cost series whose length is not the timestep count is refused
    Given a running API against an empty warehouse
    And project "acme" holds the commitment network over timesteps "t0, t1, t2"
    And the network's current version is remembered
    When the series change {"generators": {"start_up_cost": {"gas": [100.0, 200.0]}}} is sent
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Generator.gas.start_up_cost"
    And the refusal says "the series holds 2 value(s) and this network has 3 timestep(s)"
    And the network is still at the version that was remembered
