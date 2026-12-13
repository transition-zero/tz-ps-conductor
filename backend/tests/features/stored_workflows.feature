# Bound to tests/steps/stored_workflows.py and run by tests/test_features.py.
#
# The proving workflow of milestone 1, and the one of milestone 2, saved through the HTTP API.
# The step module builds a copy of each with the fluent API: the workflow of
# docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb, and the workflow of
# docs/examples/workflow/solve_the_data_centre_one_year_at_a_time.ipynb. So the code the API
# answers is compared against the text that same workflow writes. Nothing ties a copy to its
# notebook: a change to the notebook's builder cell leaves these scenarios passing against
# the copy.

Feature: Keeping a proving workflow in a project

  Background:
    Given a running API against an empty warehouse
    And project "Demo" exists

  Scenario: The stored workflow reads back as the Python code the fluent API makes
    When the proving workflow of milestone 1 is saved as "raise-gas" in project "Demo" with the title "Raise gas by 20 MW"
    Then the API answers 201
    And the stored code is the text the fluent API writes for "raise-gas"
    And the stored version is number 1
    And the stored title is "Raise gas by 20 MW"

  Scenario: The stored ten-years workflow reads back as the Python code the fluent API makes
    When the proving workflow of milestone 2 is saved as "ten-years" in project "Demo"
    Then the API answers 201
    When "ten-years" in project "Demo" is read
    Then the API answers 200
    And the stored code is the text the fluent API writes for "ten-years"
    And the stored version is number 1

  Scenario: A save from an out-of-date copy is refused, and tells the modeller to reload
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And a modeller opens "raise-gas" in project "Demo"
    And another save of "raise-gas" in project "Demo" lands first
    When the modeller saves "raise-gas" in project "Demo" from the copy they opened
    Then the API answers 412
    And the problem is a "precondition-failed"
    And the problem detail ends "Reload it, and make the edit again."
    And "raise-gas" in project "Demo" has 2 versions

  Scenario: A restored version becomes the current version, and the history keeps every version
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And another save of "raise-gas" in project "Demo" lands first, holding another workflow
    When version 1 of "raise-gas" in project "Demo" is restored
    Then the API answers 200
    And the stored version is number 3
    And the stored title is "Raise gas by 20 MW"
    And the stored version was restored from version 1
    And the stored code is the text the fluent API writes for "raise-gas"
    And a read of "raise-gas" in project "Demo" answers version number 3
    And "raise-gas" in project "Demo" has versions 1, 2 and 3
    And a read of version 2 of "raise-gas" in project "Demo" answers the text the fluent API writes with the note

  Scenario: A workflow read answers its code and its JSON form
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    When "raise-gas" in project "Demo" is read
    Then the API answers 200
    And the stored code is the text the fluent API writes for "raise-gas"
    And the answered JSON form is the one the server writes for that workflow

  Scenario: A copy of the workflow starts its own history under its own name
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    When "raise-gas" in project "Demo" is copied as "raise-gas-fast"
    Then the API answers 201
    And the stored version is number 1
    And the stored code is the text the fluent API writes for "raise-gas-fast"
    And the stored version was copied from version 1 of "raise-gas" in project "Demo"
    And a read of "raise-gas-fast" in project "Demo" answers version number 1
    And a read of "raise-gas" in project "Demo" answers version number 1

  Scenario: A renamed workflow keeps its runs
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And a run of the stored "raise-gas" in project "Demo" has ended
    When "raise-gas" in project "Demo" is saved as "raise-gas-price"
    Then the API answers 200
    And the workflow runs of "raise-gas-price" in project "Demo" hold that run
    And the workflow runs of "raise-gas" in project "Demo" hold none
    And the workflows of project "Demo" hold no "raise-gas", and "raise-gas-price" has that run as its latest

  Scenario: A workflow with a run in progress keeps its name
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And a run of the stored "raise-gas" in project "Demo" is in progress
    When "raise-gas" in project "Demo" is saved as "raise-gas-price"
    Then the API answers 409
    And the problem is a "workflow-run-in-progress"
    And the response is served as application/problem+json
    And a read of "raise-gas" in project "Demo" answers version number 1
    And the workflow runs of "raise-gas" in project "Demo" hold that run
