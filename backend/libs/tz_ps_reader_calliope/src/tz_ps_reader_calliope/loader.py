from __future__ import annotations

from pathlib import Path

from tz_ps_calliope import ReadModel
from tz_ps_ports import LoadFailureReason, NetworkLoadError

from tz_ps_reader_calliope._netcdf import read_netcdf_model


def load_calliope_model(path: Path | str) -> ReadModel:
    suffix = Path(path).suffix.lower()
    if suffix == ".nc":
        return read_netcdf_model(path)
    raise NetworkLoadError(
        LoadFailureReason.UNREADABLE_CONTENT,
        f"a Calliope model is read from a NetCDF file (.nc); the suffix {suffix!r} is not one",
    )
