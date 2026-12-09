Feature: Scenarios that run under one protocol only

  @python_only
  Scenario: A scenario for the Python API only
    Given the scenario has a DSL

  @http_only
  Scenario: A scenario for the HTTP API only
    Given the scenario has a DSL
