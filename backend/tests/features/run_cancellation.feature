# Bound to tests/steps/run_cancellation.py and run by tests/test_features.py.
#
# The modeller cancels with SolveRun.cancel(). In Python a cancelled run's status reads
# as its job's FAILED with the failure reason "cancelled"; the HTTP run resource reads it
# as the status "cancelled". A stub solver added with add_solver solves in the calling
# process and sees its request's cancelled event. "A solve process that does not end on
# its own" is a stub run through LocalProcessSolver, as a discovered solver is, that
# writes a heartbeat until it is killed, so "no longer running" means its heartbeat has
# stopped. The grace period is 2 seconds here.

Feature: Cancelling a run

  Scenario: Stopping the runner ends every running solve process and records no outcome
    Given a run of a network in progress in a solve process that does not end on its own
    When the runner is stopped
    Then the solve process is no longer running when the stop returns
    And the run has no recorded outcome

  Scenario: A cancelled run ends with status and failure reason cancelled
    Given a stub solver that blocks in solve until its request's cancelled event is set, and then raises a cancelled SolveError
    And a run of a network in progress on that solver
    When the modeller cancels the run
    Then the stub solver sees the cancelled event set
    And the run's status is "cancelled" and its failure reason is "cancelled"
    And the network's status is "failed"

  Scenario: A version published from a cancelled run keeps the submitted version's attachments
    Given a saved network on a stub framework with an attachment "stub/blob.bin"
    And a run of it in progress on a stub solver that ends when its request's cancelled event is set
    When the modeller cancels the run
    Then the version published from the run holds the attachment "stub/blob.bin" with the same bytes

  Scenario: A client cancels a run over HTTP
    Given a stub solver that blocks in solve until its request's cancelled event is set, and then raises a cancelled SolveError
    And a run of a network in progress on that solver
    When a client sends POST /runs/{id}:cancel for the run
    Then the response has a 2xx status
    And GET /runs/{id} answers the status "cancelled" and the failure reason "cancelled"

  Scenario: Cancelling a run that has already finished changes nothing
    Given a run of a network on a stub solver that has succeeded
    When the modeller cancels the run
    Then the run's status is still "succeeded"
    And the version published from the run still reads back its results

  Scenario: A run cancelled before its solver starts ends cancelled and starts no solve
    Given a run of a network on a stub solver, submitted and not yet started
    When the modeller cancels the run
    Then the run's status is "cancelled" and its failure reason is "cancelled"
    And the stub solver is never called
    And no new version of the network is written, and the network's status is unchanged

  Scenario: Cancelling a run ends its solve process
    Given a run of a network in progress in a solve process that does not end on its own
    When the modeller cancels the run
    Then the solve process is no longer running within the grace period
    And the run's status is "cancelled" and its failure reason is "cancelled"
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
