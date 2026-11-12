from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_models import Framework, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME

_HOURS = ("2024-01-01 00:00:00", "2024-01-01 01:00:00", "2024-01-01 02:00:00")
_CONSTRAINT = {
    "name": "gas_cap",
    "expression": "sum(Generator.p_nom) <= 3000",
    "description": "At most 3 GW of gas.",
}


def _build_document(timesteps: tuple[str, ...] = _HOURS) -> dict[str, Any]:
    """One bus, a load that varies by hour, and a gas generator under one constraint."""
    return {
        "name": "island",
        "framework_name": FRAMEWORK_NAME,
        "timesteps": timesteps,
        "constraints": [_CONSTRAINT],
        "components": [
            {"component_type": "Bus", "name": "zone"},
            {
                "component_type": "Load",
                "name": "demand",
                "bus": "zone",
                "p_set": [100.0, 200.0, 150.0],
            },
            {
                "component_type": "Generator",
                "name": "gas",
                "bus": "zone",
                "p_nom": 2000.0,
                "marginal_cost": 40.0,
            },
        ],
    }


def _build_solved_document() -> dict[str, Any]:
    """The island as a solve leaves it: each output a parameter, and the objective in the
    metadata."""
    return {
        **_build_document(),
        "status": "succeeded",
        "metadata": {"objective": 18000.0, "objective_constant": 500.0},
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": "gas",
                "attribute": "p_nom_opt",
                "value_kind": "constant",
                "values": [2000.0],
            },
            {
                "component_type": "Generator",
                "component_name": "gas",
                "attribute": "p",
                "value_kind": "series",
                "values": [100.0, 200.0, 150.0],
            },
        ],
    }


def _write(document: dict[str, Any], path: Path) -> pypsa.Network:
    PyPSANetCDF().write(NetworkModel.model_validate(document), path)
    return pypsa.Network(path)


def _import_again(path: Path) -> NetworkModel:
    return Framework.get(FRAMEWORK_NAME).import_network(PyPSANetCDF().read(path))


def test_the_written_file_opens_in_pypsa_with_each_component_and_input(tmp_path: Path) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.name == "island"
    assert list(opened.buses.index) == ["zone"]
    assert list(opened.loads.index) == ["demand"]
    assert (opened.generators.at["gas", "bus"], opened.generators.at["gas", "p_nom"]) == (
        "zone",
        2000.0,
    )


def test_the_written_file_holds_each_series(tmp_path: Path) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.loads_t.p_set["demand"].tolist() == [100.0, 200.0, 150.0]


def test_the_written_file_holds_the_timesteps_as_dates_when_each_is_a_date_and_time(
    tmp_path: Path,
) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.snapshots.equals(pd.DatetimeIndex(_HOURS))


@pytest.mark.parametrize(
    "timesteps",
    [
        pytest.param(("h0", "h1", "h2"), id="labels"),
        pytest.param(("2030", "2040", "2050"), id="years"),
        pytest.param(("2024-01-01", "2024-01-02", "2024-01-03"), id="days"),
        pytest.param(("2024-01-01 00:00:00", "2024-01-01 01:00:00", "h2"), id="one is not a date"),
        pytest.param(
            (
                "2024-01-01 00:00:00+00:00",
                "2024-01-01 01:00:00+00:00",
                "2024-01-01 02:00:00+00:00",
            ),
            id="with a zone",
        ),
        pytest.param(("2024-01-01 00:00", "2024-13-01 00:00", "2024-01-02 00:00"), id="month 13"),
        pytest.param(
            ("2024-01-01T00:00", "2024-01-01 00:00:00", "2024-01-01 01:00:00"),
            id="two name one time",
        ),
    ],
)
def test_the_written_file_holds_the_timesteps_as_text_when_one_is_not_a_date_and_time(
    tmp_path: Path, timesteps: tuple[str, ...]
) -> None:
    opened = _write(_build_document(timesteps), tmp_path / "island.nc")

    assert opened.snapshots.tolist() == list(timesteps)


def test_the_written_file_holds_the_constraints_where_an_import_reads_them(
    tmp_path: Path,
) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.meta == {"composer": {"constraints": [_CONSTRAINT]}}


def test_a_solved_versions_file_holds_its_outputs_and_objective(tmp_path: Path) -> None:
    opened = _write(_build_solved_document(), tmp_path / "island.nc")

    assert opened.generators.at["gas", "p_nom_opt"] == 2000.0
    assert opened.generators_t.p["gas"].tolist() == [100.0, 200.0, 150.0]
    assert (opened.objective, opened.objective_constant) == (18000.0, 500.0)


@pytest.mark.parametrize(
    "document",
    [
        pytest.param(_build_document(), id="not run"),
        pytest.param(_build_solved_document(), id="solved"),
    ],
)
def test_a_new_import_of_the_file_gives_the_same_inputs_and_constraints(
    tmp_path: Path, document: dict[str, Any]
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(document), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported == NetworkModel.model_validate(_build_document())
