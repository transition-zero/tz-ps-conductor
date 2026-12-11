# Bound to tests/steps/api_contract_conformance.py and run by tests/test_features.py.
#
# contracts/openapi/core-api.yaml is the published contract; the app generates its own
# OpenAPI description from the routes. Nothing compared the two before, which is how the
# missing `type` member and the plain-JSON FastAPI error responses went unnoticed.

Feature: The running API matches the published contract

  Background:
    Given the published contract and the API's own description

  Scenario: Every operation the contract defines is served
    Then every path and method in the contract is served
    And each is served under the operation id the contract gives it
    And no path and method is served that the contract does not define

  Scenario: Every response status the contract documents is described
    Then every status code the contract documents is described by the app

  Scenario: Every response status the app describes is published
    Then every status code the app describes is documented by the contract

  Scenario: Every success body's media types are the app's
    Then each documented success body has the media types the app gives it

  Scenario: Every required field of a success body is present
    Then each documented success body requires the fields the contract requires

  Scenario: The contract is one document
    Then no reference in the contract leaves it

  Scenario: Every reference the app serves names a schema it files
    Then every reference in the API's own description resolves within it

  Scenario: A series value is described as an ExtendedFloat by both
    Then the contract's series values are ExtendedFloat
    And the app's series values take a number or an ExtendedFloat sentinel

  Scenario: Every request body is described as the app takes it
    Then each documented request body requires the fields the app requires
    And each documented request body admits extra members exactly where the app does

  Scenario: Every path parameter is described as the app takes it
    Then each path parameter has the type the app gives it, and no list of values the app lacks

  Scenario: Every request field is limited as the app limits it
    Then each request field has the pattern, length, format and values the app gives it

  Scenario: Every header parameter is described as the app describes it
    Then each header parameter both documents name is described the same way by both

  Scenario: Every query parameter is described as the app takes it
    Then each operation documents the query parameters the app takes, and no others
    And each query parameter is required and typed as the app requires and types it

  Scenario: A component type's display is described as the app serves it
    Then both component type bodies require a display, in the contract and in the app
    And the display's glyphs, visibilities and required fields are the app's
    And the display's section is a slug and a rank, in the contract and in the app
    And the display's parent is a string or null, in the contract and in the app

  Scenario: A solve option's group is described as the app serves it
    Then a solve option requires its group, a slug and a label, in the contract and in the app
