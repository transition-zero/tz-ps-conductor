"""A file may carry its timesteps on the `snapshots` coordinate itself.

Current PyPSA writes the dimension as positions and the dates in a level variable
beside it, `snapshots_snapshot`. An older writer, which PyPSA-Eur files still come
from, puts the dates on the coordinate and writes no level variable. Such a file holds
them as `datetime64[ns]`, whose `.item()` answers an `int`, because `datetime` holds no
nanoseconds, so the reader must keep the array rather than convert each value.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so an import can build components
import xarray as xr
from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_files_pypsa._projection import _read_snapshots
from tz_ps_models import Framework, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME

_DATES = pd.date_range("2013-01-01", periods=3, freq="h")
_LABELS = ("2013-01-01 00:00:00", "2013-01-01 01:00:00", "2013-01-01 02:00:00")


def _write_file_with_a_level_variable(path: Path) -> Path:
    """One bus and an hourly load, as current PyPSA writes them."""
    # Typed `Any` because PyPSA types `set_snapshots` as taking a `Sequence`, which a
    # pandas index is not.
    network: Any = pypsa.Network()
    network.set_snapshots(_DATES)
    network.add("Bus", "zone", v_nom=380.0)
    network.add("Load", "demand", bus="zone", p_set=[100.0, 200.0, 150.0])
    written = path / "with_a_level_variable.nc"
    network.export_to_netcdf(written)
    return written


def _write_file_with_the_values_on_the_coordinate(path: Path, values: Any) -> Path:
    """The same network with its level variables dropped and `values` on the coordinate.

    `snapshots_weightings` stays, so the file holds a `snapshots`-prefixed variable that
    is not a level, which is what the PyPSA-Eur file holds.
    """
    dataset = xr.load_dataset(_write_file_with_a_level_variable(path))
    for variable in [str(name) for name in dataset.variables]:
        if variable.startswith("snapshots_"):
            dataset = dataset.drop_vars(variable)
    dataset = dataset.assign_coords(snapshots=values)
    dataset["snapshots_weightings"] = ("snapshots", np.ones(dataset.sizes["snapshots"]))
    written = path / "on_the_coordinate.nc"
    dataset.to_netcdf(written)
    return written


def _import_file(path: Path) -> NetworkModel:
    return Framework.get(FRAMEWORK_NAME).import_network(PyPSANetCDF().read(path))


def test_dates_on_the_coordinate_import_as_dates(tmp_path: Path) -> None:
    written = _write_file_with_the_values_on_the_coordinate(tmp_path, _DATES.values)

    assert _import_file(written).timesteps == _LABELS


def test_dates_in_a_level_variable_import_as_dates(tmp_path: Path) -> None:
    written = _write_file_with_a_level_variable(tmp_path)

    assert _import_file(written).timesteps == _LABELS


@pytest.mark.parametrize(
    ("durations", "expected"),
    [
        pytest.param(
            pd.to_timedelta([0, 1, 2], unit="h").values,
            ("P0DT0H0M0S", "P0DT1H0M0S", "P0DT2H0M0S"),
            id="hours",
        ),
        pytest.param(
            pd.to_timedelta([0, 1, 2], unit="ns").values,
            ("P0DT0H0M0S", "P0DT0H0M0.000000001S", "P0DT0H0M0.000000002S"),
            id="nanoseconds",
        ),
    ],
)
def test_durations_on_the_coordinate_import_as_durations(
    tmp_path: Path, durations: Any, expected: tuple[str, ...]
) -> None:
    """A coordinate xarray decodes as `timedelta64` is a relative time axis, so each
    timestep takes the ISO 8601 form of its duration. The nanosecond file holds the kind
    that needs the kept array, because `.item()` answers an `int` at that resolution.
    """
    written = _write_file_with_the_values_on_the_coordinate(tmp_path, durations)

    assert _import_file(written).timesteps == expected


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        pytest.param(np.array([0, 1, 2]), ("0", "1", "2"), id="integers"),
        pytest.param(np.array(["h0", "h1", "h2"]), ("h0", "h1", "h2"), id="text"),
    ],
)
def test_values_that_are_not_dates_on_the_coordinate_import_unchanged(
    tmp_path: Path, values: Any, expected: tuple[str, ...]
) -> None:
    written = _write_file_with_the_values_on_the_coordinate(tmp_path, values)

    assert _import_file(written).timesteps == expected


def test_a_network_imported_from_dates_on_the_coordinate_exports_as_dates(
    tmp_path: Path,
) -> None:
    written = _write_file_with_the_values_on_the_coordinate(tmp_path, _DATES.values)
    model = _import_file(written)

    exported = tmp_path / "exported.nc"
    PyPSANetCDF().write(model, exported)

    assert pypsa.Network(exported).snapshots.equals(pd.DatetimeIndex(_DATES))


def test_a_coordinate_of_fixed_width_characters_reads_as_text() -> None:
    """A writer that is not xarray holds text as fixed-width characters, and the values
    come back as bytes, so `str(value)` would name each timestep `b'h0'`."""
    dataset = xr.Dataset(coords={"snapshots": np.array([b"h0", b"h1"], dtype="S2")})

    read = _read_snapshots(dataset)

    assert read is not None
    assert list(read) == ["h0", "h1"]
