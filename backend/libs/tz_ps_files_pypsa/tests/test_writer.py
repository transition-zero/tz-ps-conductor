from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_models import ComponentKey, Framework, NetworkFileWarning, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_reader_support import open_dataset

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


def _build_document_without_series(timesteps: tuple[str, ...]) -> dict[str, Any]:
    document = _build_document(timesteps)
    document["components"][1]["p_set"] = 150.0
    return document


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
            ("2024-01-01T00:00:00", "2024-01-01T01:00:00", "2024-01-01T02:00:00"), id="with a T"
        ),
        pytest.param(("2024-01-01 00:00", "2024-01-01 01:00", "2024-01-01 02:00"), id="no seconds"),
        pytest.param(
            ("2024-01-01T00:00", "2024-01-01 00:00:00", "2024-01-01 01:00:00"),
            id="two name one time",
        ),
    ],
)
def test_the_written_file_holds_the_timesteps_as_text_when_one_would_not_import_as_the_same_text(
    tmp_path: Path, timesteps: tuple[str, ...]
) -> None:
    opened = _write(_build_document(timesteps), tmp_path / "island.nc")

    assert opened.snapshots.tolist() == list(timesteps)


def test_the_written_file_holds_the_constraints_where_an_import_reads_them(
    tmp_path: Path,
) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.meta == {"conductor": {"constraints": [_CONSTRAINT]}}


def test_the_written_file_holds_every_variable_uncompressed(tmp_path: Path) -> None:
    # pypsa compresses with zlib level 4 when the caller names no compression, and that
    # cost 17 s of the 18 s write of a 110 million value network.
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document()), path)

    with open_dataset(path) as dataset:
        compressed = [name for name in dataset.variables if dataset[name].encoding.get("zlib")]

    assert compressed == []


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


@pytest.mark.parametrize(
    "timesteps",
    [
        pytest.param(_HOURS, id="dates"),
        pytest.param(
            (
                "2024-01-01 00:00:00.500000",
                "2024-01-01 01:00:00.500000",
                "2024-01-01 02:00:00.500000",
            ),
            id="dates with a fraction",
        ),
        pytest.param(
            ("2024-01-01T00:00:00", "2024-01-01T01:00:00", "2024-01-01T02:00:00"), id="with a T"
        ),
        pytest.param(("2024-01-01 00:00", "2024-01-01 01:00", "2024-01-01 02:00"), id="no seconds"),
        pytest.param(
            ("2024-01-01 00:00:00.5", "2024-01-01 01:00:00.5", "2024-01-01 02:00:00.5"),
            id="a short fraction",
        ),
        pytest.param(("h0", "h1", "h2"), id="labels"),
        pytest.param(("2030", "2040", "2050"), id="years"),
    ],
)
def test_a_new_import_of_the_file_gives_back_each_timestep_as_written(
    tmp_path: Path, timesteps: tuple[str, ...]
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document(timesteps)), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps == timesteps


@pytest.mark.parametrize(
    "timesteps",
    [pytest.param((), id="no timesteps"), pytest.param(("now",), id="one timestep named now")],
)
def test_a_new_import_of_the_file_of_a_network_without_series_gives_the_same_timesteps(
    tmp_path: Path, timesteps: tuple[str, ...], caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    document = _build_document_without_series(timesteps)
    PyPSANetCDF().write(NetworkModel.model_validate(document), path)

    # Act
    with caplog.at_level("WARNING"):
        imported = _import_again(path)

    # Assert
    assert imported == NetworkModel.model_validate(document)
    assert [
        warning
        for record in caplog.records
        if (warning := NetworkFileWarning.find_in_log_record(record)) is not None
    ] == []


def test_a_new_import_reads_the_snapshot_a_person_set_in_the_file_of_a_network_without_timesteps(
    tmp_path: Path,
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document_without_series(())), path)
    edited = pypsa.Network(path)
    edited.set_snapshots(["2030"])
    edited.loads_t.p_set["demand"] = [175.0]
    edited.export_to_netcdf(str(path))

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps == ("2030",)
    demand = imported.find_component(ComponentKey(name="demand", component_type="Load"))
    assert demand is not None
    assert demand.find_value("p_set") == 175.0
