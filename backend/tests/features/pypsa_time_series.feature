# Executable acceptance scenarios for per-timestep time series import, bound to
# tests/steps/pypsa_time_series.py and run by tests/test_features.py.
#
# Vocabulary: a Parameter carries a component's per-timestep values for one
# attribute.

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

  Scenario: A retyped attribute keeps its series
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated marginal_cost series
    When the network is imported
    Then "solar" carries the marginal_cost series

  # marginal_cost is typed `static or piecewise or series` in 1.3.0. The new token
  # still admits both shapes the old one did, so neither kind of value is lost.
  Scenario: A retyped attribute still takes either a scalar or a series
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated marginal_cost series
    And generator "wind" has only a static marginal_cost scalar of 42
    When the network is imported
    Then "solar" carries the marginal_cost series
    And "wind" carries no series and keeps its static marginal_cost of 42

  # 1.3.0 lets the optimiser re-tap a transformer per snapshot, so phase_shift
  # became static-or-series where it used to be a single number.
  Scenario: A transformer's phase shift varies over time
    Given a pypsa.Network with 3 hourly timesteps
    And transformer "tx" has a populated phase_shift series
    When the network is imported
    Then "tx" carries the phase_shift series

  # Transformer and TransformerType carry the same attribute name and give
  # different answers: 1.3.0 lets the optimiser re-tap a transformer per
  # snapshot, and a TransformerType is a catalogue row with nowhere to put a
  # series. Each component type declares its own answer.
  Scenario Outline: A <component type>'s <attribute> <verdict>
    Given a network on the registered PyPSA framework
    When the network is asked which of a "<component type>"'s attributes may be set per timestep
    Then "<attribute>" <verdict>

    Examples:
      | component type  | attribute     | verdict                    |
      | Generator       | p_max_pu      | may be set per timestep    |
      | Generator       | marginal_cost | may be set per timestep    |
      | Generator       | p_nom         | may not be set per timestep |
      | Bus             | v_mag_pu_set  | may be set per timestep    |
      | Bus             | v_nom         | may not be set per timestep |
      | Generator       | start_up_cost | may be set per timestep    |
      | Generator       | shut_down_cost | may be set per timestep   |
      | Link            | start_up_cost | may be set per timestep    |
      | Link            | shut_down_cost | may be set per timestep   |
      | Process         | start_up_cost | may be set per timestep    |
      | Process         | shut_down_cost | may be set per timestep   |
      | Transformer     | phase_shift   | may be set per timestep    |
      | TransformerType | phase_shift   | may not be set per timestep |

  # `p` is a flow a solve writes. It comes back one value per snapshot, and a
  # write may never set it - which is why it is absent from the list above and
  # present as an output.
  Scenario: A solved output is reported per timestep but never accepted as an input
    Given a network on the registered PyPSA framework
    When the network is asked which of a "Generator"'s attributes may be set per timestep
    Then "p" may not be set per timestep
    And the framework reports "p" as a value a solve writes, one per timestep

  # The series wins, and the static value it displaced is remembered rather than
  # discarded: take the series away and the scalar is there again.
  Scenario: A series replaces the static value of the same attribute
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated p_max_pu series over a static p_max_pu of 0.5
    When the network is imported
    Then "solar" carries the p_max_pu series
    And removing that series leaves p_max_pu unset

  Scenario Outline: A series indexed by <index> fails the import
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a p_max_pu series indexed by <index>
    When the network import is attempted
    Then the import fails, naming the series as misaligned

    Examples:
      | index                             |
      | three timesteps of other names    |
      | the same three timesteps reordered |
      | two of the three timesteps        |
      | the three timesteps and one more  |

  Scenario: A series naming a component the network does not hold fails the import
    Given a pypsa.Network with 3 hourly timesteps
    And a p_max_pu series naming a generator "ghost" the network does not hold
    When the network import is attempted
    Then the import fails, naming the component it could not find

  # PyPSA writes a row with an empty name as its placeholder for "unset". The
  # static pass skips that row, so the per-timestep pass has to expect the
  # component to be absent rather than fail the whole network.
  Scenario: A series for a row that was skipped does not fail the import
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated p_max_pu series
    And a generator with an empty name carrying a p_max_pu series
    When the network is imported
    Then "solar" carries the p_max_pu series
    And the unnamed row is not imported

  # A PyPSA newer than the pinned registry writes types the registry declares
  # nothing for, so nothing says whether the type's attributes take a series.
  # The component still imports, as a generic one carrying its statics; the
  # series cannot be attached, so it is reported rather than dropped in silence.
  Scenario: A component type the registry does not know imports without its series
    Given a pypsa.Network with 3 hourly timesteps
    And a "FutureThing" named "widget" has a populated p_max_pu series
    When the network is imported
    Then "widget" is imported as a generic component
    And "widget" carries no series
    And the import reports "FutureThing" as a type it could not attach a series to

  # The registry pin and the solver's PyPSA pin are bumped independently, so
  # version skew is ordinary. Naming the version the registry was generated from
  # is what lets an operator tell skew from a genuine registry gap; the framework
  # name alone reads the same either way. The version is read from the registry,
  # never written into the scenario.
  Scenario: The report of an unknown component type names the registry version
    Given a pypsa.Network with 3 hourly timesteps
    And a "FutureThing" named "widget" has a populated p_max_pu series
    When the network is imported
    Then the import reports "FutureThing" as a type it could not attach a series to
    And the report names the version the registry was generated from

  # A file may spell a type in any case. Matched case-sensitively, "generator"
  # would read as a type the registry does not know and lose its series to the
  # scenario above; it resolves to the registry's capability instead.
  Scenario: A component type differing only in case keeps its series
    Given a pypsa.Network with 3 hourly timesteps
    And a "generator" named "solar" has a populated p_max_pu series
    When the network is imported
    Then "solar" carries the p_max_pu series

  # A file written by a fork of the framework, or by a newer version, carries
  # columns the installed one declares no attribute for. A per-timestep column
  # cannot travel as unmapped metadata, which holds single values, so it is
  # attached the way a declared series is.
  Scenario: A per-timestep column the framework does not declare is carried, not dropped
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated future_input series the framework does not declare
    When the network is imported
    Then "solar" carries the future_input series

  # `p2` is a solved flow on a three-port link, and no declared attribute names
  # it. Telling it apart from a column somebody added is the whole job: carried,
  # it would import a solved value as though a modeller had set it.
  Scenario: An extra port's solved flow is left out of the import
    Given a pypsa.Network with 3 hourly timesteps
    And link "electrolyser" has a populated p2 series
    When the network is imported
    Then "electrolyser" carries no series

  # A per-timestep value is a number. Carrying a boolean column would turn True
  # into 1.0 and change what the file said without telling anyone, so the column
  # is refused and named instead - and refusing it costs the column, not the file.
  Scenario Outline: A per-timestep column of <kind> is refused and reported
    Given a pypsa.Network with 3 hourly timesteps
    And generator "solar" has a populated <kind> series named "<column>"
    When the network is imported
    Then "solar" is imported and carries no series
    And the import reports "<column>" as a column it could not carry

    Examples:
      | kind    | column      |
      | text    | status_text |
      | boolean | available   |

  # A per-timestep frame holds one column per component, so a value one
  # component cannot carry says nothing about the others.
  Scenario: One component's unusable column costs only that component
    Given a pypsa.Network with 3 hourly timesteps
    And generator "good" has a populated future_input series of numbers
    And generator "bad" has a populated future_input series of text
    When the network is imported
    Then "good" carries the future_input series
    And "bad" carries no series
    And the import reports "bad" and does not report "good"
