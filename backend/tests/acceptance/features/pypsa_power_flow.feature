Feature: PyPSA runs a power flow, and a run whose snapshots do not all converge succeeds with a warning
  A power flow finds no optimum, so its run reports no objective. A run in which some
  snapshots do not converge succeeds, and warns of each one. A run in which none converges
  fails. The run's log says, for each sub-network, how many snapshots converged, and names
  each one that did not.

  # The grid is two 110 kV buses, "b0" and "b1", joined by line "l"; a 10000 MW generator
  # "slack" at b0; and load "demand" at b1, over the snapshots "t0", "t1" and "t2". The line
  # carries a load of 50 MW. It cannot carry a load of 5000 MW at any voltage, so the power
  # flow does not converge at a snapshot with that load.

  Scenario: A power flow every snapshot of which converges succeeds with no objective and no warning
    Given a project with a PyPSA grid whose line carries its load at every snapshot
    When the modeller submits a run with method "pf"
    Then the run succeeds
    And the run reports no objective and no solve time
    And the run warns of nothing

  @own_server
  Scenario: A power flow every snapshot of which converges succeeds with no objective and no warning, on a JSON warehouse
    Given an empty JSON warehouse
    And a project with a PyPSA grid whose line carries its load at every snapshot
    When the modeller submits a run with method "pf"
    Then the run succeeds
    And the run reports no objective and no solve time
    And the run warns of nothing

  Scenario: A power flow's log gives each sub-network's convergence and each snapshot that did not converge
    Given a project with a PyPSA grid whose line cannot carry its load at snapshot "t1"
    When the modeller submits a run with method "pf"
    Then the run succeeds
    And the run's log holds a line from PyPSA containing "Performing non-linear load-flow on AC sub-network 0 for snapshots"
    And the run's log holds no line from PyPSA containing "object at"
    And the run's log holds a line from PyPSA containing "Power flow did not converge"
    And the run's log holds 1 line from Conductor containing "sub-network 0: 2 of 3 timesteps converged, at most 3 iterations"
    And the run's log holds 1 line from Conductor containing "t1, sub-network 0: did not converge after"
    And the run's log holds no line from Conductor containing "t0,"
    And the run's log holds no line from Conductor containing "t2,"

  Scenario: A power flow that reaches its iteration limit logs each snapshot once, in Conductor's words
    Given a project with a PyPSA grid whose line carries its load at every snapshot
    When the modeller submits a run with method "pf" and solve option "x_tol" set to 1e-20
    Then the run's log holds no line from PyPSA containing "we didn't reach the required tolerance within"
    And the run's log holds 1 line from Conductor containing "t0, sub-network 0: did not converge after"
    And the run's log holds 1 line from Conductor containing "t1, sub-network 0: did not converge after"
    And the run's log holds 1 line from Conductor containing "t2, sub-network 0: did not converge after"

  Scenario: A power flow some snapshots of which do not converge succeeds with a warning naming them
    Given a project with a PyPSA grid whose line cannot carry its load at snapshot "t1"
    When the modeller submits a run with method "pf"
    Then the run succeeds
    And the run warns only that the power flow did not converge: The power flow did not converge at 1 timestep: t1.

  Scenario: A power flow no snapshot of which converges fails
    Given a project with a PyPSA grid whose line carries its load at no snapshot
    When the modeller submits a run with method "pf"
    Then the run fails as a solver error: the power flow converged at no timestep of 3
    And the run warns of nothing
