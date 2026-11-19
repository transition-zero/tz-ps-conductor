# Bound to tests/steps/workflow_network_variables.py, with wordings from workflow_runs.py, and
# run by tests/test_features.py.
#
# The proving network is the PyPSA network that workflow_infeasibility_diagnostics.feature
# describes.

Feature: Network variables of a workflow

  Scenario: A run refuses a network of another framework than its network variable, before any step runs
    Given the proving network with 110 MW of gas
    When the one-solve workflow, whose network variable "base" is a calliope network, starts with the proving network
    Then the workflow call is refused with "FrameworkMismatchError", with a message that names "calliope"
    And the workflow run store holds no run
    And the proving network has one version only

  Scenario: A workflow refuses a variable of the type NetworkRef, and names add_network_variable
    When a workflow adds the variable "base" of the type NetworkRef
    Then the workflow call is refused with "UnsupportedVariableTypeError", with a message that names "add_network_variable"
