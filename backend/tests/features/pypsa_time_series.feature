# Documentation only: this feature file is NOT executed.
#
# It mirrors the real-PyPSA acceptance tests in
# tests/test_import_pypsa.py::TestImportPypsaNetworkDynamics one-for-one, so the
# adoption of executable BDD (pytest-bdd) is a mechanical conversion: each
# scenario below already has a matching test, and each test body already carries
# Given/When/Then structure. Executable BDD tooling is tracked as its own issue.
#
# Vocabulary: a Parameter carries a component's per-timestep values for one
# attribute; selectors identify the fixed coordinates distinguishing multiple
# values for the same attribute, and the PyPSA case has no selectors. TIME_SERIES
# is the one-dimensional dense indexed case over the network's timesteps.

Feature: Per-timestep time series in the framework models

  # test: TestImportPypsaNetworkDynamics::test_per_timestep_series_is_imported
  Scenario: Per-timestep series is imported
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated p_max_pu series
    When the network is imported
    Then network.timesteps has 3 entries
    And get_series for ("solar", Generator, "p_max_pu") returns the series values
    And series_for ("solar", Generator) is ["p_max_pu"]

  # test: TestImportPypsaNetworkDynamics::test_timesteps_of_a_static_only_network_are_imported_verbatim
  Scenario: Timesteps of a static-only network are imported verbatim
    Given a default pypsa.Network with the single timestep "now" and no generators
    When the network is imported
    Then network.timesteps is ("now",)
    And the network has no Generator components

  # test: TestImportPypsaNetworkDynamics::test_static_only_component_alongside_a_series_keeps_its_scalar
  Scenario: Static-only component alongside a series keeps its scalar
    Given generator "solar" has a populated p_max_pu series
    And generator "wind" has only a static p_max_pu scalar of 0.8
    When the network is imported
    Then "solar" carries the p_max_pu series
    And "wind" carries no series and keeps its static p_max_pu of 0.8

  # test: TestImportPypsaNetworkDynamics::test_solved_output_series_is_not_imported
  Scenario: Solved output series is not imported
    Given generator "solar" has a populated input series p_max_pu
    And a populated output series p
    When the network is imported
    Then a series exists for p_max_pu and none exists for p

  # test: TestImportPypsaNetworkDynamics::test_non_finite_series_survives_a_full_dump_validate_round_trip
  Scenario: Non-finite series survives a full dump/validate round trip
    Given an imported network whose p_max_pu series contains NaN, +inf and -inf
    When it is dumped and re-validated
    Then the result compares equal to the original
    And the non-finite values round-trip as "NaN", "Infinity", "-Infinity"
    And model_dump() stays valid JSON (allow_nan=False rejects a bare NaN/inf)
