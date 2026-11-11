# Bound to tests/steps/workflow_run_graph.py and run by tests/test_features.py.
#
# A Given that stores a run writes the generated code of its workflow to the object store
# and the run to the workflow run store, as the process that starts a run writes them, so a
# scenario chooses the status and the steps of its run.

Feature: Reading the graph of a workflow run, and the status of each node

  Background:
    Given a running API against an empty warehouse

  Scenario: The graph of a run answers its JSON form, its code, its step descriptions and its values
    Given workflow run "watched" of the raise-gas workflow is stored in project "Demo"
    When the graph of workflow run "watched" is read
    Then the API answers 200
    And the graph names workflow run "watched" of "raise-gas" in project "Demo"
    And the graph holds the JSON form of the raise-gas workflow
    And the graph holds the code that workflow run "watched" stored
    And the graph describes the steps "workflow.load, workflow.check, workflow.solve, workflow.change, workflow.save" as this server installs them
    And the graph holds the values that workflow run "watched" stored

  Scenario: A run whose step package the server does not install answers 409 with the reason
    Given workflow run "foreign" of a workflow whose step module no package announces is stored
    When the graph of workflow run "foreign" is read
    Then the API answers 409
    And the problem is a "workflow-run-unreadable"
    And the problem title reads "The server cannot read the code of this run"
    And the problem detail says "no tz_ps_workflow.steps entry point announces the module 'absent_steps.steps'"
    And the problem holds no code

  Scenario: A run whose stored code is gone answers 409 with the reason
    Given workflow run "gone" of "raise-gas" in project "Demo" is queued
    When the graph of workflow run "gone" is read
    Then the API answers 409
    And the problem is a "workflow-run-unreadable"
    And the problem detail says "the object store holds no module under the run's code hash"

  Scenario: A run whose graph holds a value that the JSON form cannot hold answers 409 with the reason
    Given workflow run "keyed" of a workflow that describes a network with a dict whose key is 1 is stored
    When the graph of workflow run "keyed" is read
    Then the API answers 409
    And the problem is a "workflow-run-unreadable"
    And the problem detail says "step 'describe', argument 'description', holds the dict key 1, and a key of the JSON form is a str"

  Scenario: The nodes of a run answer the status of each step, loop and pass, and no finished-when test
    Given workflow run "watched" of the raise-gas workflow is stored in project "Demo"
    And workflow run "watched" starts
    And workflow run "watched" records these steps
      | step_key           | status     | error_type | error_message | detail                      |
      | load               | succeeded  |            |               |                             |
      | check-gas          | succeeded  |            |               |                             |
      | raise-loop         | running    |            |               |                             |
      | raise-loop/1       | infeasible |            |               | the load exceeds the supply |
      | raise-loop/1/solve | infeasible |            |               | the load exceeds the supply |
      | raise-loop/1/raise | succeeded  |            |               |                             |
      | raise-loop/2       | running    |            |               |                             |
      | raise-loop/2/solve | running    |            |               |                             |
    When the nodes of workflow run "watched" are read
    Then the API answers 200
    And the nodes read the run as "running"
    And the node listing reads
      | step_key           | step_id    | passes | status      | detail                      |
      | load               | load       |        | succeeded   |                             |
      | check-gas          | check-gas  |        | succeeded   |                             |
      | raise-loop         | raise-loop |        | running     |                             |
      | raise-loop/1/solve | solve      | 1      | infeasible  | the load exceeds the supply |
      | raise-loop/1/raise | raise      | 1      | succeeded   |                             |
      | raise-loop/2/solve | solve      | 2      | running     |                             |
      | raise-loop/2/raise | raise      | 2      | not_started |                             |
      | save               | save       |        | not_started |                             |
    And the pass listing reads
      | loop_key   | passes | status     | detail                      |
      | raise-loop | 1      | infeasible | the load exceeds the supply |
      | raise-loop | 2      | running    |                             |

  Scenario: The reason of a failed node is its error message
    Given workflow run "broken" of the raise-gas workflow is stored in project "Demo"
    And workflow run "broken" starts
    And workflow run "broken" records these steps
      | step_key  | status    | error_type       | error_message                        | detail |
      | load      | succeeded |                  |                                      |        |
      | check-gas | failed    | CheckFailedError | the network holds no Generator 'gas' |        |
    And workflow run "broken" ends "failed"
    When the nodes of workflow run "broken" are read
    Then the API answers 200
    And the nodes read the run as "failed"
    And the node listing reads
      | step_key           | step_id    | passes | status      | detail                               |
      | load               | load       |        | succeeded   |                                      |
      | check-gas          | check-gas  |        | failed      | the network holds no Generator 'gas' |
      | raise-loop         | raise-loop |        | not_started |                                      |
      | raise-loop/1/solve | solve      | 1      | not_started |                                      |
      | raise-loop/1/raise | raise      | 1      | not_started |                                      |
      | save               | save       |        | not_started |                                      |

  Scenario: A node in the path of a condition that the run did not take reads skipped
    Given workflow run "branched" of a workflow whose condition chooses a cheaper or a dearer gas cost is stored
    And workflow run "branched" starts
    And workflow run "branched" records these steps
      | step_key | status    | error_type | error_message | detail |
      | load     | succeeded |            |               |        |
      | count    | succeeded |            |               |        |
      | cheaper  | succeeded |            |               |        |
    And workflow run "branched" ends "succeeded"
    When the nodes of workflow run "branched" are read
    Then the API answers 200
    And the nodes read the run as "succeeded"
    And the node listing reads
      | step_key | step_id | passes | status    | detail |
      | load     | load    |        | succeeded |        |
      | count    | count   |        | succeeded |        |
      | is-many  | is-many |        | succeeded |        |
      | cheaper  | cheaper |        | succeeded |        |
      | dearer   | dearer  |        | skipped   |        |

  Scenario: A second poll of the nodes answers 304 while nothing changed
    Given workflow run "watched" of the raise-gas workflow is stored in project "Demo"
    And workflow run "watched" records these steps
      | step_key | status  | error_type | error_message | detail |
      | load     | running |            |               |        |
    When the nodes of workflow run "watched" are read
    And the nodes of workflow run "watched" are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused

  Scenario: A poll of the nodes after a step changed answers the new statuses, with another ETag
    Given workflow run "watched" of the raise-gas workflow is stored in project "Demo"
    And workflow run "watched" records these steps
      | step_key | status  | error_type | error_message | detail |
      | load     | running |            |               |        |
    When the nodes of workflow run "watched" are read
    And workflow run "watched" records these steps
      | step_key | status    | error_type | error_message | detail |
      | load     | succeeded |            |               |        |
    And the nodes of workflow run "watched" are read again with the ETag they were served
    Then the API answers 200
    And the ETag is not the one the first read was served
    And node "load" reads "succeeded"

  Scenario: The nodes of a run whose step package the server does not install answer 409
    Given workflow run "foreign" of a workflow whose step module no package announces is stored
    When the nodes of workflow run "foreign" are read
    Then the API answers 409
    And the problem is a "workflow-run-unreadable"
    And the problem detail says "no tz_ps_workflow.steps entry point announces the module 'absent_steps.steps'"
