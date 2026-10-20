# Bound to tests/steps/pypsa_start_up_costs.py, with wordings from api_lifecycle.py and
# series_items.py, and run by tests/test_features.py.
#
# One bus carries a load of [0, 30, 0] MW over t0, t1 and t2, served by one committable
# generator of 100 MW that must run at 10 MW or more whenever it is on and starts off. The
# load is below that at t0 and t2, so the schedule is forced to off, on, off: one start-up
# at t1 and one shut-down at t2. Dispatch costs 30 MW * 50 = 1500; the start-up at t1 is
# 100 and the shut-down at t2 is 400, so the objective is 2000.

Feature: Start-up and shut-down costs that change per timestep

  Scenario: A generator's start-up and shut-down cost series are saved, read back and solved
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "t0, t1, t2"
    And the committable components are added to "acme"/"baseline"
    Then every component was created
    When the series item "loads/p_set/demand" is put as [0.0, 30.0, 0.0]
    Then the API answers 200
    When the series item "generators/start_up_cost/gas" is put as [5.0, 100.0, 7.0]
    Then the API answers 200
    When the series item "generators/shut_down_cost/gas" is put as [11.0, 13.0, 400.0]
    Then the API answers 200
    When the series item "generators/start_up_cost/gas" is read
    Then the API answers 200
    And the item holds [5.0, 100.0, 7.0] over ["t0", "t1", "t2"]
    When the series item "generators/shut_down_cost/gas" is read
    Then the API answers 200
    And the item holds [11.0, 13.0, 400.0] over ["t0", "t1", "t2"]
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 2000.0
    And generator "gas" reports a p of 0.0 then 30.0 then 0.0
