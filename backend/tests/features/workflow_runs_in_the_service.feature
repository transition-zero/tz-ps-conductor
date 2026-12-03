# Bound to tests/steps/workflow_runs_over_http.py and run by tests/test_features.py.
#
# The proving workflow of milestone 1 (#817), run through the HTTP API. The workflow is the
# one of docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb, built with
# the fluent API, so the run in the service and the run from a notebook are of one workflow.
#
# Each scenario runs real PyPSA solves: the gas starts at 30 MW against a 100 MW peak, and
# the loop raises it by 20 MW each pass until the solve is feasible at 110 MW.

Feature: Running the proving workflow of milestone 1 in the service

  Background:
    Given a running API against an empty versioned warehouse
    And the proving networks "short-of-supply" and "short-of-supply-again" in project "Demo"
    And the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"

  Scenario: The run in the service gives the answer the run from a notebook gives
    When the workflow runs through the HTTP API on "short-of-supply" to its end
    And the same workflow runs through the fluent API on "short-of-supply-again" to its end
    Then the run in the service gives the answer the run from the notebook gives
    And the run in the service raised the gas to 110 MW

  Scenario: An edit during a run makes a new version, and the run finishes on the old one
    When a step is added to the workflow while the run of "short-of-supply" is live
    Then the edit made a new version of the workflow
    And the run finishes on the version it started with, and runs no step the edit added
