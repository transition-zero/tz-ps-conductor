# Bound to tests/steps/api_problem_documents.py and run by tests/test_features.py.
#
# RFC 9457: `type` is the identifier a client matches on and is a relative reference
# `/problems/<slug>`; `title` is prose. The body's `status` repeats the HTTP status so
# that software reading only one of the two still behaves correctly.

Feature: Every API error is an RFC 9457 problem document

  Scenario Outline: <case> is reported as <status> <slug>
    Given an API to send failing requests to
    When the request that provokes <case> is sent
    Then the failure is <status>
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/<slug>"
    And the failure status in the body is <status>
    And the failure instance is a urn:uuid

    Examples:
      | case                                    | status | slug                   |
      | an unknown project                      | 404    | project-not-found      |
      | an unknown network                      | 404    | network-not-found      |
      | an unknown run                          | 404    | run-not-found          |
      | a framework this deployment lacks       | 422    | unknown-framework      |
      | a component type nothing declares       | 422    | unknown-component-type |
      | a body naming a different type          | 422    | component-type-mismatch |
      | a component already in the network      | 409    | component-exists       |
      | a network name already in the project   | 409    | network-exists         |
      | a project name already in the warehouse | 409    | project-exists         |
      | results asked for before the run ends   | 409    | run-unfinished         |
      | a body that does not parse              | 422    | validation-failed      |
      | a path with no route                    | 404    | not-found              |
      | a method the path does not serve        | 405    | method-not-allowed     |

  # These three are the responses FastAPI writes itself, which were plain
  # application/json with a bare detail before this feature existed.
  Scenario: A body that fails validation reports each field separately
    Given an API to send failing requests to
    When the request that provokes a body that does not parse is sent
    Then the failure lists the field that failed

  Scenario: An error the app does not map says nothing about itself
    Given an API whose warehouse raises an error nobody mapped
    When the request that provokes an unmapped failure is sent
    Then the failure is 500
    And the failure type reads "/problems/internal-error"
    And the failure detail names no exception
