# Bound to tests/steps/workflow_step_list.py and run by tests/test_features.py.
#
# The list comes from the step registry of the running server, so the steps of tz_ps_testing
# are in it: that package announces a tz_ps_workflow.steps entry point, as any step package
# a modeller installs does. The ETag steps are the ones framework_description.py defines, so
# this module shares its framework_read_context.

Feature: Reading the list of steps that the server installs

  Background:
    Given a running API against an empty warehouse

  Scenario: The step list holds each built-in step with its help text
    When the workflow steps are listed
    Then the API answers 200
    And the step list holds "workflow.load, workflow.check, workflow.change, workflow.calculate, workflow.solve, workflow.save"
    And step "workflow.solve" reads label "Solve", group "Model" and package "tz-ps-workflow"
    And step "workflow.solve" describes itself as "Solves the network and gives the solved network and its objective. A failed solve stops the run, except an infeasible solve when on_infeasible is CONTINUE."

  Scenario: A step of another installed package is listed too
    When the workflow steps are listed
    Then the step list holds "testing.load, testing.save"
    And step "testing.load" reads its package as "tz-ps-testing"

  Scenario: Each step lists the kind of every parameter and of its output
    When the workflow steps are listed
    Then the parameters of step "workflow.solve" read
      | name          | kind    | is_required | is_keyword_only | is_optional | default |
      | net           | network | true        | false           | false       |         |
      | on_infeasible | enum    | false       | false           | false       | fail    |
      | params        | mapping | false       | false           | true        | null    |
    And the parameter "on_infeasible" of step "workflow.solve" allows "fail, continue"
    And the output of step "workflow.solve" is a "model" whose fields read "is_feasible, detail, objective, run_id, network"
    And the output of step "workflow.load" is a "network"

  Scenario: One parameter of each shape names its kind
    When the workflow steps are listed
    Then the parameter "version" of step "workflow.load" is a "network_ref"
    And the parameter "attributes" of step "workflow.change" is a "attribute_changes"
    And the parameter "bound" of step "workflow.update_constraint" is a "bound_change"
    And the parameter "expression" of step "workflow.calculate" is a "expression"
    And the parameter "has_component" of step "workflow.check" is a "model"

  Scenario: A step whose parameter is outside the vocabulary is listed and cannot be edited
    When the workflow steps are listed
    Then every built-in step can be edited
    And step "testing.set_description" cannot be edited
    And the parameter "description" of step "testing.set_description" is a "unknown"

  Scenario Outline: The list revalidated with the <form> ETag it was served answers 304
    When the workflow steps are listed
    Then the response must be revalidated before it is reused
    When the workflow steps are listed again with the <form> ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served

    Examples:
      | form   |
      | strong |
      | weak   |

  Scenario: The list revalidated with an ETag it was not served answers the body
    When the workflow steps are listed with the ETag '"sha256:stale"'
    Then the API answers 200
    And the step list holds "workflow.load"
