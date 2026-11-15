# Bound to tests/steps/workflow_loop_tests.py, with wordings from workflow_constraints.py and
# workflow_runs.py, and run by tests/test_features.py.
#
# The wind network of workflow_custom_constraints.feature. A cap of 1800 MWh of gas builds
# 50 MW of wind. Each halving of the cap builds more wind, and each change of the wind capacity
# is smaller than the one before it.
#
# The fixed-passes workflow is the design's sample: it solves the network, lowers the bound of
# "gas-cap" by 100 in each pass, and stops after the pass whose number is the variable passes.
# The cut-gas workflow is the loop of the design's proving workflow: it adds "gas-cap" at 1800,
# and its loop test reads the relative change of the wind capacity from the pass before.

Feature: Loop tests that read the pass number and the pass before

  Scenario: A loop whose test reads the pass number runs that many passes and ends succeeded
    Given the wind network, which holds the custom constraint "gas-cap" with a bound of 1800
    When the fixed-passes workflow runs to its end with 3 passes
    Then the workflow run ends "succeeded"
    And the step "fixed-loop" reads "succeeded"
    And the solves of the passes of "fixed-loop" give 1800, 1700 and 1600 MWh of gas

  Scenario Outline: A loop whose test reads the pass before stops at the first pass that changes the wind capacity by less than the tolerance
    Given the wind network with no custom constraint
    When the cut-gas workflow runs to its end with a tolerance of <tolerance> and a pass limit of 10
    Then the workflow run ends "succeeded"
    And the step "cut-loop" reads "succeeded"
    And the last pass of "cut-loop" is pass <last>, the first whose wind capacity changes by less than <tolerance> from the pass before

    Examples:
      | tolerance | last |
      | 1000      | 2    |
      | 0.6       | 3    |

  Scenario: With a tolerance of 0, the loop ends as completed, not converged, and keeps its last pass
    Given the wind network with no custom constraint
    When the cut-gas workflow runs to its end with a tolerance of 0 and a pass limit of 3
    Then the workflow run ends "not_converged"
    And the step "cut-loop" reads "not_converged"
    And the loop "cut-loop" ran 3 passes
    And the step "gas-share" did not run
