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

  Scenario: The graph of a run of the ten-year workflow answers its loop over a list in the JSON form
    Given workflow run "ten" of the ten-years workflow is stored in project "Demo"
    When the graph of workflow run "ten" is read
    Then the API answers 200
    And the graph holds the JSON form of the ten-years workflow

  Scenario: The nodes of a run from a step after a loop answer each pass of the loop it reuses
    Given workflow run "first" of the raise-gas workflow is stored in project "Demo"
    And workflow run "first" records these steps
      | step_key           | status    | error_type | error_message | detail |
      | load               | succeeded |            |               |        |
      | check-gas          | succeeded |            |               |        |
      | raise-loop         | succeeded |            |               |        |
      | raise-loop/1       | succeeded |            |               |        |
      | raise-loop/1/solve | succeeded |            |               |        |
      | raise-loop/1/raise | succeeded |            |               |        |
      | raise-loop/2       | succeeded |            |               |        |
      | raise-loop/2/solve | succeeded |            |               |        |
      | save               | succeeded |            |               |        |
    And workflow run "again" of the raise-gas workflow is stored from step "save" of workflow run "first" in project "Demo"
    And workflow run "again" starts
    And workflow run "again" records these steps
      | step_key   | status  | error_type | error_message | detail | reused_from_run_id |
      | load       | reused  |            |               |        | first              |
      | check-gas  | reused  |            |               |        | first              |
      | raise-loop | reused  |            |               |        | first              |
      | save       | running |            |               |        |                    |
    When the nodes of workflow run "again" are read
    Then the API answers 200
    And the nodes read the run as "running"
    And node "raise-loop/2/solve" reads "reused"
    And the pass listing reads
      | loop_key   | passes | status | detail |
      | raise-loop | 1      | reused |        |
      | raise-loop | 2      | reused |        |

  Scenario: The nodes of a run with a function answer the call and each step of its function at the call's key
    Given the proving network "short-of-supply" in project "Demo", whose gas the top-up workflow tops up
    And the top-up workflow, whose function adds gas, is stored in project "Demo"
    When the top-up workflow runs through the HTTP API on "short-of-supply" to its end as workflow run "topped"
    And the nodes of workflow run "topped" are read
    Then the API answers 200
    And the response is served as application/json
    And the nodes read the run as "succeeded"
    And node "head-start" reads "succeeded"
    And node "head-start/add-gas-change" reads "succeeded"
    And node "top-up-loop/1/top-up/add-gas-change" reads "succeeded"
    When the graph of workflow run "topped" is read
    Then the API answers 200
    And the response is served as application/json
    And the graph holds the JSON form of the top-up workflow
    When the preview of the step "head-start" of workflow run "topped" is read
    Then the API answers 200
    And the response is served as application/json
    And the preview holds the table "Generator" with 1 of 1 rows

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

  Scenario: Before a loop over a list starts, the nodes answer its body for pass 1 and no pass of it
    Given workflow run "ten" of the ten-years workflow is stored in project "Demo"
    And workflow run "ten" starts
    And workflow run "ten" records these steps
      | step_key      | status    | error_type | error_message | detail |
      | load          | succeeded |            |               |        |
      | years-of-base | running   |            |               |        |
    When the nodes of workflow run "ten" are read
    Then the API answers 200
    And the node listing reads
      | step_key           | step_id       | passes | status      | detail |
      | load               | load          |        | succeeded   |        |
      | years-of-base      | years-of-base |        | running     |        |
      | years              | years         |        | not_started |        |
      | years/1/cut-year   | cut-year      | 1      | not_started |        |
      | years/1/solve      | solve         | 1      | not_started |        |
      | years/1/carry      | carry         | 1      | not_started |        |
      | years/1/grow-load  | grow-load     | 1      | not_started |        |
    And the pass listing reads
      | loop_key | passes | status | detail | item |

  Scenario: Each pass of a loop over a list that started answers its item
    Given workflow run "ten" of the ten-years workflow is stored in project "Demo"
    And workflow run "ten" starts
    And workflow run "ten" records these steps
      | step_key         | status    | error_type | error_message | detail | item |
      | load             | succeeded |            |               |        |      |
      | years-of-base    | succeeded |            |               |        |      |
      | years            | running   |            |               |        |      |
      | years/1          | succeeded |            |               |        | 2025 |
      | years/1/cut-year | succeeded |            |               |        |      |
      | years/2          | running   |            |               |        | 2026 |
      | years/2/cut-year | running   |            |               |        |      |
    When the nodes of workflow run "ten" are read
    Then the API answers 200
    And the pass listing reads
      | loop_key | passes | status    | detail | item |
      | years    | 1      | succeeded |        | 2025 |
      | years    | 2      | running   |        | 2026 |

  Scenario: Each node of a pass that a run from a step reused reads reused
    Given workflow run "again" of the ten-years workflow is stored in project "Demo"
    And workflow run "again" starts
    And workflow run "again" records these steps
      | step_key          | status    | error_type | error_message | detail | item |
      | load              | reused    |            |               |        |      |
      | years-of-base     | succeeded |            |               |        |      |
      | years             | succeeded |            |               |        |      |
      | years/1           | reused    |            |               |        | 2025 |
      | years/2           | succeeded |            |               |        | 2026 |
      | years/2/cut-year  | succeeded |            |               |        |      |
      | years/2/solve     | succeeded |            |               |        |      |
      | years/2/carry     | succeeded |            |               |        |      |
      | years/2/grow-load | succeeded |            |               |        |      |
    And workflow run "again" ends "succeeded"
    When the nodes of workflow run "again" are read
    Then the API answers 200
    And the node listing reads
      | step_key          | step_id       | passes | status    | detail |
      | load              | load          |        | reused    |        |
      | years-of-base     | years-of-base |        | succeeded |        |
      | years             | years         |        | succeeded |        |
      | years/1/cut-year  | cut-year      | 1      | reused    |        |
      | years/1/solve     | solve         | 1      | reused    |        |
      | years/1/carry     | carry         | 1      | reused    |        |
      | years/1/grow-load | grow-load     | 1      | reused    |        |
      | years/2/cut-year  | cut-year      | 2      | succeeded |        |
      | years/2/solve     | solve         | 2      | succeeded |        |
      | years/2/carry     | carry         | 2      | succeeded |        |
      | years/2/grow-load | grow-load     | 2      | succeeded |        |
    And the pass listing reads
      | loop_key | passes | status    | detail | item |
      | years    | 1      | reused    |        | 2025 |
      | years    | 2      | succeeded |        | 2026 |

  Scenario: A run that stopped after a pass reads stopped, with the loop that it stopped in
    Given workflow run "first-part" of the ten-years workflow is stored in project "Demo"
    And workflow run "first-part" starts
    And workflow run "first-part" records these steps
      | step_key          | status    | error_type | error_message | detail | item |
      | load              | succeeded |            |               |        |      |
      | years-of-base     | succeeded |            |               |        |      |
      | years             | stopped   |            |               |        |      |
      | years/1           | succeeded |            |               |        | 2025 |
      | years/1/cut-year  | succeeded |            |               |        |      |
      | years/1/solve     | succeeded |            |               |        |      |
      | years/1/carry     | succeeded |            |               |        |      |
      | years/1/grow-load | succeeded |            |               |        |      |
    And workflow run "first-part" ends "stopped", noted "after 'years/1'"
    When the nodes of workflow run "first-part" are read
    Then the API answers 200
    And the nodes read the run as "stopped"
    And node "years" reads "stopped"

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
