from __future__ import annotations

from pathlib import Path

from tz_ps_calliope import ReadModel
from tz_ps_ports import LoadFailureReason, NetworkLoadError

from tz_ps_reader_calliope._netcdf import read_netcdf_model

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
    # Imported here, not at the top: a host reading only .nc files has no Calliope.
    try:
        from tz_ps_reader_calliope._model_yaml import read_model_yaml
    except ModuleNotFoundError as error:
        if (error.name or "").split(".")[0] != "calliope":
            raise
        raise NetworkLoadError(
            LoadFailureReason.LOAD_FAILED,
            "reading a model.yaml needs Calliope; install tz-ps-reader-calliope[yaml]",
        ) from error
    return read_model_yaml(path)
