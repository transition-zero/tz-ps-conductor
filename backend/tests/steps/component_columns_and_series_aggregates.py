from __future__ import annotations

import statistics
from dataclasses import dataclass, field
from typing import Any

import pytest
import tz_ps_pypsa
from pytest_bdd import given, then, when
from tz_ps_models import (
    HELD_AS_SERIES,
    SeriesAggregate,
    TypeColumns,
    UnknownAttributeError,
)

from tz_ps_conductor import Network, Project
from tz_ps_conductor.component_columns import ColumnsRequest, ComponentColumns

_PROJECT = "acme"

_NETWORK = "baseline"

_TIMESTEP_COUNT = 24

_DEMAND = {
    "city": [float(index) for index in range(_TIMESTEP_COUNT)],
    "works": [10.0] * _TIMESTEP_COUNT,
}

_BUS = "north"


@dataclass
class ColumnsContext:
    project: Project | None = None
    columns: ComponentColumns | None = None
    aggregates: dict[str, dict[str, float | None]] = field(default_factory=dict)
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def columns_context() -> ColumnsContext:
    return ColumnsContext()


def _project_of(context: ColumnsContext) -> Project:
    assert context.project is not None
    return context.project


def _columns_of(context: ColumnsContext) -> ComponentColumns:
    assert context.columns is not None
    return context.columns


@given("a saved network whose two loads carry an hourly demand series")
def columns_given_a_saved_network(columns_context: ColumnsContext) -> None:
    project = Project.create(_PROJECT)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = [f"t{index}" for index in range(_TIMESTEP_COUNT)]
    network.add_component("Bus", _BUS)
    for name, values in _DEMAND.items():
        network.add_component("Load", name, bus=_BUS, p_set=values)
    project.save_network(network, title="first")
    columns_context.project = project


def _read_columns(columns_context: ColumnsContext, attributes: set[str]) -> None:
    request = ColumnsRequest((TypeColumns("Load", frozenset(attributes)),))
    try:
        columns_context.columns = _project_of(columns_context).read_component_columns(
            _NETWORK, request
        )
    except UnknownAttributeError as refused:
        columns_context.errors.append(refused)


@when('the columns "bus" and "p_set" of the loads are read')
def columns_when_two_are_read(columns_context: ColumnsContext) -> None:
    _read_columns(columns_context, {"bus", "p_set"})


@when('the columns "wobble" of the loads are read')
def columns_when_an_unknown_one_is_read(columns_context: ColumnsContext) -> None:
    _read_columns(columns_context, {"wobble"})


@when("the mean and the max of the loads' demand are read")
def columns_when_the_aggregates_are_read(columns_context: ColumnsContext) -> None:
    read = _project_of(columns_context).read_series_aggregates(
        _NETWORK,
        [SeriesAggregate.MEAN, SeriesAggregate.MAX],
        url_tokens=("loads",),
        attributes=("p_set",),
    )
    columns_context.aggregates = {
        identity.component_name: {aggregate.value: value for aggregate, value in found.items()}
        for identity, found in read.aggregates.items()
    }


@then("each load answers the bus it sits on")
def columns_then_each_answers_its_bus(columns_context: ColumnsContext) -> None:
    columns = _columns_of(columns_context)
    (section,) = columns.sections
    assert section.names == tuple(sorted(_DEMAND))
    assert section.columns["bus"] == [_BUS] * len(_DEMAND)


@then("each load says its demand is a series, which a column does not carry")
def columns_then_a_series_says_so(columns_context: ColumnsContext) -> None:
    (section,) = _columns_of(columns_context).sections
    assert section.columns["p_set"] == [HELD_AS_SERIES] * len(_DEMAND)


@then("each load answers the average of its own demand")
def columns_then_each_answers_its_mean(columns_context: ColumnsContext) -> None:
    found = _held_aggregate(columns_context, "mean")
    assert found == {
        name: pytest.approx(statistics.fmean(values)) for name, values in _DEMAND.items()
    }


@then("each load answers its highest demand")
def columns_then_each_answers_its_peak(columns_context: ColumnsContext) -> None:
    found = _held_aggregate(columns_context, "max")
    assert found == {name: max(values) for name, values in _DEMAND.items()}


def _held_aggregate(columns_context: ColumnsContext, aggregate: str) -> dict[str, Any]:
    return {name: found[aggregate] for name, found in columns_context.aggregates.items()}


@then("the columns read is refused as an unknown attribute")
def columns_then_it_is_refused(columns_context: ColumnsContext) -> None:
    assert columns_context.columns is None
    assert [type(error) for error in columns_context.errors] == [UnknownAttributeError]
    assert "wobble" in str(columns_context.errors[0])
