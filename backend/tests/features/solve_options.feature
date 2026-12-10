# Bound to tests/steps/solve_options.py and run by tests/test_features.py. The running API
# and the status and problem steps are api_lifecycle's.
#
# "a running API against an empty warehouse" runs the real PyPSA solver, which reads the
# installed solvers off the machine; the stub solver of "a running API whose solver
# reports ..." reads none, so it narrows nothing.

Feature: Choosing how a run is solved

  Scenario: A framework publishes the options its solve takes
    Given no Gurobi licence file is named
    And a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "solver" is a string defaulting to "highs", offering the solvers licensed here but gurobi
    And option "algorithm" offers simplex, ipm, ipx, hipo and pdlp, declares no default, and applies only when "solver" is "highs"
    And option "solver_options" accepts only these keys, and applies only when "solver" is "highs"
      | key                          |
      | presolve                     |
      | parallel                     |
      | simplex_strategy             |
      | simplex_scale_strategy       |
      | primal_feasibility_tolerance |
      | dual_feasibility_tolerance   |
      | ipm_optimality_tolerance     |
      | mip_feasibility_tolerance    |
      | mip_abs_gap                  |
      | random_seed                  |
      | qp_regularization_value      |
    And option "pass_names_to_solver" is a boolean defaulting to false
    And option "limits_as_bounds" is a boolean defaulting to false
    And option "sparse_kirchhoff" is a boolean defaulting to true
    And option "include_objective_constant" is a boolean defaulting to false
    And option "assign_all_duals" is a boolean defaulting to true
    And option "fix_optimal_capacities" is a boolean defaulting to false
    And option "fix_optimal_dispatch" is a boolean defaulting to false
    And the options are listed in this order
      | name                       |
      | solver                     |
      | algorithm                  |
      | threads                    |
      | crossover                  |
      | time_limit                 |
      | mip_gap                    |
      | solver_options             |
      | pass_names_to_solver       |
      | limits_as_bounds           |
      | sparse_kirchhoff           |
      | include_objective_constant |
      | linearized_unit_commitment |
      | transmission_losses        |
      | assign_all_duals           |
      | compute_infeasibilities    |
      | fix_optimal_capacities     |
      | fix_optimal_dispatch       |

  Scenario: Gurobi is offered only while its licence file exists, with no restart
    Given the config names a Gurobi package folder and a licence file that exists
    And a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "solver" offers "gurobi"
    When the Gurobi licence file is removed
    And the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "solver" does not offer "gurobi"
    When the Gurobi licence file is put back
    And the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "solver" offers "gurobi"

  Scenario: Each option of a framework carries the label a client shows
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And the options carry these labels
      | name                       | label                      |
      | solver                     | Solver                     |
      | algorithm                  | Algorithm                  |
      | mip_gap                    | MIP gap                    |
      | linearized_unit_commitment | Linearised unit commitment |
      | fix_optimal_capacities     | Fix optimal capacities     |
      | fix_optimal_dispatch       | Fix optimal dispatch       |

  Scenario: Each value a choice offers carries the name a client shows
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "algorithm" names its values as follows
      | value   | label                      |
      | simplex | Simplex                    |
      | ipm     | Interior point (ipm)       |
      | ipx     | IPX interior point (ipx)   |
      | hipo    | HiPO interior point (hipo) |
      | pdlp    | First-order PDLP (pdlp)    |

  Scenario: The solver is named for the HiGHS build this deployment installs
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And option "solver" names "highs" for the HiGHS build installed here

  Scenario: Each option of a framework names the group a client lists it under
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the API answers 200
    And the options are grouped as follows
      | name                       | slug        | label                       |
      | solver                     | pypsa       | PyPSA                       |
      | algorithm                  | highs       | <the installed HiGHS build> |
      | threads                    | highs       | <the installed HiGHS build> |
      | crossover                  | highs       | <the installed HiGHS build> |
      | time_limit                 | highs       | <the installed HiGHS build> |
      | mip_gap                    | highs       | <the installed HiGHS build> |
      | solver_options             | highs       | <the installed HiGHS build> |
      | pass_names_to_solver       | highs       | <the installed HiGHS build> |
      | limits_as_bounds           | highs       | <the installed HiGHS build> |
      | sparse_kirchhoff           | highs       | <the installed HiGHS build> |
      | include_objective_constant | pypsa       | PyPSA                       |
      | linearized_unit_commitment | pypsa       | PyPSA                       |
      | transmission_losses        | pypsa       | PyPSA                       |
      | assign_all_duals           | pypsa       | PyPSA                       |
      | compute_infeasibilities    | pypsa       | PyPSA                       |
      | fix_optimal_capacities     | after-solve | After the solve             |
      | fix_optimal_dispatch       | after-solve | After the solve             |

  @calliope
  Scenario: Each Calliope option is listed under the Calliope group, and the capacities fix after the solve
    Given a running API against an empty warehouse
    When the solve options of framework "calliope" are read
    Then the API answers 200
    And option "fix_optimal_capacities" is a boolean defaulting to false
    And the options are grouped as follows
      | name                   | slug        | label           |
      | backend                | calliope    | Calliope        |
      | solver_options         | calliope    | Calliope        |
      | zero_threshold         | calliope    | Calliope        |
      | postprocessing_active  | calliope    | Calliope        |
      | fix_optimal_capacities | after-solve | After the solve |

  Scenario: The solve options are revalidated before reuse, and answer 304 while current
    Given a running API against an empty warehouse
    When the solve options of framework "pypsa" are read
    Then the response must be revalidated before it is reused
    When the solve options of framework "pypsa" are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body

  Scenario: The solve options of a framework this deployment lacks are not found
    Given a running API against an empty warehouse
    When the solve options of framework "genx" are read
    Then the API answers 404
    And the problem is a "framework-not-found"

  Scenario: A run keeps the solve params it was submitted with
    Given a running API whose solver reports an objective of "1500.0" in 2.5 seconds
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with solve params '{"algorithm": "ipm", "threads": 8, "crossover": true, "solver_options": {"presolve": "off"}}'
    Then the API answers 202
    And the run reads solve params '{"algorithm": "ipm", "threads": 8, "crossover": true, "solver_options": {"presolve": "off"}}'
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reads solve params '{"algorithm": "ipm", "threads": 8, "crossover": true, "solver_options": {"presolve": "off"}}'
    And the run is listed with the solve params it reads

  Scenario: A run submitted with no choice keeps no solve params
    Given a running API whose solver reports an objective of "1500.0" in 2.5 seconds
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    Then the API answers 202
    And the run reads solve params '{}'

  Scenario: A run that leaves assign_all_duals unchosen keeps the dual of a generator's limit
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the outputs report a "mu_upper" for generator "gas"

  Scenario: A run that turns assign_all_duals off keeps no dual of a generator's limit
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with solve params '{"assign_all_duals": false}'
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the outputs report no "mu_upper" for any generator

  Scenario: A solved version runs again with other solve params, and each run keeps its own results
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When a run is submitted for "acme"/"baseline" with solve params '{"algorithm": "ipm"}'
    Then the API answers 202
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    And the second run solved the version the first run authored
    And each run's results are read at the version it authored, naming that run

  Scenario Outline: A solve param the framework does not offer is refused, and no run starts
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with solve params '<params>'
    Then the API answers 422
    And the problem is a "invalid-solve-params"
    And the refusal locates "<location>"
    And no run is listed

    Examples:
      | params                               | location                                  |
      | {"solver": "no-such-solver"}         | body.solve_params.solver                  |
      | {"algorithm": "barrier"}             | body.solve_params.algorithm               |
      | {"method": "ipm"}                    | body.solve_params.method                  |
      | {"threads": 0}                       | body.solve_params.threads                 |
      | {"threads": true}                    | body.solve_params.threads                 |
      | {"time_limit": "an hour"}            | body.solve_params.time_limit              |
      | {"assign_all_duals": "yes"}          | body.solve_params.assign_all_duals        |
      | {"time_limit": 10000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000} | body.solve_params.time_limit |
      | {"multi_investment_periods": true}   | body.solve_params.multi_investment_periods |
      | {"solver_options": {"presolve": []}} | body.solve_params.solver_options.presolve |

  Scenario: Every refused solve param is listed in one answer
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with solve params '{"algorithm": "barrier", "threads": -1, "colour": "blue"}'
    Then the API answers 422
    And the problem is a "invalid-solve-params"
    And the refusal locates "body.solve_params.algorithm", "body.solve_params.colour", "body.solve_params.threads" in that order

  Scenario: A raw solver option that could write to the server's disk is refused, and no run starts
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline" with solve params '{"solver_options": {"write_solution_to_file": true, "solution_file": "/tmp/tz-ps-conductor-solution.txt"}}'
    Then the API answers 422
    And the problem is a "invalid-solve-params"
    And the refusal locates "body.solve_params.solver_options.solution_file", "body.solve_params.solver_options.write_solution_to_file" in that order
    And no run is listed
