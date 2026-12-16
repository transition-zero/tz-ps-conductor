from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

import pytest
import tz_ps_datawarehouse.errors as warehouse_errors
import tz_ps_models.errors as models_errors
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import DimensionLabel, NetworkDimension, NetworkStatus, VersionInfo
from tz_ps_models.series_table import SeriesItem
from tz_ps_pypsa import models

from tests.support.held_values import normalise_held_value
from tests.support.label_reads import (
    build_columns_request,
    list_column_means,
    list_column_members,
    list_column_values,
    list_index_names,
    read_csv_rows,
    read_item_values,
    read_series_body,
)
from tz_ps_conductor import errors as conductor_errors
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.errors import TooManyLabelsError
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_ERRORS: dict[str, type[Exception]] = {
    "InvalidDimensionsError": models_errors.InvalidDimensionsError,
    "InvalidNetworkValuesError": models_errors.InvalidNetworkValuesError,
    "LabelRequiredError": models_errors.LabelRequiredError,
    "MethodNotApplicableError": models_errors.MethodNotApplicableError,
    "SeriesChangeRefusedError": warehouse_errors.SeriesChangeRefusedError,
    "SeriesNotFoundError": conductor_errors.SeriesNotFoundError,
    "TooManyLabelsError": TooManyLabelsError,
    "UnknownDimensionError": models_errors.UnknownDimensionError,
    "UnknownLabelError": models_errors.UnknownLabelError,
    "ValueCountError": models_errors.ValueCountError,
    "ValueShapeError": models_errors.ValueShapeError,
    "VersionConflictError": warehouse_errors.VersionConflictError,
}

_SCENARIOS = (
    r'low "(?P<low>[^"]+)" at (?P<low_weight>[\d.]+) '
    r'and high "(?P<high>[^"]+)" at (?P<high_weight>[\d.]+)$'
)


@dataclass
class ScenariosContext:
    project_name: str = ""
    network: Network | None = None
    loaded: Network | None = None
    result: object = None
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def scenarios_context() -> ScenariosContext:
    return ScenariosContext()


def _build_scenarios(**labels: tuple[str, float]) -> list[NetworkDimension]:
    return [
        NetworkDimension(
            name="scenario",
            labels=tuple(DimensionLabel(key=key, name=name) for key, (name, _) in labels.items()),
            data={"weight": tuple(weight for _, weight in labels.values())},
        )
    ]


def _network_of(context: ScenariosContext) -> Network:
    assert context.network is not None
    return context.network


def _loaded_of(context: ScenariosContext) -> Network:
    assert context.loaded is not None, context.errors
    return context.loaded


def _stored_of(context: ScenariosContext) -> Network:
    return Project.get(context.project_name).get_network(_network_of(context).name)


def _run(context: ScenariosContext, call: str) -> object:
    namespace: dict[str, Any] = {
        "net": _network_of(context),
        "project": Project.get(context.project_name),
        "scenarios": _build_scenarios,
        "columns": build_columns_request,
        "values": list_column_values,
        "members": list_column_members,
        "means": list_column_means,
        "series": read_series_body,
        "item": SeriesItem,
        "item_values": read_item_values,
        "csv": read_csv_rows,
        "names": list_index_names,
    }
    try:
        code = compile(call, "<step>", "eval")
    except SyntaxError:
        exec(compile(call, "<step>", "exec"), namespace)  # noqa: S102 - text from the feature file
        return None
    return eval(code, namespace)  # noqa: S307 - text from the feature file


def _read(network: Network, kind: str, name: str, attribute: str) -> object:
    component = network.find_component(kind.capitalize(), name)
    assert component is not None
    value = component.find_value(attribute)
    if value is None and "[" not in attribute:
        return getattr(component, attribute, None)
    return normalise_held_value(value)


def _held_scenarios(network: Network) -> list[tuple[str, str, float]]:
    (dimension,) = network.dimensions
    assert dimension.name == "scenario"
    return [
        (label.key, label.name, weight)
        for label, weight in zip(dimension.labels, dimension.data["weight"], strict=True)
    ]


@given(parsers.parse('a scenarios project "{name}"'))
def scenarios_given_a_project(scenarios_context: ScenariosContext, name: str) -> None:
    Project.create(name)
    scenarios_context.project_name = name


@given(parsers.parse('a scenarios network "{name}" of {count:d} timesteps'))
def scenarios_given_a_network(scenarios_context: ScenariosContext, name: str, count: int) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = scenarios_context.project_name
    network.set_timesteps([f"t{i}" for i in range(count)])
    scenarios_context.network = network


@given(
    parsers.re(
        r'the scenarios network holds (?P<kind>bus|generator|link) "(?P<name>[^"]+)"'
        r"(?: with (?P<attrs>.+))?$"
    )
)
def scenarios_given_a_component(
    scenarios_context: ScenariosContext, kind: str, name: str, attrs: str | None
) -> None:
    attributes = eval(f"dict({attrs or ''})")  # noqa: S307 - text from the feature file
    component = getattr(models, kind.capitalize())(name=name, **attributes)
    _network_of(scenarios_context).add_component(component)


@given(parsers.re(r"the scenarios network holds scenarios " + _SCENARIOS))
def scenarios_given_scenarios(
    scenarios_context: ScenariosContext, low: str, low_weight: str, high: str, high_weight: str
) -> None:
    _network_of(scenarios_context).dimensions = _build_scenarios(
        low=(low, float(low_weight)), high=(high, float(high_weight))
    )


@given("the scenarios network holds the results of a successful solve")
def scenarios_given_results(scenarios_context: ScenariosContext) -> None:
    _network_of(scenarios_context).model.status = NetworkStatus.SUCCEEDED


@given("the scenarios network is saved")
def scenarios_given_the_network_is_saved(scenarios_context: ScenariosContext) -> None:
    _network_of(scenarios_context).save(title="First save")


@given(parsers.parse("the server takes {limit:d} labels in a dimension at most"))
def scenarios_given_a_label_limit(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], limit: int
) -> None:
    storage = {**default_storage, "max_dimension_labels": limit}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()


@given("the scenarios network is loaded again as the one edited")
@when("the scenarios network is loaded again as the one edited")
def scenarios_given_the_network_is_loaded(scenarios_context: ScenariosContext) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    scenarios_context.network = _stored_of(scenarios_context)


@given(parsers.re(r"the scenarios call (?P<call>.+) was made$"))
def scenarios_given_a_call(scenarios_context: ScenariosContext, call: str) -> None:
    _run(scenarios_context, call)


@when(parsers.re(r"the scenarios call (?P<call>.+) is made$"))
def scenarios_when_the_call_is_made(scenarios_context: ScenariosContext, call: str) -> None:
    try:
        scenarios_context.result = _run(scenarios_context, call)
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        scenarios_context.errors.append(error)


@when("the scenarios network is saved and loaded again")
def scenarios_when_saved_and_loaded(scenarios_context: ScenariosContext) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    _network_of(scenarios_context).save(title="Save")
    scenarios_context.loaded = _stored_of(scenarios_context)


@then(
    parsers.re(r"the scenarios call is refused with (?P<error_name>\w+)(?: naming (?P<names>.+))?$")
)
def scenarios_then_the_call_is_refused(
    scenarios_context: ScenariosContext, error_name: str, names: str | None
) -> None:
    assert len(scenarios_context.errors) == 1, scenarios_context.errors
    error = scenarios_context.errors[0]
    assert type(error) is _ERRORS[error_name], error
    text = f"{error} {getattr(error, 'refused', '')}"
    for name in re.findall(r'"([^"]*)"', names or ""):
        assert name in text, text


@then(parsers.parse('the scenarios call answers a new version titled "{title}"'))
def scenarios_then_a_new_version(scenarios_context: ScenariosContext, title: str) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    version = scenarios_context.result
    assert isinstance(version, VersionInfo)
    assert version.title == title
    versions = Project.get(scenarios_context.project_name).list_versions("n")
    assert len(versions) == 2
    assert version.version_id in {held.version_id for held in versions}


@then(parsers.re(r"the (?P<which>loaded|stored) network holds scenarios " + _SCENARIOS))
def scenarios_then_the_network_holds_scenarios(
    scenarios_context: ScenariosContext,
    which: str,
    low: str,
    low_weight: str,
    high: str,
    high_weight: str,
) -> None:
    network = _loaded_of(scenarios_context) if which == "loaded" else _stored_of(scenarios_context)
    assert _held_scenarios(network) == [
        ("low", low, float(low_weight)),
        ("high", high, float(high_weight)),
    ]


@then(parsers.re(r"the (?P<which>loaded|stored|scenarios) network holds no dimension$"))
def scenarios_then_no_dimension(scenarios_context: ScenariosContext, which: str) -> None:
    network = {
        "loaded": lambda: _loaded_of(scenarios_context),
        "stored": lambda: _stored_of(scenarios_context),
        "scenarios": lambda: _network_of(scenarios_context),
    }[which]()
    assert network.dimensions == ()


@then(parsers.parse("the stored network has {count:d} version"))
def scenarios_then_the_version_count(scenarios_context: ScenariosContext, count: int) -> None:
    assert len(Project.get(scenarios_context.project_name).list_versions("n")) == count


@then(
    parsers.re(
        r'the (?P<loaded>loaded )?(?P<kind>generator|link) "(?P<name>[^"]+)" reads '
        r"(?P<attribute>\S+) as (?P<expected>.+)$"
    )
)
def scenarios_then_a_component_reads(
    scenarios_context: ScenariosContext,
    loaded: str | None,
    kind: str,
    name: str,
    attribute: str,
    expected: str,
) -> None:
    network = _loaded_of(scenarios_context) if loaded else _network_of(scenarios_context)
    assert _read(network, kind, name, attribute) == eval(expected)  # noqa: S307 - text from the feature file


@then("the loaded network equals the one saved")
def scenarios_then_the_loaded_network_equals(scenarios_context: ScenariosContext) -> None:
    assert _loaded_of(scenarios_context) == _network_of(scenarios_context)


@then("the scenarios network reports no results")
def scenarios_then_no_results(scenarios_context: ScenariosContext) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    assert _network_of(scenarios_context).model.status is NetworkStatus.NOT_RUN
