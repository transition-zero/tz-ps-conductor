from __future__ import annotations

from pathlib import Path

from tz_ps_calliope import ReadModel
from tz_ps_ports import LoadFailureReason, NetworkLoadError

from tz_ps_files_calliope._netcdf import read_netcdf_model

_YAML_SUFFIXES = frozenset({".yaml", ".yml"})


def load_calliope_model(path: Path | str) -> ReadModel:
    suffix = Path(path).suffix.lower()
    if suffix == ".nc":
        return read_netcdf_model(path)
    if suffix in _YAML_SUFFIXES:
        return _read_model_yaml(path)
    raise NetworkLoadError(
        LoadFailureReason.UNREADABLE_CONTENT,
        "a Calliope model is read from a NetCDF file (.nc) or a model.yaml (.yaml, .yml); "
        f"the suffix {suffix!r} is not one",
    )


def _read_model_yaml(path: Path | str) -> ReadModel:
    # Imported here, not at the top, so a .nc read does not import Calliope.
    from tz_ps_files_calliope._model_yaml import read_model_yaml

    return read_model_yaml(path)
