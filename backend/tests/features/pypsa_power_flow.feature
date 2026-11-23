# Bound to tests/steps/pypsa_power_flow.py, with wordings from api_lifecycle.py,
# run_details.py and run_submission.py, and run by tests/test_features.py.

Feature: PyPSA runs a power flow, and a run whose timesteps do not all converge succeeds with a warning

  Scenario Outline: A power flow every timestep of which converges succeeds with no objective and no warning, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "grid" whose load the line carries at every timestep
    When a run is submitted for "acme"/"grid" with method "pf"
    Then the API answers 202
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reports no objective and no solve time
    And the run reports no warnings

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A power flow's log gives each sub-network's convergence and each timestep that did not converge
    Given a running API against an empty warehouse
    And project "acme" holds network "grid" whose load the line cannot carry at timestep "t1"
    When a run is submitted for "acme"/"grid" with method "pf"
    And the run is polled until it reaches a terminal state
    And the run's log is read
    Then the log holds a pypsa line containing "Performing non-linear load-flow on AC sub-network 0 for snapshots"
    And the log holds 0 pypsa lines containing "object at"
    And the log holds a pypsa line containing "Power flow did not converge"
    And the log holds 1 conductor lines containing "sub-network 0: 2 of 3 timesteps converged, at most 3 iterations"
    And the log holds 1 conductor lines containing "t1, sub-network 0: did not converge after"
    And the log holds 0 conductor lines containing "t0,"
    And the log holds 0 conductor lines containing "t2,"

  Scenario: A power flow that reaches its iteration limit logs each timestep once, in Conductor's words
    Given a running API against an empty warehouse
    And project "acme" holds network "grid" whose load the line carries at every timestep
    When a run is submitted for "acme"/"grid" with method "pf" and solve params '{"x_tol": 1e-20}'
    And the run is polled until it reaches a terminal state
    And the run's log is read
    Then the log holds 0 pypsa lines containing "we didn't reach the required tolerance within"
    And the log holds 1 conductor lines containing "t0, sub-network 0: did not converge after"

  Scenario: A power flow some timesteps of which do not converge succeeds with a warning naming them
    Given a running API against an empty warehouse
    And project "acme" holds network "grid" whose load the line cannot carry at timestep "t1"
    When a run is submitted for "acme"/"grid" with method "pf"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run reports one "pf-not-converged" warning naming "t1"
    And the run is listed with one "pf-not-converged" warning

  Scenario: A power flow no timestep of which converges fails
    Given a running API against an empty warehouse
    And project "acme" holds network "grid" whose load the line carries at no timestep
    When a run is submitted for "acme"/"grid" with method "pf"
    And the run is polled until it reaches a terminal state
    Then the run failed
    And the run reports no warnings
