Feature: Solving a Sienna network
  A Sienna network solves through the same runs as a PyPSA or Calliope network. The solver
  writes a run directory, starts the Sienna solver runtime inside the solve process, and
  reads its results back onto the components.

  # The scenarios tagged @julia start the Sienna solver runtime provisioned on this machine,
  # one at a time, and skip where none is provisioned; the sienna-runtime workflow runs them.

  @julia
  Scenario: The reference system solves to the direct Sienna solve
    Given a Sienna solver runtime provisioned
    And c_sys5 imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And its objective equals the direct Sienna solve of the same document within 1e-6 relative
    And every active power and flow value equals the direct solve's within 1e-6 relative or 1e-6 MW

  @julia
  Scenario: A system with a non-unique optimum is compared on objective and feasibility
    Given a Sienna solver runtime provisioned
    And the two-identical-generators fixture imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And its objective equals the direct Sienna solve of the same document within 1e-6 relative
    And the dispatch meets the demand at every snapshot and keeps within every limit and rating

  @julia
  Scenario: The solver log names the runtime's package versions
    Given a Sienna solver runtime provisioned
    And c_sys5 imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run's log names the PowerSystems.jl and PowerOperationsModels.jl versions

  @julia
  Scenario: Carried data that takes no part in the dispatch does not refuse the run
    Given a Sienna solver runtime provisioned
    And c_sys5 carrying a dynamic inverter and a Deterministic forecast imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds

  @julia
  Scenario: A single-snapshot network solves with its resolution as the duration, after a restart
    Given a Sienna solver runtime provisioned
    And the single-snapshot storage fixture imported and saved for a Sienna solve
    When the modeller stops Composer and starts it again
    And the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And at every snapshot energy_stored equals the previous value, 10 MWh before the first, plus 0.95 times charge_power less discharge_power divided by 0.95, times 1 hours, within 1e-6 relative or 1e-6 MWh

  @julia
  Scenario Outline: A normalised series scales with the attribute its multiplier names
    Given a Sienna solver runtime provisioned
    And a RenewableDispatch rated <capacity> MW whose max_active_power series is normalised and peaks at 0.8, imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And the renewable's active_power_dispatch never exceeds <peak> MW and reaches it in the peak snapshot
    And the stored series still peaks at 0.8

    Examples:
      | capacity | peak |
      | 100      | 80   |
      | 200      | 160  |

  @julia
  Scenario Outline: Snapshot duration enters energy and cost correctly
    Given a Sienna solver runtime provisioned
    And a constant 100 MW load and one thermal unit at 10 per MWh over 24 hours at <resolution>, imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And the thermal unit's active_power_dispatch is 100 MW in every one of the <snapshots> snapshots
    And the energy served at <resolution> is 2400 MWh and the objective is 24000, within the parity tolerances

    Examples:
      | resolution | snapshots |
      | PT1H       | 24        |
      | PT30M      | 48        |

  @julia
  Scenario: System frequency does not change the dispatch
    Given a Sienna solver runtime provisioned
    And c_sys5 imported twice for a Sienna solve, once from a document stating 50 Hz and once from one stating 60 Hz
    When the modeller solves both Sienna networks
    Then the two solved versions have the same objective and the same output series
    And writing the 50 Hz network produces a document stating 50 Hz

  @julia
  Scenario: Excess demand without slacks fails as infeasible
    Given a Sienna solver runtime provisioned
    And c_sys5 with its loads at 1.6 times imported and saved for a Sienna solve
    And solve parameters with use_slacks false
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "infeasible"
    And the Sienna failure detail names "kHighsModelStatusInfeasible"

  @julia
  Scenario: Excess demand with slacks succeeds and reports unserved power
    Given a Sienna solver runtime provisioned
    And c_sys5 with its loads at 1.6 times imported and saved for a Sienna solve
    And solve parameters with use_slacks true
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And the reference ACBus "nodeD" reads back an unserved_power series above zero
    And no other ACBus holds an unserved_power or an excess_power series

  @julia
  Scenario Outline: Excess generation is infeasible without slacks and reported with them
    Given a Sienna solver runtime provisioned
    And the oversupply fixture imported and saved for a Sienna solve
    And solve parameters with use_slacks <slacks>
    When the modeller submits a Sienna run and polls it to completion
    Then <outcome>

    Examples:
      | slacks | outcome                                                                                 |
      | false  | the Sienna run fails with failure reason "infeasible"                                   |
      | true   | the Sienna run succeeds and the reference ACBus "north" reads back an excess_power series above zero |

  @julia
  Scenario: A solve that exceeds the time limit is reported as timed out
    Given a Sienna solver runtime provisioned
    And c_sys5 imported and saved for a Sienna solve
    And solve parameters with time_limit 0
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "timed_out"
    And no Sienna runtime of this Composer is still running

  @julia
  Scenario: Active power and flows read back on components
    Given a Sienna solver runtime provisioned
    And the every-type fixture imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And each dispatchable generator has an active_power_dispatch output series in MW
    And each branch has a flow output series in MW
    And every input attribute, units attributes included, is as it was before the run
    And the solved version's metadata holds the objective, the solve time and the runtime's PowerSystems.jl and PowerOperationsModels.jl versions

  @julia
  Scenario: Per-unit inputs solve, read back in MW and write back unchanged
    Given a Sienna solver runtime provisioned
    And c_sys5 with its thermal units on a 200 MVA component base imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And each generator's active_power_dispatch is in MW and equals the direct solve of the original c_sys5 within the parity tolerances
    When the modeller writes the solved Sienna version and imports the written file
    Then every input attribute and units attribute of the written file equals the original's
    And the written document holds no output attribute and no objective

  @julia
  Scenario Outline: Storage balances energy across the horizon
    Given a Sienna solver runtime provisioned
    And the <spacing> storage fixture imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And at every snapshot energy_stored equals the previous value, 10 MWh before the first, plus 0.95 times charge_power less discharge_power divided by 0.95, times <hours> hours, within 1e-6 relative or 1e-6 MWh
    And charge_power and discharge_power never exceed the battery's power limits
    And energy_stored never exceeds the battery's capacity

    Examples:
      | spacing   | hours |
      | hourly    | 1     |
      | 30-minute | 0.5   |

  @julia
  Scenario: Storage ends the horizon at any state
    Given a Sienna solver runtime provisioned
    And the terminal-state fixture imported and saved for a Sienna solve
    And solve parameters with use_slacks false
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And the battery's discharge_power in the second snapshot is 9.5 MW, its charge_power is zero, and its energy_stored at the last snapshot is zero
    And no unserved power is reported

  @julia
  Scenario: Unserved power reads back only where slacks were used
    Given a Sienna solver runtime provisioned
    And c_sys5 with its loads at 1.6 times imported and saved for a Sienna solve
    And solve parameters with use_slacks true
    When the modeller submits a Sienna run and polls it to completion
    Then the reference ACBus "nodeD" reads back an unserved_power series above zero
    And no other ACBus holds an unserved_power or an excess_power series

  @julia
  Scenario: An edit after a solve clears the results
    Given a Sienna solver runtime provisioned
    And c_sys5 imported and saved for a Sienna solve
    When the modeller submits a Sienna run and polls it to completion
    And the modeller changes a generator's cost and saves
    Then the new version has no output series and no objective
    And the solved Sienna version still reads back its results

  # The c_sys5 example notebook builds both frames, so this runs it.
  @julia
  Scenario: Results frames compare the Sienna and PyPSA solves of one system
    Given c_sys5 solved as a Sienna network and as a PyPSA network
    When the benchmark engineer builds a results frame for each
    Then both frames have a generator active power column per generator
    And the frames join on snapshot and generator name

  Scenario: A julia on PATH with the project instantiated counts as provisioned
    Given no Composer-provisioned Sienna runtime, and a julia on PATH with the runtime project instantiated
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds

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
    Given Composer whose solves may use 17179869184 bytes and whose solve queries may use 4294967296 bytes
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

  Scenario: A pulled runtime image solves as a container
    Given a Sienna solver runtime image that solves it
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run succeeds
    And the runtime container was started on the mounted run directory with a memory limit of 4294967296 bytes
    And the runtime container was removed

  Scenario: A container killed at its memory limit fails with out_of_memory
    Given a Sienna solver runtime image that is killed by its container's memory limit
    And c_sys5 imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "out_of_memory"
    And the Sienna failure detail names "4.0 GiB"
    And the runtime container was removed

  Scenario: Runtime containers left by an earlier Composer are ended when Composer next starts
    Given a Sienna solver runtime image that solves it
    And a Sienna runtime container left running by an earlier Composer
    When Composer starts
    Then the containers left for this storage root were stopped and removed

  Scenario Outline: A resolution Sienna cannot hold is refused when it is set
    Given a Sienna network built in Composer to solve with hourly snapshots
    When the modeller sets the Sienna time axis's resolution to "<value>"
    Then the setter refuses it, naming the value

    Examples:
      | value |
      | PT0S  |
      | -PT1H |
      | P1M   |

  Scenario: Carried data that would take part in the dispatch refuses the run
    Given c_sys5 carrying a ThermalMultiStart and an OnlineReserve imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says carried data holds OnlineReserve and ThermalMultiStart, which take part in the dispatch but which this release does not solve

  Scenario: A network with no time axis is refused before the run starts
    Given c_sys5 as a static document, with no series, imported and saved as a Sienna network
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says the network has no time axis
    And the Sienna network still saves and writes

  Scenario: An irregular time axis is refused before the run starts
    Given a Sienna network built in Composer to solve whose time axis has snapshots at 00:00, 01:00 and 03:00
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says the gap from 2030-01-01T01:00:00 to 2030-01-01T03:00:00

  Scenario: A single-snapshot network built in Composer needs a resolution
    Given a Sienna solver runtime that solves it
    And a Sienna network built in Composer to solve with one snapshot and no resolution
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says the time axis needs timestamps and a resolution
    When the modeller sets the time axis's resolution to one hour and submits a Sienna run
    Then the Sienna run succeeds

  Scenario: An explicit resolution that disagrees with the axis is refused before the run starts
    Given a Sienna network built in Composer to solve with hourly snapshots and the resolution set to PT30M
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says the gap from 2030-01-01T00:00:00 to 2030-01-01T01:00:00 is PT1H, not the resolution PT30M

  Scenario: A Sienna network whose resolution cannot be inferred needs a resolution
    Given a Sienna network built in Composer to solve with timesteps "low", "mid" and "high" and no resolution
    When the modeller submits a Sienna run and polls it to completion
    Then the Sienna run fails with failure reason "invalid"
    And the Sienna failure detail says the time axis needs timestamps and a resolution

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
