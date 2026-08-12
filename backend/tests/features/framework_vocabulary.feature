# Bound to tests/steps/framework_vocabulary.py and run by tests/test_features.py.
#
# These drive the Python API, not HTTP: the behaviour belongs to tz_ps_models and
# tz_ps_solver_pypsa, so a regression should report there rather than as an API failure.

Feature: Naming a component type, a framework, and the snapshot a solve ran against

  Scenario: A component type the framework does not declare is refused by name
    Given the registered PyPSA framework
    When component type "widgets" is required of it
    Then the refusal is an unknown component type

  Scenario: The plural URI spelling is not the data model's spelling
    Given the registered PyPSA framework
    When component type "buses" is required of it
    Then the refusal is an unknown component type
    But the framework declares "Bus" with the list name "buses"

  Scenario: A framework nobody registered is refused by name
    When framework "acme-fw" is fetched
    Then the refusal is an unknown framework
    And the refusal is still a KeyError

  Scenario: A solved network carries the snapshot it was solved against
    Given a single-snapshot dispatch network
    When it is solved through PyPSA
    Then the solved network is indexed by the snapshot "now"
