from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
import pytest
import xarray as xr
from tz_ps_models import NetworkFileWarning
from tz_ps_reader_pypsa.loader import load_pypsa_network

if TYPE_CHECKING:
    import pypsa

# The reader does not install PyPSA, which only writes the files these tests read.
pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)


def _write(path: Path, network: pypsa.Network, legacy: list[float] | None = None) -> Path:
    dataset = network.export_to_netcdf()
    if legacy is not None:
        dataset["snapshots_weightings"] = ("snapshots", np.array(legacy))
    dataset.to_netcdf(path)
    return path


def _build_network() -> pypsa.Network:
    import pypsa

    network = pypsa.Network()
    network.set_snapshots(list(pd.date_range("2030-01-01", periods=3, freq="3h")))
    network.add("Bus", "b1")
    return network


def test_a_file_holding_both_forms_reads_the_current_weightings_as_pypsa_does(
    tmp_path: Path,
) -> None:
    # Arrange
    network = _build_network()
    network.snapshot_weightings["objective"] = [2.0, 2.0, 2.0]
    path = _write(tmp_path / "both.nc", network, legacy=[5.0, 5.0, 5.0])

    # Act
    read = load_pypsa_network(path).snapshot_weightings

    import pypsa

    # Assert
    assert read.to_dict(orient="list") == pypsa.Network(path).snapshot_weightings.to_dict(
        orient="list"
    )
    assert list(read["objective"]) == [2.0, 2.0, 2.0]


def test_a_file_whose_investment_periods_are_weighted_warns_that_they_are_left_out(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    network = _build_network()
    network.investment_periods = [2030, 2040]
    network.investment_period_weightings["objective"] = [1.0, 0.5]
    dataset: xr.Dataset = network.export_to_netcdf()
    path = tmp_path / "periods.nc"
    dataset.to_netcdf(path)

    # Act
    with caplog.at_level("WARNING"):
        load_pypsa_network(path)

    # Assert
    warnings = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    located = {warning.location: warning.message for warning in warnings if warning is not None}
    assert list(located) == ["investment_periods_objective"]
    assert "1.0 on 1 period, 0.5 on 1 period" in located["investment_periods_objective"]
