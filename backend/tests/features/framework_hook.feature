# Bound to steps in framework_hook.py, component_batches.py, component_items.py and
# network_versions.py, and run by tests/test_features.py.
#
# A framework adds whole-network rules through Framework.list_network_problems, which
# validate_values runs beside the reference check at every save.

Feature: A framework's own network rules

  Scenario: A whole component problem is located at the batch operation that wrote it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" on a stub framework "rule-fw" whose rule refuses any component named "bad"
    When the current version of network "baseline" of "acme" is remembered as "before"
    And {"operations": [{"op": "create", "type": "buses", "name": "good"}, {"op": "create", "type": "buses", "name": "bad"}]} is sent as a batch to "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-network-values"
    And the refusal locates "operations[1].name"
    When network "baseline" of "acme" is fetched
    Then the network body is at version "before"
