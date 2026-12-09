# Bound to tests/steps/method_preconditions.py and run by tests/test_features.py. The
# running API is api_lifecycle's, and the refusal to read a series' values is
# network_version_comparisons'.
#
# 600 timesteps is past the 512 values a stored version keeps in its document, so the
# series is held apart from it.

Feature: A method warns of what a run on a network's version may not do as a user expects

  Scenario Outline: Optimise warns of a generator's set point series without reading its values on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" whose generator holds a long p_set series
    When reading a series' values is refused from here on
    And the methods of network "baseline" of "acme" are read
    Then the API answers 200
    And network method "optimize" warns "dispatch_fixed"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
