# Bound to tests/steps/workflow_ten_years_in_the_service.py and run by tests/test_features.py.
#
# The proving workflow of milestone 2, run through the HTTP API. The step module builds a copy
# of the workflow of docs/examples/workflow/solve_the_data_centre_one_year_at_a_time.ipynb with
# the fluent API, and a copy of that notebook's network over three hours of each year. Nothing
# ties either copy to the notebook: a change to the notebook leaves these scenarios passing
# against the copy.
#
# Each scenario runs real PyPSA solves, one for each of ten years. The grid is under the load,
# so each year builds solar and a battery, and the battery of the first year retires in the
# sixth.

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
    And the run in the service built a battery in every year, and retired the first one
