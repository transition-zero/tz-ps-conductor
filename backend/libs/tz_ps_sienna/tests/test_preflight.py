from __future__ import annotations

import re
import tarfile
from pathlib import Path
from typing import Any

import pytest
from tz_ps_models import NetworkModel
from tz_ps_sienna import ReadSystem, SiennaFramework
from tz_ps_sienna.component_types import URL_TOKENS
from tz_ps_sienna.preflight import DISPATCHED_CARRIED_TYPES

_ASSET = Path(__file__).parents[3] / "ci_scripts" / "sienna_schemas" / "schemas-v0.2.0.tar.gz"

HOURS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00")


def _import(**components: list[dict[str, Any]]) -> NetworkModel:
    document = {
        "schema_version": "0.2.0",
        "components": {"ACBus": [{"id": 1, "name": "north", "number": 1}], **components},
    }
    return SiennaFramework().import_network(ReadSystem(document=document), name="preflight")


def _problems(model: NetworkModel) -> list[str]:
    return SiennaFramework().list_solve_problems(model)


def _add_series(model: NetworkModel) -> None:
    load: dict[str, Any] = {"component_type": "PowerLoad", "name": "load-1", "bus": "north"}
    load["series[name=max_active_power]"] = [0.5] * len(model.timesteps)
    model.add_or_replace(SiennaFramework().build_component(load))


def test_a_regular_axis_with_nothing_carried_has_no_problem() -> None:
    # Arrange
    model = _import()
    model.timesteps = HOURS
    _add_series(model)

    # Act / Assert
    assert _problems(model) == []


def test_a_network_with_no_time_axis_has_a_problem() -> None:
    assert _problems(_import()) == ["the network has no time axis, so there is nothing to solve"]


def test_an_axis_with_no_series_has_a_problem() -> None:
    # Arrange
    model = _import()
    model.timesteps = HOURS

    # Act / Assert
    assert _problems(model) == ["the network holds no series, so there is nothing to solve"]


def test_an_axis_that_mixes_offsets_names_the_first_change() -> None:
    # Arrange
    model = _import()
    model.timesteps = (*HOURS[:2], "2030-01-01T02:00:00+00:00")
    _add_series(model)

    # Act / Assert
    assert _problems(model) == [
        "the time axis mixes timestamps with and without an offset from UTC: "
        "2030-01-01T01:00:00 has none and 2030-01-01T02:00:00+00:00 has one"
    ]


@pytest.mark.parametrize(
    "timesteps", [("2030-01-01T00:00:00",), ("low", "mid", "high")], ids=["one", "labels"]
)
def test_an_axis_whose_resolution_is_unknown_needs_one(timesteps: tuple[str, ...]) -> None:
    # Arrange
    model = _import()
    model.timesteps = timesteps
    _add_series(model)

    # Act / Assert
    assert _problems(model) == [
        "the time axis needs timestamps and a resolution: "
        "set them with set_time_axis(..., resolution=...)"
    ]


def test_a_single_snapshot_with_a_resolution_has_no_problem() -> None:
    # Arrange
    model = _import()
    model.timesteps = HOURS[:1]
    _add_series(model)
    model.resolution = "PT1H"

    # Act / Assert
    assert _problems(model) == []


def test_an_irregular_axis_names_its_first_irregular_gap() -> None:
    # Arrange
    model = _import()
    model.timesteps = (*HOURS[:2], "2030-01-01T03:00:00", "2030-01-01T05:00:00")
    _add_series(model)

    # Act / Assert
    assert _problems(model) == [
        "the time axis is irregular: the gap from 2030-01-01T01:00:00 to 2030-01-01T03:00:00 "
        "is PT2H, not the resolution PT1H"
    ]


def test_a_resolution_that_disagrees_with_the_axis_names_the_first_gap() -> None:
    # Arrange
    model = _import()
    model.timesteps = HOURS
    _add_series(model)
    model.resolution = "PT30M"

    # Act / Assert
    assert _problems(model) == [
        "the time axis is irregular: the gap from 2030-01-01T00:00:00 to 2030-01-01T01:00:00 "
        "is PT1H, not the resolution PT30M"
    ]


def test_the_dispatched_types_are_the_vendored_injection_branch_and_service_types() -> None:
    # Arrange
    folder = re.compile(r"schemas/Operations/(?:StaticInjection|Branch|Service)/(\w+)\.json")
    with tarfile.open(_ASSET) as archive:
        listed = {m[1] for name in archive.getnames() if (m := folder.fullmatch(name))}

    # Assert
    assert listed - set(URL_TOKENS) == DISPATCHED_CARRIED_TYPES


def test_carried_components_that_would_take_part_in_the_dispatch_are_named() -> None:
    # Arrange
    model = _import(
        ThermalMultiStart=[{"id": 2, "name": "ms-1", "bus": 1}],
        OnlineReserve=[{"id": 3, "name": "spin"}],
        AVRFixed=[{"id": 4, "name": "avr"}],
    )
    model.timesteps = HOURS
    _add_series(model)

    # Act / Assert
    assert _problems(model) == [
        "carried data holds OnlineReserve and ThermalMultiStart, which take part in the "
        "dispatch but which this release does not solve"
    ]
