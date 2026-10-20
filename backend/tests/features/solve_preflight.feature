# Bound to tests/steps/solve_preflight.py and run by tests/test_features.py.
#
# A solve preflight problem blocks only a run: the runner asks the network's framework for
# its problems before it hands the run to the executor, and a save and validate() ignore
# them. The stub framework is the one tests/conftest.py registers. Network "baseline" sits
# in project "acme", which the shared step "validate() reports no problem" reads.

Feature: Solve preflight problems

  Scenario: A solve preflight problem refuses a run before it starts
    Given a network on a stub framework whose list_solve_problems reports "needs a widget"
    When the modeller submits a run
    Then the run fails with failure reason "invalid"
    And the failure detail names "needs a widget"
    And the stub solver is never called
    And no new version of the network is written, and the network's status is unchanged

  Scenario: A solve preflight problem does not block a save
    Given a network on a stub framework whose list_solve_problems reports "needs a widget"
    When the modeller sets one of its attributes and saves
    Then the save succeeds
    And validate() reports no problem

  Scenario: A framework that declares no solve preflight checks reports none
    Given a stub framework that does not override list_solve_problems
    When the framework is registered and asked for the solve problems of a network
    Then registration succeeds
    And it reports no problem
