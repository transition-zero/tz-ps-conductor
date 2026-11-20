"""Each Calliope example file solved through Conductor, against the same file solved by
Calliope 0.7.0's HiGHS backend directly."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import calliope.model
import numpy as np
import pytest
from tz_ps_calliope.attribute_names import build_attribute_name
from tz_ps_models import OBJECTIVE, RunResult
from tz_ps_runner import JobStatus
from tz_ps_testing.paths import BACKEND

from tests.support.waits import wait_until
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"
_RELATIVE = 1e-6


@dataclass(frozen=True)
class _Value:
    """Where Conductor places one value of Calliope's results: on a component, or on the
    whole network when ``component_type`` is None."""

    component_type: str | None
    component: str
    attribute: str
    values: tuple[float, ...]


def _solve_directly(example: str) -> Any:
    model = calliope.model.read_netcdf(_FIXTURES / f"{example}.nc")
    model.build(backend="highs")
    model.solve()
    return model


def _iterate_direct_values(model: Any) -> Iterator[_Value]:
    base_tech = model.inputs["base_tech"].to_series()
    transmission = frozenset(base_tech[base_tech == "transmission"].index)
    objective = model.config.build.objective
    for variable in model.results.data_vars:
        array = model.results[variable]
        # The objective is the run's, not a result placed on the network.
        if variable == objective or not np.issubdtype(array.dtype, np.number):
            continue
        if not array.dims:
            yield _place(transmission, str(variable), {}, (float(array),))
            continue
        dimensions = [name for name in array.dims if name != "timesteps"]
        flat = array.to_series()
        frame = flat.unstack("timesteps") if "timesteps" in array.dims else flat.to_frame()
        for index, row in frame.dropna(how="all").iterrows():
            labels = dict(
                zip(dimensions, index if isinstance(index, tuple) else (index,), strict=True)
            )
            yield _place(transmission, str(variable), labels, tuple(float(value) for value in row))


def _place(
    transmission: frozenset[str], variable: str, labels: dict[str, Any], values: tuple[float, ...]
) -> _Value:
    labels = {dimension: str(label) for dimension, label in labels.items()}
    tech, node = labels.pop("techs", None), labels.get("nodes")
    if tech is not None and node is not None and tech not in transmission:
        labels.pop("nodes")
        component_type, component = "TechNode", f"{tech}@{node}"
    elif tech is not None:
        component_type, component = "Tech", tech
    elif node is not None:
        labels.pop("nodes")
        component_type, component = "Node", node
    else:
        component_type, component = None, ""
    return _Value(component_type, component, build_attribute_name(variable, labels), values)


def _solve_through_conductor(example: str) -> RunResult:
    network = Network.load_network_file("calliope", _FIXTURES / f"{example}.nc", name="baseline")
    Project.create("acme").save_network(network, title="import")
    run = network.solve()
    wait_until(lambda: run.find_outcome() is not None, f"the run {run.run_id!r}")
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    return run.get_result()


def _list_held(result: RunResult) -> dict[tuple[str | None, str, str], tuple[float, ...]]:
    held: dict[tuple[str | None, str, str], tuple[float, ...]] = {
        (None, "", attribute.name): (attribute.value,) for attribute in result.attributes
    }
    for key, parameters in result.result_parameters.items():
        for parameter in parameters:
            values = np.atleast_1d(np.asarray(parameter.values, dtype=float))
            held[(key.component_type, key.name, parameter.attribute)] = tuple(
                float(value) for value in values
            )
    return held


def _list_differences(
    expected: list[_Value], held: dict[tuple[str | None, str, str], tuple[float, ...]]
) -> list[str]:
    problems = []
    for value in expected:
        location = f"{value.component_type or 'network'}.{value.component}.{value.attribute}"
        found = held.get((value.component_type, value.component, value.attribute))
        if found is None:
            problems.append(f"{location} is missing")
        elif found != pytest.approx(value.values, rel=_RELATIVE, nan_ok=True):
            problems.append(f"{location} is {found}, not {value.values}")
    return problems


@pytest.mark.parametrize("example", ["national_scale", "urban_scale"])
def test_every_result_of_an_example_is_the_one_calliope_finds_solving_it_directly(
    example: str,
) -> None:
    # Arrange
    model = _solve_directly(example)
    expected = list(_iterate_direct_values(model))
    assert any(value.component_type == "TechNode" for value in expected), expected

    # Act
    result = _solve_through_conductor(example)

    # Assert
    held = _list_held(result)
    assert result.attribute(OBJECTIVE) == pytest.approx(
        float(model.results[model.config.build.objective]), rel=_RELATIVE
    )
    assert _list_differences(expected, held) == []
    placed = {(value.component_type, value.component, value.attribute) for value in expected}
    reported = {key for key in held if key[0] is not None}
    assert sorted(reported - placed) == []
