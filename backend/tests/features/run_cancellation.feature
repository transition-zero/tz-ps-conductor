# Bound to tests/steps/run_cancellation.py and run by tests/test_features.py.
#
# The modeller cancels with SolveRun.cancel(). A stub solver added with add_solver solves
# in the calling process and asks its request's cancellation. "A solve process that does
# not end on its own" is a stub run through LocalProcessSolver, as a discovered solver is,
# that writes a heartbeat until it is killed, so "no longer running" means its heartbeat
# has stopped. The grace period is 2 seconds here.

Feature: Cancelling a run ends its solve processes

  Scenario: Stopping the runner ends every running solve process and records no outcome
    Given a run of a network in progress in a solve process that does not end on its own
    When the runner is stopped
    Then the solve process is no longer running when the stop returns
    And the run has no recorded outcome

  Scenario: A solver that asks its request's cancellation stops when the modeller cancels the run
    Given a stub solver that blocks in solve until its request's cancellation answers true, and then raises SolveCancelledError
    And a run of a network in progress on that solver
    When the modeller cancels the run
    Then the stub solver sees the cancellation
    And the run's status is "cancelled"
    And the network's status is "not_run"

  Scenario: Cancelling a run ends its solve process
    Given a run of a network in progress in a solve process that does not end on its own
    When the modeller cancels the run
    Then the solve process is no longer running within the grace period
    And the run's status is "cancelled"
    And the solve's directory no longer exists

  Scenario: Cancelling ends every process that the solve process started
    Given a run in progress in a solve process that has started a child process of its own
    When the modeller cancels the run
    Then the solve process and its child are no longer running within the grace period

  Scenario: A process of a solve that ignores SIGTERM is killed after the grace period
    Given a run in progress in a solve process that has started a child process which ignores SIGTERM
    When the modeller cancels the run
    Then the child process is no longer running once the grace period has passed
    And the run's status is "cancelled"
