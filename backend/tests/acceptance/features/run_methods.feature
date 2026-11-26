Feature: The methods a run of a network may take
  Each framework declares the methods a run may take, its default method first. A method
  says what it needs of the network, what the version it writes holds, whether it has an
  objective and which options it takes.

  Scenario: PyPSA declares optimize, its default method, which writes results with an objective
    Then the PyPSA methods are optimize, pf, fix_optimal_capacities and fix_optimal_dispatch, in this order
    And the PyPSA method "optimize" is labelled "Optimize", needs nothing, writes results and has an objective

  Scenario: PyPSA's fix methods need results, write inputs, have no objective and take no options
    Then the PyPSA method "fix_optimal_capacities" is labelled "Fix optimal capacities", needs has_results, writes inputs, has no objective and takes no options
    And the PyPSA method "fix_optimal_capacities" is described as "Each extendable capacity takes the optimum that run found, and stops being extendable, on a new version with no results."
    And the PyPSA method "fix_optimal_dispatch" is labelled "Fix optimal dispatch", needs has_results, writes inputs, has no objective and takes no options
    And the PyPSA method "fix_optimal_dispatch" is described as "Each set-point takes the dispatch that run found, on a new version with no results, ready for a power flow."

  Scenario: PyPSA's power flow needs nothing, writes results, has no objective and takes its own options
    Then the PyPSA method "pf" is labelled "Power flow", needs nothing, writes results and has no objective
    And the PyPSA method "pf" takes the options x_tol, use_seed, distribute_slack and slack_weights
    And the PyPSA method "pf" is described as "Finds the voltages and the flows that the set-points give, by a full AC power flow at each timestep, and writes them onto a new version. A timestep that does not converge is named in a warning."

  @calliope
  Scenario: Calliope declares plan, its default method, which writes results with an objective
    Then the Calliope methods are plan, fix_optimal_capacities and operate, in this order
    And the Calliope method "plan" is labelled "Plan", needs nothing, writes results and has an objective

  @calliope
  Scenario: Calliope's fix needs results and writes inputs, and operate needs fixed capacities and no cyclic storage
    Then the Calliope method "fix_optimal_capacities" is labelled "Fix optimal capacities", needs has_results, writes inputs, has no objective and takes no options
    And the Calliope method "fix_optimal_capacities" is described as "Each capacity takes the optimum that run found as both its minimum and its maximum, on a new version with no results, ready to operate."
    And the Calliope method "operate" is labelled "Operate", needs fixed_capacities and no_cyclic_storage, writes results and has an objective
    And the Calliope method "operate" takes the options backend, solver_options, zero_threshold, postprocessing_active, window and horizon
    And the Calliope method "operate" is described as "Finds the dispatch that meets demand at the least operating cost with the capacities as they are fixed, one rolling window at a time, and writes the results onto a new version."
