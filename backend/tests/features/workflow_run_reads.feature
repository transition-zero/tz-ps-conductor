# Bound to tests/steps/workflow_run_reads.py and run by tests/test_features.py.
#
# A Given that names a workflow run writes it to the workflow run store, as the process that
# starts a run writes it, so a scenario chooses its status and its steps. The run of a second
# process is a real run, which that process starts on the storage root of the API.

Feature: Reading the workflow runs of a project, and one run with its steps

  Background:
    Given a running API against an empty warehouse

  Scenario: The runs of a project are listed newest first, with their names and statuses
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "elsewhere" of "raise-gas" in project "Other" is queued
    And workflow run "second" of "price-check" in project "Demo" is queued
    And workflow run "first" starts
    And workflow run "first" ends "failed", noted "the run could not start: no step"
    When the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing reads
      | run    | name        | project | status | note                            |
      | second | price-check | Demo    | queued |                                 |
      | first  | raise-gas   | Demo    | failed | the run could not start: no step |

  Scenario: The total counts the runs of the project across every page
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "elsewhere" of "raise-gas" in project "Other" is queued
    And workflow run "third" of "raise-gas" in project "Demo" is queued
    When the workflow runs of project "Demo" are listed with "limit=1&offset=1"
    Then the API answers 200
    And the workflow run listing reads
      | run    | name      | project | status | note |
      | second | raise-gas | Demo    | queued |      |
    And the run listing reports 3 runs in total, at limit 1 and offset 1

  Scenario: A project that the warehouse does not hold lists no workflow run
    Given workflow run "elsewhere" of "raise-gas" in project "Other" is queued
    When the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing holds no run
    And the run listing reports 0 runs in total, at limit 50 and offset 0

  Scenario: The workflow runs of the unassigned project are listed as _unassigned
    Given workflow run "unassigned" of "raise-gas" in the unassigned project is queued
    And workflow run "assigned" of "raise-gas" in project "Demo" is queued
    When the workflow runs of project "_unassigned" are listed
    Then the API answers 200
    And the workflow run listing reads
      | run        | name      | project     | status | note |
      | unassigned | raise-gas | _unassigned | queued |      |

  Scenario: A run that another process started on the same storage is in the list of its project
    When a second process on the same storage runs "load-base" in project "Demo" to its end
    And the workflow runs of project "Demo" are listed
    Then the API answers 200
    And the workflow run listing reads
      | run            | name      | project | status    | note |
      | second process | load-base | Demo    | succeeded |      |

  Scenario: The workflows of a project are listed newest first, each with its latest run
    Given workflow run "first" of "raise-gas" in project "Demo" is queued
    And workflow run "price" of "price-check" in project "Demo" is queued
    And workflow run "elsewhere" of "raise-gas" in project "Other" is queued
    And workflow run "second" of "raise-gas" in project "Demo" is queued
    And workflow run "second" starts
    When the workflows of project "Demo" are listed
    Then the API answers 200
    And the workflow listing reads
      | workflow    | latest run | status  |
      | raise-gas   | second     | running |
      | price-check | price      | queued  |

  Scenario: A project that no workflow run names lists no workflow
    Given workflow run "elsewhere" of "raise-gas" in project "Other" is queued
    When the workflows of project "Demo" are listed
    Then the API answers 200
    And the workflow listing holds no workflow

  Scenario: One run reads its name, its project, its status and its times
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" starts
    And workflow run "watched" ends "succeeded"
    When workflow run "watched" is read
    Then the API answers 200
    And the workflow run reads as "raise-gas" of "Demo", "succeeded", with no note
    And the workflow run reads the times that the store holds for it

  Scenario: A live run that a cancel waits on reads the note "cancel requested"
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" starts
    And a cancel of workflow run "watched" is requested
    When workflow run "watched" is read
    Then the API answers 200
    And the workflow run reads as "raise-gas" of "Demo", "running", noted "cancel requested"

  Scenario: A run that the store held before runs named their project reads with no name and no project
    Given workflow run "old" is recorded with no project and no workflow name
    When workflow run "old" is read
    Then the API answers 200
    And the workflow run reads with no name and no project

  Scenario: The steps of a run are listed in the order that the store first held them
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" records these steps
      | step_key           | status     | error_type | error_message | detail                      |
      | load               | succeeded  |            |               |                             |
      | check-gas          | succeeded  |            |               |                             |
      | raise-loop         | running    |            |               |                             |
      | raise-loop/1/solve | infeasible |            |               | the load exceeds the supply |
      | raise-loop/1/raise | succeeded  |            |               |                             |
      | raise-loop/2/solve | running    |            |               |                             |
    When the steps of workflow run "watched" are listed
    Then the API answers 200
    And the step listing reads
      | step_key           | status     | detail                      |
      | load               | succeeded  |                             |
      | check-gas          | succeeded  |                             |
      | raise-loop         | running    |                             |
      | raise-loop/1/solve | infeasible | the load exceeds the supply |
      | raise-loop/1/raise | succeeded  |                             |
      | raise-loop/2/solve | running    |                             |
    And each listed step reads the times that it was recorded with

  Scenario: The steps of a run from a step read the item of each pass and the run that recorded it
    Given workflow run "earlier" of "ten-years" in project "Demo" is queued
    And workflow run "again" of "ten-years" in project "Demo" is queued
    And workflow run "again" records these steps
      | step_key      | status    | error_type | error_message | detail | item | reused_from_run_id |
      | load          | reused    |            |               |        |      | earlier            |
      | years         | running   |            |               |        |      |                    |
      | years/1       | reused    |            |               |        | 2025 | earlier            |
      | years/2       | succeeded |            |               |        | 2026 |                    |
      | years/2/solve | succeeded |            |               |        |      |                    |
    When the steps of workflow run "again" are listed
    Then the API answers 200
    And the step listing reads the item and the earlier run of each step
      | step_key      | item | reused from |
      | load          |      | earlier     |
      | years         |      |             |
      | years/1       | 2025 | earlier     |
      | years/2       | 2026 |             |
      | years/2/solve |      |             |

  Scenario: The reason of a failed step is its error message
    Given workflow run "broken" of "raise-gas" in project "Demo" is queued
    And workflow run "broken" records these steps
      | step_key  | status    | error_type       | error_message                        | detail |
      | load      | succeeded |                  |                                      |        |
      | check-gas | failed    | CheckFailedError | the network holds no Generator 'gas' |        |
    When the steps of workflow run "broken" are listed
    Then the API answers 200
    And the step listing reads
      | step_key  | status    | detail                               |
      | load      | succeeded |                                      |
      | check-gas | failed    | the network holds no Generator 'gas' |

  Scenario: The total counts the steps of the run across every page
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" records these steps
      | step_key           | status    | error_type | error_message | detail |
      | load               | succeeded |            |               |        |
      | check-gas          | succeeded |            |               |        |
      | raise-loop         | running   |            |               |        |
      | raise-loop/1/solve | running   |            |               |        |
    When the steps of workflow run "watched" are listed with "limit=2&offset=1"
    Then the API answers 200
    And the step listing reads
      | step_key   | status    | detail |
      | check-gas  | succeeded |        |
      | raise-loop | running   |        |
    And the step listing reports 4 steps in total, at limit 2 and offset 1

  Scenario: A second poll of the steps answers 304 while nothing changed
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" records these steps
      | step_key | status  | error_type | error_message | detail |
      | load     | running |            |               |        |
    When the steps of workflow run "watched" are listed
    And the steps of workflow run "watched" are listed again with the ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused

  Scenario: A poll of the steps after a step changed answers the new page, with another ETag
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    And workflow run "watched" records these steps
      | step_key | status  | error_type | error_message | detail |
      | load     | running |            |               |        |
    When the steps of workflow run "watched" are listed
    And workflow run "watched" records these steps
      | step_key | status    | error_type | error_message | detail |
      | load     | succeeded |            |               |        |
    And the steps of workflow run "watched" are listed again with the ETag they were served
    Then the API answers 200
    And the ETag is not the one the first read was served
    And the step listing reads
      | step_key | status    | detail |
      | load     | succeeded |        |

  Scenario Outline: A paging query of the workflow runs outside its bounds is refused
    When the workflow runs of project "Demo" are listed with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query     |
      | limit=0   |
      | limit=201 |
      | offset=-1 |

  Scenario Outline: A paging query of the steps outside its bounds is refused
    Given workflow run "watched" of "raise-gas" in project "Demo" is queued
    When the steps of workflow run "watched" are listed with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query     |
      | limit=0   |
      | limit=201 |
      | offset=-1 |

  Scenario: The report of a collect step reads with one row for each branch
    Given workflow run "sweep" of "grid-price-sweep" in project "Demo" is queued
    And workflow run "sweep" records the report of "table"
    When the report of "table" of workflow run "sweep" is read
    Then the API answers 200
    And the report is served as application/json
    And the report reads
      | row     | status    | reason                   | price | cost_eur |
      | sweep/1 | succeeded |                          | 80.0  | 10.0     |
      | sweep/2 | failed    | the solve was infeasible | 120.0 |          |
    And the report names the columns "cost_eur"
    And the row of branch "sweep/2" collected no value

  Scenario: A step of a run that holds no report answers 404
    Given workflow run "sweep" of "grid-price-sweep" in project "Demo" is queued
    When the report of "no-such-step" of workflow run "sweep" is read
    Then the API answers 404
    And the problem is served as application/problem+json
    And the problem is a "workflow-report-not-found"

  Scenario: A report of a run that nobody started answers 404
    When the report of "table" of workflow run "no-such-run" is read
    Then the API answers 404
    And the problem is served as application/problem+json
    And the problem is a "workflow-run-not-found"
  Scenario: An ended run says the day it is kept until
    Given workflow run "ended" of "raise-gas" in project "Demo" is queued
    And workflow run "ended" starts
    And workflow run "ended" ends "succeeded"
    When workflow run "ended" is read
    Then the API answers 200
    And the run expires 30 days after it finished

  Scenario Outline: A run that has not ended is kept until nobody knows
    Given workflow run "live" of "raise-gas" in project "Demo" is queued
    And workflow run "live" <starting>
    When workflow run "live" is read
    Then the API answers 200
    And the run says when it expires: null

    Examples:
      | starting   |
      | is queued  |
      | starts     |

  Scenario: Each ended run of a listing says the day it is kept until
    Given workflow run "ended" of "raise-gas" in project "Demo" is queued
    And workflow run "ended" starts
    And workflow run "ended" ends "succeeded"
    When the workflow runs of project "Demo" are listed
    Then the API answers 200
    And each listed run that ended expires 30 days after it finished
