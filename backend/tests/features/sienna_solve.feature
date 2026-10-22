Feature: Solving a Sienna network
  A Sienna network solves through the same runs as a PyPSA or Calliope network. The solver
  writes a run directory, starts the Sienna solver runtime inside the solve process, and
  reads its results back onto the components.

  Scenario: A run without a provisioned runtime is refused with the remedy
    Given no Sienna solver runtime provisioned
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_not_provisioned"
    And the Sienna failure detail names "tz-ps-composer provision sienna"

  Scenario: A run never provisions the runtime
    Given no Sienna solver runtime provisioned
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_not_provisioned"
    And no ~/tz-ps-composer/runtimes/sienna directory exists

  Scenario: The launcher passes the memory limit to Julia and keeps the run directory under the spill directory
    Given Composer whose solve queries may use 4294967296 bytes
    And a Sienna solver runtime that exits before writing results
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the runtime was started with --heap-size-hint for 4294967296 bytes
    And the runtime's run directory was inside the solve's spill directory

  Scenario: With no limits the launcher passes no heap size hint
    Given a Sienna solver runtime that exits before writing results
    And a Sienna solver constructed with no solve limits
    When the Sienna solver solves c_sys5 in this process
    Then the runtime was started with no --heap-size-hint

  Scenario: The solver log streams while the runtime runs
    Given a Sienna solver runtime that logs then waits for a release
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    Then the Sienna run's log shows the runtime's start-up and HiGHS's iterations while the run is in progress

  Scenario: A runtime that exits before writing results is a solver error with its last log lines
    Given a Sienna solver runtime that exits before writing results
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_error"
    And the failure detail holds the runtime's exit status and the last lines of its log

  Scenario: A runtime failure is not retried
    Given a Sienna solver runtime that exits before writing results
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_error"
    And the Sienna run has exactly one attempt

  Scenario Outline: The run directory is removed when the run ends
    Given a Sienna solver runtime that <ends>
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the runtime's run directory no longer exists

    Examples:
      | ends                         |
      | solves it                    |
      | finds it infeasible          |
      | exits before writing results |

  Scenario: The run directory is readable by its owner only
    Given a Sienna solver runtime that blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    Then the runtime's run directory has mode 0700 while the run is in progress

  Scenario: An unwritable spill directory fails the run as a solver error naming it
    Given a Sienna solver runtime that solves it
    And a Sienna solver whose spill directory it cannot write to
    When the Sienna solver solves c_sys5 in this process
    Then the Sienna solve fails as "solver_error", naming the spill directory

  Scenario: A runtime that runs out of memory fails with out_of_memory
    Given a Sienna solver runtime that runs out of memory
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "out_of_memory"
    And Composer's API answers the next request

  Scenario: With no time limit the configured maximum solve wall-clock applies
    Given Composer whose Sienna runtime may take 1 second to solve
    And a Sienna solver runtime that blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "timed_out"
    And the runtime process is no longer running

  Scenario: A runtime that does not reach the solving phase in time is a solver error, not a timeout
    Given Composer whose Sienna runtime may take 2 seconds to reach "solving"
    And a Sienna solver runtime that hangs while building the model
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_error"
    And the Sienna failure detail says the Sienna runtime did not reach "solving" within the start-up allowance

  Scenario: A runtime that hangs while writing results is a solver error naming the phase
    Given Composer whose Sienna runtime may take 2 seconds to write its results
    And a Sienna solver runtime that hangs while writing results
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "solver_error"
    And the Sienna failure detail says the Sienna runtime did not finish "writing" within the writing allowance

  Scenario: Cancelling a run ends the runtime
    Given a Sienna solver runtime that blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    And the runtime is solving inside the solve process's group
    And the modeller cancels the Sienna run
    Then the Sienna run's status is "cancelled"
    And the runtime process is no longer running within the grace period
    And the run's scratch files are discarded

  Scenario: Cancelling ends the runtime and every process it started
    Given a Sienna solver runtime that starts a child process and blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    And the runtime is solving inside the solve process's group
    And the modeller cancels the Sienna run
    Then the runtime process and its child are no longer running within the grace period

  Scenario: A runtime that ignores SIGTERM is killed after the grace period
    Given a Sienna solver runtime that ignores SIGTERM and blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    And the runtime is solving inside the solve process's group
    And the modeller cancels the Sienna run
    Then the runtime process is no longer running once the grace period has passed
    And the Sienna run's status is "cancelled"

  Scenario: Stopping the Composer process ends the runtime
    Given a Sienna solver runtime that blocks in the solving phase
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run
    And the runtime is solving inside the solve process's group
    And Composer is asked to stop
    Then the runtime process is no longer running when the stop returns
    And the run's scratch files are discarded
    And the Sienna run has no recorded outcome

  Scenario: A run directory left by a crash is removed when Composer next starts
    Given a solve directory holding a Sienna run directory, left by a Composer process killed with SIGKILL
    When Composer starts
    Then that solve directory no longer exists

  Scenario: An unknown solve parameter is refused, naming it
    Given c_sys5 imported and saved as a Sienna network
    When a run of the Sienna network is submitted with solve parameters {"horizon": 24}
    Then the Sienna submission is refused and names "horizon"

  Scenario: A solver other than HiGHS is refused, naming it
    Given c_sys5 imported and saved as a Sienna network
    When a run of the Sienna network is submitted with solve parameters {"solver": "gurobi"}
    Then the Sienna submission is refused and names "gurobi"

  Scenario: A HiGHS option that writes a file is refused, naming it
    Given c_sys5 imported and saved as a Sienna network
    When a run of the Sienna network is submitted with solve parameters {"solver_options": {"log_file": "highs.log"}}
    Then the Sienna submission is refused and names "log_file"
