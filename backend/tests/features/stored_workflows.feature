# Bound to tests/steps/stored_workflows.py and run by tests/test_features.py.
#
# The proving workflow of milestone 1, saved through the HTTP API. The workflow itself is
# the one in docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb, built
# with the fluent API in the step module, so the code the API answers is compared against
# the text that same workflow writes.

Feature: Keeping the proving workflow of milestone 1 in a project

  Background:
    Given a running API against an empty warehouse
    And project "Demo" exists

  Scenario: The stored workflow reads back as the Python code the fluent API makes
    When the proving workflow of milestone 1 is saved as "raise-gas" in project "Demo"
    Then the API answers 201
    When "raise-gas" in project "Demo" is read
    Then the API answers 200
    And the stored code is the text the fluent API writes for that workflow
    And the stored version is number 1

  Scenario: The stored ten-year workflow reads back as the Python code the fluent API makes
    When the proving workflow of milestone 2 is saved as "ten-years" in project "Demo"
    Then the API answers 201
    When "ten-years" in project "Demo" is read
    Then the API answers 200
    And the stored code is the text the fluent API writes for the ten-year workflow
    And the stored version is number 1

  Scenario: A save from an out-of-date copy is refused, and tells the modeller to reload
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And a modeller opens "raise-gas" in project "Demo"
    And another save of "raise-gas" in project "Demo" lands first
    When the modeller saves "raise-gas" in project "Demo" from the copy they opened
    Then the API answers 412
    And the problem is "precondition-failed" and its detail ends "Reload it, and make the edit again."
    And "raise-gas" in project "Demo" has 2 versions

  Scenario: A restored version becomes the current version, and the history keeps every version
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    And another save of "raise-gas" in project "Demo" lands first
    When version 1 of "raise-gas" in project "Demo" is restored
    Then the API answers 200
    And the stored version is number 3
    And the stored title is "Raise gas by 20 MW"
    And the stored code is the text the fluent API writes for that workflow
    And "raise-gas" in project "Demo" has 3 versions

  Scenario: A workflow read answers its code and its JSON form
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    When "raise-gas" in project "Demo" is read
    Then the API answers 200
    And the stored code is the text the fluent API writes for that workflow
    And the answered JSON form is the one the server writes for that workflow

  Scenario: A check answers the code the fluent API writes, and stores nothing
    When the proving workflow of milestone 1 is checked in project "Demo"
    Then the API answers 200
    And the checked code is the text the fluent API writes for that workflow
    And project "Demo" holds no workflow

  Scenario: A check places its refusal on the step and the parameter that holds it
    When a workflow whose loop takes no pass is checked in project "Demo"
    Then the API answers 200
    And the check answers no code
    And the check places its refusal on the step "raise-loop" at the parameter "max_passes"

  Scenario: The stored list holds each workflow the project stores
    Given the proving workflow of milestone 1 is stored as "raise-gas" in project "Demo"
    When the stored workflows of project "Demo" are listed
    Then the API answers 200
    And the stored list names "raise-gas"

  Scenario: The variable types carry the label a modeller reads
    When the workflow variable types are listed
    Then the API answers 200
    And no type names NetworkRef
    And the type of a saved network is labelled "Network"
