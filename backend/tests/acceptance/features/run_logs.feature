Feature: Reading a run's log
  The modeller reads the lines the solver wrote to a run's log, to see how the solve went
  and why it failed.

  Scenario: The log of a run that succeeds holds the solver's lines
    Given a project with the "single-snapshot dispatch" network
    When the modeller submits a run
    Then the run succeeds
    And the run's log holds a line from the solver containing "HiGHS"

  Scenario: The log of a run that fails keeps the solver's last lines
    Given a project with the "single-snapshot dispatch" network
    And the network's load "demand" demands 300
    When the modeller submits a run
    Then the run fails because the network is infeasible
    And the run's log holds a line from the solver containing "Infeasible"
