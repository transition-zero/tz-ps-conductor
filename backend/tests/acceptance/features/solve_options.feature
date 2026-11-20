Feature: A modeller chooses how a run is solved
  A run takes the solve options of the network's framework. The run keeps the options it
  was submitted with, and a choice the framework does not offer is refused before the run
  starts. An option inside another is named by its path, as "solver_options.presolve".

  Scenario: A run keeps the solve options it was submitted with
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with these solve options
      | option                  | value |
      | algorithm               | "ipm" |
      | threads                 | 8     |
      | crossover               | true  |
      | solver_options.presolve | "off" |
    Then the run succeeds
    And the run keeps the solve options it was submitted with

  Scenario: A run submitted with no choice keeps no solve options
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run succeeds
    And the run keeps no solve options

  Scenario: A run that leaves assign_all_duals unchosen reports the dual of a generator's limit
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30
    When the modeller submits a run
    Then the run succeeds
    And the run reports "mu_upper" for generator "gas"

  Scenario: A run that turns assign_all_duals off reports no dual of a generator's limit
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30
    When the modeller submits a run with solve option "assign_all_duals" set to false
    Then the run succeeds
    And the run reports no "mu_upper" for any generator

  Scenario: A solved version solved again with other options keeps the results of each run
    Given a project with the "single-snapshot dispatch" network
    And the modeller has solved the network
    When the modeller submits a run with solve option "algorithm" set to "ipm"
    Then the run succeeds
    And the second run solved the version the first run saved
    And the results of each run are at the version it saved, which names that run

  Scenario Outline: A solve option the framework does not offer is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with solve option "<option>" set to <value>
    Then the run is refused because the solve options are not valid at "<option>"

    Examples:
      | option                   | value            |
      | solver                   | "no-such-solver" |
      | algorithm                | "barrier"        |
      | method                   | "ipm"            |
      | threads                  | 0                |
      | threads                  | true             |
      | time_limit               | "an hour"        |
      | assign_all_duals         | "yes"            |
      | time_limit               | 10000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000 |
      | multi_investment_periods | true             |
      | solver_options.presolve  | []               |

  Scenario: Every refused solve option is named in one refusal
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with these solve options
      | option    | value     |
      | algorithm | "barrier" |
      | threads   | -1        |
      | colour    | "blue"    |
    Then the run is refused because the solve options are not valid at "algorithm", "colour" and "threads"

  Scenario: A raw solver option that could write to the server's disk is refused
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run with these solve options
      | option                                | value                              |
      | solver_options.write_solution_to_file | true                               |
      | solver_options.solution_file          | "/tmp/tz-ps-composer-solution.txt" |
    Then the run is refused because the solve options are not valid at "solver_options.solution_file" and "solver_options.write_solution_to_file"
