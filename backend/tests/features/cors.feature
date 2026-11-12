# Bound to tests/steps/cors.py and run by tests/test_features.py.

Feature: A browser page is let in only from the origins the server lists

  Scenario: A server listing no origin sends a page no CORS headers
    Given an API allowing no origin
    When the projects are listed from the origin "https://example.github.io"
    Then the API answers 200
    And the response is served as application/json
    And the response grants no origin

  Scenario: A listed origin is granted
    Given an API allowing the origin "https://example.github.io"
    When the projects are listed from the origin "https://example.github.io"
    Then the API answers 200
    And the response is served as application/json
    And the response grants the origin "https://example.github.io"

  Scenario: An origin the list does not name is not granted
    Given an API allowing the origin "https://example.github.io"
    When the projects are listed from the origin "https://elsewhere.example"
    Then the API answers 200
    And the response is served as application/json
    And the response grants no origin

  Scenario: A listed origin may preflight a POST carrying an idempotency key
    Given an API allowing the origin "https://example.github.io"
    When a POST carrying an idempotency key is preflighted from the origin "https://example.github.io"
    Then the API answers 200
    And the response grants the origin "https://example.github.io"
    And the preflight allows POST and the Idempotency-Key header
