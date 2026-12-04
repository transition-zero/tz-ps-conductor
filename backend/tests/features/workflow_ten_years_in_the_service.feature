# Bound to tests/steps/workflow_ten_years_in_the_service.py and run by tests/test_features.py.
#
# The proving workflow of milestone 2 (#817), run through the HTTP API. The workflow is the
# one of docs/examples/workflow/solve_the_data_centre_one_year_at_a_time.ipynb, built with
# the fluent API, so the run in the service and the run from a notebook are of one workflow.
#
# Each scenario runs real PyPSA solves, one for each of ten years. The network holds three
# hours of each year, so a solve is short.

Feature: Running the proving workflow of milestone 2 in the service

  Background:
    Given a running API against an empty versioned warehouse
    And the ten-year networks "data-centre" and "data-centre-again" in project "Demo"
    And the proving workflow of milestone 2 is stored in project "Demo"

  Scenario: The ten-year run in the service gives the answer the run from a notebook gives
    When the ten-years workflow runs through the HTTP API on "data-centre" to its end
    And the same ten-years workflow runs through the fluent API on "data-centre-again" to its end
    Then the ten-year run in the service gives the answer the run from the notebook gives
    And the run in the service solved all ten years
