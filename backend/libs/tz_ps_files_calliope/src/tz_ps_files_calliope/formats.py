from __future__ import annotations

from pathlib import Path

from tz_ps_calliope import ReadModel
from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkFileReader, NetworkFileWriter

from tz_ps_files_calliope._netcdf import read_netcdf_model


class CalliopeNetCDF(NetworkFileReader, NetworkFileWriter):
    format = "calliope-netcdf"
    framework = "Calliope"
    title = "Calliope NetCDF"
    file_extension = ".nc"
    is_self_contained = True

    def read(self, path: Path) -> ReadModel:
        return read_netcdf_model(path)

    def write(self, model: NetworkModel, path: Path) -> None:
        # Imported here, not at the top, so the API process does not import Calliope.
        from tz_ps_files_calliope.writer import write_calliope_netcdf

        write_calliope_netcdf(model, path)


class CalliopeYaml(NetworkFileReader):
    format = "calliope-yaml"
    framework = "Calliope"
    title = "Calliope model.yaml"
    file_extension = ".yaml"
    # Calliope reads every file that a model.yaml names, anywhere on the disk.
    is_self_contained = False

    def read(self, path: Path) -> ReadModel:
        # Imported here, not at the top, so the API process does not import Calliope.
        from tz_ps_files_calliope._model_yaml import read_model_yaml

        return read_model_yaml(path)
