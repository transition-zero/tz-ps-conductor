# Bound to tests/steps/workflow_step_previews_and_saves.py and run by tests/test_features.py.
#
# A Given that writes a preview writes it where the engine writes one, so a scenario reads a
# preview without running a workflow. The save scenarios run the one-solve workflow of
# workflow_single_solve.feature. That workflow's own save step writes a row too, so the
# listing holds two saves.

Feature: Previews, saves and saved versions through the HTTP API

  Background:
    Given a running API against an empty warehouse

  Scenario: The preview of a step answers its tables and their row counts
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" ends "succeeded"
    And workflow run "first" has a preview of the step "years/8/solve"
    When the preview of the step "years/8/solve" of workflow run "first" is read
    Then the API answers 200
    And the preview holds the table "Generator" with 2 of 25 rows
    And the preview reads the objective "NaN"

  Scenario: A step that ended with no output has no preview
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" ends "succeeded"
    When the preview of the step "load" of workflow run "first" is read
    Then the API answers 404
    And the problem is a "step-preview-not-found"

  Scenario: A preview of a run whose outputs the cache deleted answers 410
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "first" ends "succeeded"
    And workflow run "first" has a preview of the step "years/8/solve"
    And the cache deletes the outputs of workflow run "first"
    When the preview of the step "years/8/solve" of workflow run "first" is read
    Then the API answers 410
    And the problem is a "step-output-expired"

  Scenario: A save of a solve's output writes a network that names the run and the step
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "solve" is saved as the new network "data-centre-160"
    Then the API answers 201
    And the saved network is "Demo" / "data-centre-160"
    And the versions of "data-centre-160" name the run's step "solve"

  Scenario: The saved versions of a workflow name the run and the step of each
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "solve" is saved as the new network "data-centre-160"
    And the saved versions of the workflow "one-solve" in project "Demo" are listed
    Then the API answers 200
    And the saved versions name the steps "save" and "solve"

  Scenario: A save of the output of a step that is not a solve writes a network
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "load" is saved as the new network "data-centre-160"
    Then the API answers 201
    And the saved network is "Demo" / "data-centre-160"

  Scenario: A save of an output whose network an older release deleted answers 409
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the network of the step "load" of the run is gone
    And the output of the step "load" is saved as the new network "data-centre-160"
    Then the API answers 409
    And the problem is a "step-output-not-kept"

  Scenario: A save that names no target is refused
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "solve" is saved with no target
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario: A save that names a version for a new network is refused, not a server fault
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "solve" is saved as the new network "data-centre-160" at a version
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario: A save back to an unassigned network reads the project the API gave
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "solve" is saved as the new network "data-centre-160" in the unassigned project
    Then the API answers 201
    And the saved network is "_unassigned" / "data-centre-160"

  Scenario: A save of an output that holds no network answers 422
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "save" is saved as the new network "data-centre-160"
    Then the API answers 422
    And the problem is a "network-not-in-output"

  Scenario: A save of a step that recorded no output answers 404
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the output of the step "no-such-step" is saved as the new network "data-centre-160"
    Then the API answers 404
    And the problem is a "step-output-not-recorded"

  Scenario: A save from a run whose outputs the cache deleted answers 410
    Given the proving network with 110 MW of gas
    When the one-solve workflow runs to its end
    And the cache deletes the outputs of the run
    And the output of the step "solve" is saved as the new network "data-centre-160"
    Then the API answers 410
    And the problem is a "step-output-expired"

  Scenario: A workflow that saved nothing answers an empty page
    When the saved versions of the workflow "one-solve" in project "Demo" are listed
    Then the API answers 200
    And the saved versions hold no save
