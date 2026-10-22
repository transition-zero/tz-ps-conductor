from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_solver_sienna.parameters import RunParameters
from tz_ps_solver_sienna.run_directory import PARAMS, SYSTEM_DOCUMENT, write_inputs

from tests.support.sienna_files import read_c_sys5
from tests.support.sienna_fixtures import add_carried_dynamics_and_forecast
from tz_ps_composer import Network


@pytest.fixture
def carrying(tmp_path: Path) -> Network:
    """c_sys5 with a dynamic converter and a Deterministic forecast, both carried."""
    path = add_carried_dynamics_and_forecast(read_c_sys5()).write(tmp_path / "source", "system")
    return Network.load_network_file("Sienna", path, name="c-sys")


def test_the_run_directory_holds_the_modelled_components_alone(
    carrying: Network, tmp_path: Path
) -> None:
    # Arrange
    directory = tmp_path / "run"
    directory.mkdir()

    # Act
    write_inputs(directory, carrying.model, RunParameters())

    # Assert
    document = json.loads((directory / SYSTEM_DOCUMENT).read_text(encoding="utf-8"))
    assert set(document["components"]) == {"ACBus", "Arc", "Line", "PowerLoad", "ThermalStandard"}
    series_types = {row["time_series_type"] for row in document["time_series_associations"]}
    assert series_types == {"SingleTimeSeries"}
    assert (directory / document["time_series_storage_file"]).is_file()


def test_the_run_directory_holds_the_solve_parameters(carrying: Network, tmp_path: Path) -> None:
    # Arrange
    directory = tmp_path / "run"
    directory.mkdir()
    parameters = RunParameters(use_slacks=True, time_limit=5.0, solver_options={"presolve": "on"})

    # Act
    write_inputs(directory, carrying.model, parameters)

    # Assert
    held = json.loads((directory / PARAMS).read_text(encoding="utf-8"))
    assert held == {"use_slacks": True, "time_limit": 5.0, "solver_options": {"presolve": "on"}}
