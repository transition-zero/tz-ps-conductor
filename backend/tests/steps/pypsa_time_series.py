from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    InvalidNetworkFileError,
    NetworkFileWarning,
    SeriesSupport,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.registry import read_registry_version

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network


@dataclass
class SeriesContext:
    pypsa_network: pypsa.Network | None = None
    network: Network | None = None
    dumped: dict[str, Any] | None = None
    restored: Network | None = None
    # What a Given attached, keyed by (component name, attribute), so a Then can
    # assert the series that was set rather than a literal repeated per attribute.
    attached: dict[tuple[str, str], list[float]] = field(default_factory=dict)
    # The component type each Given added, by name, so a Then can look a component
    # up without the wording naming its type.
    component_types: dict[str, str] = field(default_factory=dict)
    import_error: Exception | None = None
    # What the import reported, copied from caplog at the When: a report is a log
    # line, not a return value or an exception.
    log_records: list[logging.LogRecord] = field(default_factory=list)
    # What a "the network is asked which..." When resolved, for the Thens that
    # read a component type's own declared capability.
    component_type_result: ComponentType | None = None


@pytest.fixture
def series_context() -> SeriesContext:
    return SeriesContext()


def _series(network: Network, name: str, component_type: str, attribute: str) -> Any:
    """The per-timestep series attached to a component's attribute, or None."""
    component = network.find_component(component_type, name)
    assert component is not None
    parameter = component.find_parameter(attribute)
    return parameter.values if parameter is not None else None


def _series_for(network: Network, name: str, component_type: str) -> list[str]:
    """The attributes of a component that currently carry a series."""
    component = network.find_component(component_type, name)
    assert component is not None
    return [parameter.attribute for parameter in component.parameters]


def _series_base(name: str = "PyPSA Series") -> pypsa.Network:
    n = pypsa.Network(name=name)
    n.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    n.add("Bus", "zone_1")
    return n


# The series a Given attaches, per attribute. Distinct per attribute so a Then
# asserting the wrong one fails rather than coincidentally matching.
_SERIES_BY_ATTRIBUTE = {
    "p_max_pu": [0.1, 0.5, 0.9],
    "marginal_cost": [10.0, 20.0, 30.0],
    "phase_shift": [1.0, 2.0, 3.0],
}


def _add_series(
    ctx: SeriesContext,
    name: str = "solar",
    attribute: str = "p_max_pu",
    values: list[float] | None = None,
) -> None:
    # Never build the network here: a scenario must declare it in its own Given,
    # or the .feature file would not state the setup its assertions depend on.
    assert ctx.pypsa_network is not None
    series = _SERIES_BY_ATTRIBUTE[attribute] if values is None else values
    # The attribute is chosen by the scenario, so it cannot be a named argument.
    # `add` is typed with one parameter per attribute, and a str-keyed mapping
    # cannot be splatted into that, so the call is made through an untyped alias.
    add: Any = ctx.pypsa_network.add
    add("Generator", name, bus="zone_1", p_nom=100, **{attribute: series})
    ctx.attached[(name, attribute)] = series
    ctx.component_types[name] = "Generator"


@given("a pypsa.Network with 3 hourly timesteps")
def given_three_hourly_timesteps(series_context: SeriesContext) -> None:
    series_context.pypsa_network = _series_base()


@given(parsers.parse('generator "{name}" has a populated {attribute} series'))
@given(parsers.parse('generator "{name}" has a populated input series {attribute}'))
def given_a_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    _add_series(series_context, name=name, attribute=attribute)


@given(
    parsers.parse(
        'generator "{name}" has a populated {attribute} series the framework does not declare'
    )
)
def given_an_undeclared_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    _add_series(series_context, name=name, attribute=attribute, values=[0.4, 0.5, 0.6])


@given(parsers.parse('link "{name}" has a populated {attribute} series'))
def given_a_link_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    network = series_context.pypsa_network
    assert network is not None
    network.add("Bus", "zone_2")
    add: Any = network.add
    values = [0.1, 0.2, 0.3]
    add("Link", name, bus0="zone_1", bus1="zone_2", **{attribute: values})
    assert name in network.links_t[attribute].columns
    series_context.attached[(name, attribute)] = values
    series_context.component_types[name] = "Link"


# The values a column of each kind carries, chosen so neither is a number: a
# per-timestep value is a number, and this is what the import must refuse.
_KIND_VALUES: dict[str, list[Any]] = {
    "text": ["on", "off", "on"],
    "boolean": [True, False, True],
}


@given(parsers.parse('generator "{name}" has a populated {kind} series named "{column}"'))
def given_a_column_of_kind(
    series_context: SeriesContext, name: str, kind: str, column: str
) -> None:
    network = series_context.pypsa_network
    assert network is not None
    add: Any = network.add
    add("Generator", name, bus="zone_1", p_nom=100, **{column: _KIND_VALUES[kind]})
    series_context.component_types[name] = "Generator"


def _reordered(snapshots: pd.DatetimeIndex) -> pd.DatetimeIndex:
    return snapshots[::-1]


def _one_more_timestep(snapshots: pd.DatetimeIndex) -> pd.Index:
    extra = snapshots[-1] + (snapshots[1] - snapshots[0])
    return snapshots.append(pd.DatetimeIndex([extra]))


# Each key is the wording a scenario uses for its misaligned index. The values
# are the same length as the index, so only the index is wrong.
_MISALIGNED_INDEXES: dict[str, Any] = {
    "three timesteps of other names": (
        lambda snapshots: pd.Index([f"alt_{i}" for i in range(len(snapshots))]),
        [0.1, 0.2, 0.3],
    ),
    "the same three timesteps reordered": (_reordered, [0.1, 0.2, 0.3]),
    "two of the three timesteps": (lambda snapshots: snapshots[:2], [0.1, 0.2]),
    "the three timesteps and one more": (_one_more_timestep, [0.1, 0.2, 0.3, 0.4]),
}


@given(parsers.parse('generator "{name}" has a {attribute} series indexed by {index}'))
def given_a_misaligned_series(
    series_context: SeriesContext, name: str, attribute: str, index: str
) -> None:
    network = series_context.pypsa_network
    assert network is not None
    add: Any = network.add
    add("Generator", name, bus="zone_1", p_nom=100)
    build_index, values = _MISALIGNED_INDEXES[index]
    generators_t: Any = network.generators_t
    generators_t[attribute] = pd.DataFrame({name: values}, index=build_index(network.snapshots))


@given(parsers.parse('generator "{name}" has only a static {attribute} scalar of {value:g}'))
def given_a_static_scalar(
    series_context: SeriesContext, name: str, attribute: str, value: float
) -> None:
    assert series_context.pypsa_network is not None
    # The attribute is chosen by the scenario, so it cannot be a named argument.
    add: Any = series_context.pypsa_network.add
    add("Generator", name, bus="zone_1", p_nom=50, **{attribute: value})
    series_context.component_types[name] = "Generator"


@given(parsers.parse('transformer "{name}" has a populated {attribute} series'))
def given_a_transformer_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    network = series_context.pypsa_network
    assert network is not None
    network.add("Bus", "zone_2")
    series = _SERIES_BY_ATTRIBUTE[attribute]
    # A transformer needs an impedance or a standard type before PyPSA will take it.
    add: Any = network.add
    add("Transformer", name, bus0="zone_1", bus1="zone_2", x=0.1, **{attribute: series})
    series_context.attached[(name, attribute)] = series
    series_context.component_types[name] = "Transformer"


@given("a populated output series p")
def given_output_series_p(series_context: SeriesContext) -> None:
    network = series_context.pypsa_network
    assert network is not None
    network.generators_t["p"] = pd.DataFrame({"solar": [10.0, 50.0, 90.0]}, index=network.snapshots)


@given('a default pypsa.Network with the single timestep "now" and no generators')
def given_default_static_network(series_context: SeriesContext) -> None:
    series_context.pypsa_network = pypsa.Network(name="static")


@given("an imported network whose p_max_pu series contains NaN, +inf and -inf")
def given_imported_non_finite(series_context: SeriesContext) -> None:
    series_context.pypsa_network = _series_base(name="PyPSA Non-finite Series")
    _add_series(series_context, values=[float("nan"), float("inf"), float("-inf")])
    series_context.network = Network.import_network(FRAMEWORK_NAME, series_context.pypsa_network)


@given(
    parsers.parse(
        'generator "{name}" has a populated {attribute} series over a static {attribute} '
        "of {value:g}"
    )
)
def given_series_over_static_scalar(
    series_context: SeriesContext, name: str, attribute: str, value: float
) -> None:
    network = series_context.pypsa_network
    assert network is not None
    add: Any = network.add
    add("Generator", name, bus="zone_1", p_nom=100, **{attribute: value})
    series = _SERIES_BY_ATTRIBUTE[attribute]
    network.generators_t[attribute][name] = series
    series_context.attached[(name, attribute)] = series
    series_context.component_types[name] = "Generator"


@when("the network is imported")
def when_the_network_is_imported(
    series_context: SeriesContext, caplog: pytest.LogCaptureFixture
) -> None:
    assert series_context.pypsa_network is not None
    series_context.network = Network.import_network(FRAMEWORK_NAME, series_context.pypsa_network)
    series_context.log_records = list(caplog.records)


@when("the network import is attempted")
def when_the_network_import_is_attempted(
    series_context: SeriesContext, caplog: pytest.LogCaptureFixture
) -> None:
    assert series_context.pypsa_network is not None
    try:
        series_context.network = Network.import_network(
            FRAMEWORK_NAME, series_context.pypsa_network
        )
    # Every conductor error subclasses ValueError, so this catches each refusal a
    # scenario asserts on and lets anything else fail the scenario where it happened.
    except ValueError as error:
        series_context.import_error = error
    series_context.log_records = list(caplog.records)


@then("the import fails, naming the series as misaligned")
def then_import_fails_misaligned(series_context: SeriesContext) -> None:
    refused = series_context.import_error
    assert isinstance(refused, InvalidNetworkFileError), refused
    assert [
        (problem.type, problem.component_type, problem.name, problem.attribute)
        for problem in refused.problems
    ] == [("series-misaligned", "Generator", None, "p_max_pu")]


@given(parsers.parse('a {attribute} series naming a generator "{name}" the network does not hold'))
def given_a_series_naming_an_absent_component(
    series_context: SeriesContext, attribute: str, name: str
) -> None:
    network = series_context.pypsa_network
    assert network is not None
    # A generator group with no rows at all is skipped whole by the dynamics
    # pass, so a real one is added here - not named in the scenario - purely to
    # keep the group non-empty; the series is attached under the absent name.
    network.add("Generator", "present", bus="zone_1", p_nom=100)
    generators_t: Any = network.generators_t
    generators_t[attribute][name] = _SERIES_BY_ATTRIBUTE[attribute]


@then("the import fails, naming the component it could not find")
def then_import_fails_component_not_found(series_context: SeriesContext) -> None:
    refused = series_context.import_error
    assert isinstance(refused, InvalidNetworkFileError), refused
    assert [
        (problem.type, problem.component_type, problem.name, problem.attribute)
        for problem in refused.problems
    ] == [("component-missing", "Generator", "ghost", "p_max_pu")]


@given(parsers.parse("a generator with an empty name carrying a {attribute} series"))
def given_unnamed_generator_series(series_context: SeriesContext, attribute: str) -> None:
    network = series_context.pypsa_network
    assert network is not None
    add: Any = network.add
    add("Generator", "", bus="zone_1", p_nom=50, **{attribute: _SERIES_BY_ATTRIBUTE[attribute]})


@then("the unnamed row is not imported")
def then_unnamed_row_not_imported(series_context: SeriesContext) -> None:
    network = series_context.network
    assert network is not None
    assert network.find_component("Generator", "") is None


@given(parsers.parse('a "{type_name}" named "{name}" has a populated {attribute} series'))
def given_an_alien_typed_series(
    series_context: SeriesContext, type_name: str, name: str, attribute: str
) -> None:
    # A real pypsa.Network only builds components of types it knows itself, so
    # a type it does not (or one spelt in another case) is inserted directly as
    # a duck-typed component group - the same shape import_pypsa_network reads
    # off a real one: name, static, dynamic and defaults.
    network = series_context.pypsa_network
    assert network is not None
    series = _SERIES_BY_ATTRIBUTE[attribute]
    group = SimpleNamespace(
        name=type_name,
        empty=False,
        static=pd.DataFrame.from_dict({name: {"bus": "zone_1"}}, orient="index"),
        dynamic={attribute: pd.DataFrame({name: series}, index=network.snapshots)},
        defaults=pd.DataFrame({"default": {"bus": ""}}),
    )
    network.components[f"_alien_{type_name}_{name}"] = group
    series_context.attached[(name, attribute)] = series
    series_context.component_types[name] = type_name


@then(parsers.parse('"{name}" is imported as a generic component'))
def then_imported_as_generic_component(series_context: SeriesContext, name: str) -> None:
    network = series_context.network
    assert network is not None
    component_type = series_context.component_types[name]
    component = network.find_component(component_type, name)
    assert component is not None
    assert type(component) is ComponentModel


@then(parsers.parse('"{name}" carries no series'))
def then_carries_no_series(series_context: SeriesContext, name: str) -> None:
    network = series_context.network
    assert network is not None
    component_type = series_context.component_types[name]
    assert _series_for(network, name, component_type) == []


@then(parsers.parse('"{name}" is imported and carries no series'))
def then_imported_and_carries_no_series(series_context: SeriesContext, name: str) -> None:
    network = series_context.network
    assert network is not None
    component_type = series_context.component_types[name]
    assert network.find_component(component_type, name) is not None
    assert _series_for(network, name, component_type) == []


def _list_located_warnings(series_context: SeriesContext) -> list[NetworkFileWarning]:
    found = [NetworkFileWarning.find_in_log_record(record) for record in series_context.log_records]
    return [warning for warning in found if warning is not None]


@then(parsers.parse('the import reports "{column}" as a column it could not carry'))
def then_reports_uncarryable_column(series_context: SeriesContext, column: str) -> None:
    assert column in [warning.attribute for warning in _list_located_warnings(series_context)]


@given(parsers.parse('generator "{name}" has a populated {attribute} series of {kind}'))
def given_a_series_of_kind(
    series_context: SeriesContext, name: str, attribute: str, kind: str
) -> None:
    # Two generators share this attribute's dynamic frame, one numeric and one
    # not. Passing the second through `.add()`'s kwarg drops it silently - a
    # column pypsa has already typed from the first generator's values does not
    # accept a second, differently-typed one that way - so the frame is built
    # by hand instead, one column assigned per component.
    network = series_context.pypsa_network
    assert network is not None
    values: list[Any] = (
        _SERIES_BY_ATTRIBUTE.get(attribute, [0.1, 0.2, 0.3])
        if kind == "numbers"
        else ["on", "off", "on"]
    )
    network.add("Generator", name, bus="zone_1", p_nom=100)
    generators_t: Any = network.generators_t
    existing = generators_t.get(attribute)
    frame = (
        pd.DataFrame(index=network.snapshots) if existing is None or existing.empty else existing
    )
    frame[name] = values
    generators_t[attribute] = frame
    if kind == "numbers":
        series_context.attached[(name, attribute)] = values
    series_context.component_types[name] = "Generator"


@then(parsers.parse('the import reports "{bad}" and does not report "{good}"'))
def then_reports_bad_not_good(series_context: SeriesContext, bad: str, good: str) -> None:
    named = [warning.name for warning in _list_located_warnings(series_context)]
    assert bad in named
    assert good not in named


@then(parsers.parse('the import reports "{type_name}" as a type it could not attach a series to'))
def then_reports_unattachable_type(series_context: SeriesContext, type_name: str) -> None:
    assert type_name in [
        warning.component_type for warning in _list_located_warnings(series_context)
    ]


@then("the report names the version the registry was generated from")
def then_report_names_registry_version(series_context: SeriesContext) -> None:
    reported = " ".join(record.getMessage() for record in series_context.log_records)
    assert read_registry_version() in reported


@when("it is dumped and re-validated")
def when_dumped_and_revalidated(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    series_context.dumped = series_context.network.model.model_dump(mode="json")
    series_context.restored = Network.parse_model(series_context.dumped)


@then("network.timesteps has 3 entries")
def then_timesteps_has_3_entries(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert len(series_context.network.timesteps) == 3


@then('"solar" carries a series for no other attribute')
def then_solar_has_no_other_series(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert _series_for(series_context.network, "solar", "Generator") == ["p_max_pu"]


@then('network.timesteps is ("now",)')
def then_timesteps_is_now(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert series_context.network.timesteps == ("now",)


@then("the network has no Generator components")
def then_no_generator_components(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert series_context.network.list_components("Generator") == []


@then(parsers.parse('"{name}" carries the {attribute} series'))
def then_carries_the_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    assert series_context.network is not None
    component_type = series_context.component_types[name]
    expected = tuple(series_context.attached[(name, attribute)])
    held = _series(series_context.network, name, component_type, attribute)
    assert normalise_held_value(held) == expected


@then(parsers.parse('"{name}" carries no series and keeps its static {attribute} of {value:g}'))
def then_keeps_its_scalar(
    series_context: SeriesContext, name: str, attribute: str, value: float
) -> None:
    network = series_context.network
    assert network is not None
    component_type = series_context.component_types[name]
    assert _series(network, name, component_type, attribute) is None
    assert _series_for(network, name, component_type) == []
    component = network.find_component(component_type, name)
    assert component is not None
    assert component.metadata[attribute] == value


@then("a series exists for p_max_pu and for p")
def then_both_series(series_context: SeriesContext) -> None:
    network = series_context.network
    assert network is not None
    held = _series_for(network, "solar", "Generator")
    # Not the whole list: a solved file's other result columns arrive too, whatever they
    # hold, and the next step is what proves each of them is held as a result.
    assert "p" in held
    assert "p_max_pu" in held


@then("clearing the results leaves p_max_pu and drops p")
def then_clearing_drops_the_output(series_context: SeriesContext) -> None:
    network = series_context.network
    assert network is not None
    network.model.clear_results()
    assert _series_for(network, "solar", "Generator") == ["p_max_pu"]


@then("the result compares equal to the original")
def then_round_trip_equal(series_context: SeriesContext) -> None:
    # restored stays None until the dump/re-validate When runs, and network is None
    # in a scenario that never imported one, so without this guard the assertion
    # would pass by comparing None to None.
    assert series_context.restored is not None
    assert series_context.restored == series_context.network


@then('the non-finite values round-trip as "NaN", "Infinity", "-Infinity"')
def then_non_finite_round_trip(series_context: SeriesContext) -> None:
    assert series_context.dumped is not None
    (dumped,) = (
        parameter["values"]
        for parameter in series_context.dumped["parameters"]
        if (parameter["component_name"], parameter["attribute"]) == ("solar", "p_max_pu")
    )
    assert dumped == ["NaN", "Infinity", "-Infinity"]
    for network in (series_context.network, series_context.restored):
        assert network is not None
        held = _series(network, "solar", "Generator", "p_max_pu")
        np.testing.assert_array_equal(held, [math.nan, math.inf, -math.inf])


@then("model_dump() stays valid JSON (allow_nan=False rejects a bare NaN/inf)")
def then_dump_is_valid_json(series_context: SeriesContext) -> None:
    assert series_context.dumped is not None
    json.dumps(series_context.dumped, allow_nan=False)


@given("a network on the registered PyPSA framework")
def given_network_on_registered_framework(series_context: SeriesContext) -> None:
    series_context.network = Network(name="vocabulary", framework=FRAMEWORK_NAME)


@when(
    parsers.parse(
        'the network is asked which of a "{component_type}"\'s attributes may be set per timestep'
    )
)
def when_asked_which_attributes_may_be_set_per_timestep(
    series_context: SeriesContext, component_type: str
) -> None:
    network = series_context.network
    assert network is not None
    series_context.component_type_result = network.framework.get_component_type(component_type)


@then(parsers.parse('"{attribute}" may be set per timestep'))
def then_attribute_may_be_set_per_timestep(series_context: SeriesContext, attribute: str) -> None:
    result = series_context.component_type_result
    assert result is not None
    assert attribute in result.series_fields


@then(parsers.parse('"{attribute}" may not be set per timestep'))
def then_attribute_may_not_be_set_per_timestep(
    series_context: SeriesContext, attribute: str
) -> None:
    result = series_context.component_type_result
    assert result is not None
    # Absence from series_fields is also how an attribute the type does not declare at
    # all reads, so a registry bump that dropped this one would leave the scenario
    # passing and describing nothing.
    assert any(declared.name == attribute for declared in result.parameter_types), (
        f"{result.name} declares no {attribute}"
    )
    assert attribute not in result.series_fields


@then(
    parsers.parse('the framework reports "{attribute}" as a value a solve writes, one per timestep')
)
def then_framework_reports_output_series(series_context: SeriesContext, attribute: str) -> None:
    result = series_context.component_type_result
    assert result is not None
    assert result.is_output_attribute(attribute)
    parameter_type = next(pt for pt in result.parameter_types if pt.name == attribute)
    assert parameter_type.series_support is SeriesSupport.REQUIRED


@then(parsers.parse("removing that series leaves {attribute} unset"))
def then_removing_series_leaves_it_unset(series_context: SeriesContext, attribute: str) -> None:
    network = series_context.network
    assert network is not None
    name = next(n for (n, attr) in series_context.attached if attr == attribute)
    component = network.find_component(series_context.component_types[name], name)
    assert component is not None
    component.remove_parameter(attribute)
    assert component.find_value(attribute) is None
