# Bound to tests/steps/workflow_run_from.py and run by tests/test_features.py.
#
# The ten-years workflow is the proving workflow of
# docs/specs/2026-11-11-workflow-loop-over-a-list-design.md. Its network holds three hours of
# each year from 2025 to 2034, a load of 100 MW and a grid of 200 MW, so each solve is short.
# The change to the code is the design's: a condition after the cut raises the load of the
# 2032 solve alone by 20%.

Feature: Running a workflow from a step

  Scenario: A run from year 8 after a change to the load of 2032 solves only years 8 to 10
    Given the ten-year network
    And the ten-years workflow ran to its end
    When the load of 2032 rises in the code, and the workflow runs from "years/8"
    Then the run from a step ends "succeeded"
    And the run from a step solved 3 times
    And passes 1 to 7 of "years" read "reused", each from the earlier run
    And passes 8 to 10 of "years" read "succeeded"
    And the solve of "years/8" read 1.2 times the load that the earlier run solved in that year
