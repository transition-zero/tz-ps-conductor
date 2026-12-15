# Bound to tests/steps/frameworks_methods.py and run by tests/test_features.py. The running
# API and the status and problem steps are api_lifecycle's, and the read of the solve
# options is solve_options'.

Feature: The methods a run of a network may take

  Scenario: PyPSA declares optimize, its default method, which writes results with an objective
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read
    Then the API answers 200
    And the methods are listed in this order
      | name                   |
      | optimize               |
      | pf                     |
      | fix_optimal_capacities |
      | fix_optimal_dispatch   |
    And method "optimize" is labelled "Optimize", needs "no_constraints_with_stochastic_scenarios", writes "results" and has an objective

  Scenario: PyPSA's fix methods need results and no stochastic scenarios, write inputs, have no objective, take no options and are not offered
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read asking for descriptions
    Then the API answers 200
    And method "fix_optimal_capacities" is labelled "Fix optimal capacities", needs "no_stochastic_scenarios" and "has_results", writes "inputs", has no objective and takes no options
    And method "fix_optimal_capacities" is described as "Each extendable capacity takes the optimum that run found, and stops being extendable, on a new version with no results."
    And method "fix_optimal_capacities" is not offered
    And method "fix_optimal_dispatch" is labelled "Fix optimal dispatch", needs "no_stochastic_scenarios" and "has_results", writes "inputs", has no objective and takes no options
    And method "fix_optimal_dispatch" is described as "Each set-point takes the dispatch that run found, on a new version with no results, ready for a power flow."
    And method "fix_optimal_dispatch" is not offered

  Scenario: PyPSA's optimize is offered with the fixes after the solve, which write inputs, and power flow is offered with none
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read
    Then the API answers 200
    And method "optimize" is offered, and its options that write inputs are fix_optimal_capacities and fix_optimal_dispatch, each a boolean defaulting to false under the group "after-solve" labelled "After the solve"
    And method "pf" is offered, and none of its options writes inputs

  Scenario: PyPSA's power flow needs no stochastic scenarios, writes results, has no objective and takes its own options
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read asking for descriptions
    Then the API answers 200
    And method "pf" is labelled "Power flow", needs "no_stochastic_scenarios", writes "results" and has no objective
    And method "pf" offers the options x_tol, use_seed, distribute_slack and slack_weights
    And method "pf" is described as "Finds the voltages and the flows that the set-points give, by a full AC power flow at each timestep, and writes them onto a new version. A timestep that does not converge is named in a warning."

  @calliope
  Scenario: Calliope declares plan, its default method, which writes results with an objective
    Given a running API against an empty warehouse
    When the methods of framework "calliope" are read
    Then the API answers 200
    And the methods are listed in this order
      | name                   |
      | plan                   |
      | fix_optimal_capacities |
      | operate                |
    And method "plan" is labelled "Plan", needs nothing, writes "results" and has an objective

  @calliope
  Scenario: Calliope's fix needs results, writes inputs and is not offered, and operate needs fixed capacities and no cyclic storage
    Given a running API against an empty warehouse
    When the methods of framework "calliope" are read asking for descriptions
    Then the API answers 200
    And method "fix_optimal_capacities" is labelled "Fix optimal capacities", needs "has_results", writes "inputs", has no objective and takes no options
    And method "fix_optimal_capacities" is described as "Each capacity takes the optimum that run found as both its minimum and its maximum, on a new version with no results, ready to operate."
    And method "fix_optimal_capacities" is not offered
    And method "operate" is labelled "Operate", needs "fixed_capacities" and "no_cyclic_storage", writes "results" and has an objective
    And method "operate" offers the options backend, solver_options, zero_threshold, postprocessing_active, window and horizon
    And method "operate" is described as "Finds the dispatch that meets demand at the least operating cost with the capacities as they are fixed, one rolling window at a time, and writes the results onto a new version."

  Scenario: PyPSA's optimize splits its options between HiGHS, PyPSA and after the solve, and power flow's are one group
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read
    Then the API answers 200
    And method "optimize" lists its options under the groups "highs" labelled "HiGHS", "pypsa" labelled "PyPSA" and "after-solve" labelled "After the solve"
    And method "pf" lists every option under the group "pypsa" labelled "PyPSA"

  @calliope
  Scenario: Calliope's plan is offered with the capacities fix after the solve, which writes inputs, and operate is offered with none
    Given a running API against an empty warehouse
    When the methods of framework "calliope" are read
    Then the API answers 200
    And method "plan" is offered, and its one option that writes inputs is fix_optimal_capacities, a boolean defaulting to false under the group "after-solve" labelled "After the solve"
    And method "operate" is offered, and none of its options writes inputs

  @calliope
  Scenario: Calliope's plan splits its options between Calliope and after the solve, and operate's are one group
    Given a running API against an empty warehouse
    When the methods of framework "calliope" are read
    Then the API answers 200
    And method "plan" lists its options under two groups, "calliope" labelled "Calliope" and "after-solve" labelled "After the solve"
    And method "operate" lists every option under the group "calliope" labelled "Calliope"

  Scenario: The default method offers the solve options this deployment can honour
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    And the methods of framework "pypsa" are read
    Then method "optimize" offers the options the solve options were read with

  Scenario: The methods leave out every description unless asked for them, and move their ETag with the asking
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read
    Then the API answers 200
    And no method or option carries a description
    When the methods of framework "pypsa" are read asking for descriptions
    Then the API answers 200
    And every method and option carries its description
    And the ETag is not the one the methods were first served

  Scenario: The methods are revalidated before reuse, and answer 304 while current
    Given a running API against an empty warehouse
    When the methods of framework "pypsa" are read
    Then the response must be revalidated before it is reused
    When the methods of framework "pypsa" are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body

  Scenario: The methods move their ETag when a framework's methods change
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring method "solve"
    When the methods of framework "stub-fw" are read
    And the stub framework's method "solve" is labelled differently
    And the methods of framework "stub-fw" are read again with the ETag they were served
    Then the API answers 200
    And the ETag is not the one the methods were first served

  Scenario: A method may be left out of the list to choose from, and an option may write inputs
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring method "solve" with option "fix_it" that writes inputs, and method "fix" that is not offered
    When the methods of framework "stub-fw" are read
    Then the API answers 200
    And method "solve" is offered, and its option "fix_it" writes inputs
    And method "fix" is not offered

  Scenario: The methods of a framework this deployment lacks are not found
    Given a running API against an empty warehouse
    When the methods of framework "genx" are read
    Then the API answers 404
    And the problem is a "framework-not-found"
