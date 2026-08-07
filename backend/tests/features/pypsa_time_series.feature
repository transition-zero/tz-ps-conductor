# Executable acceptance scenarios for per-timestep time series import, bound to
# tests/steps/pypsa_time_series.py and run by tests/test_features.py.
#
# Vocabulary: a Parameter carries a component's per-timestep values for one
# attribute; selectors identify the fixed coordinates distinguishing multiple
# values for the same attribute, and the PyPSA case has no selectors. TIME_SERIES
# is the one-dimensional dense indexed case over the network's timesteps.

Feature: Per-timestep time series in the framework models

  Scenario: Per-timestep series is imported
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated p_max_pu series
    When the network is imported
    Then network.timesteps has 3 entries
    And "solar" carries the p_max_pu series
    And "solar" carries a series for no other attribute

  Scenario: Timesteps of a static-only network are imported verbatim
    Given a default pypsa.Network with the single timestep "now" and no generators
    When the network is imported
    Then network.timesteps is ("now",)
    And the network has no Generator components

  Scenario: Static-only component alongside a series keeps its scalar
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated p_max_pu series
    And generator "wind" has only a static p_max_pu scalar of 0.8
    When the network is imported
    Then "solar" carries the p_max_pu series
    And "wind" carries no series and keeps its static p_max_pu of 0.8

  # p is a PyPSA Output attribute, written by a solve; only Input attributes carry series.
  Scenario: Solved output series is not imported
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated input series p_max_pu
    And a populated output series p
    When the network is imported
    Then a series exists for p_max_pu and none exists for p

  Scenario: Non-finite series survives a full dump/validate round trip
    Given an imported network whose p_max_pu series contains NaN, +inf and -inf
    When it is dumped and re-validated
    Then the result compares equal to the original
    And the non-finite values round-trip as "NaN", "Infinity", "-Infinity"
    And model_dump() stays valid JSON (allow_nan=False rejects a bare NaN/inf)
