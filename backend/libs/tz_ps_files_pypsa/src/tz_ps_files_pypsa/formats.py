from __future__ import annotations

from pathlib import Path

from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkFileReader, NetworkFileWriter

from tz_ps_files_pypsa._projection import ReadNetwork
from tz_ps_files_pypsa.loader import load_pypsa_network


class PyPSANetCDF(NetworkFileReader, NetworkFileWriter):
    format = "pypsa-netcdf"
    framework = "PyPSA"
    title = "PyPSA NetCDF"
    file_extension = ".nc"
    is_self_contained = True
    holds_results = True

    def read(self, path: Path) -> ReadNetwork:
        return load_pypsa_network(path)

    def write(self, model: NetworkModel, path: Path) -> None:
        # Imported here, because the server loads this class in a process that never imports pypsa.
        from tz_ps_files_pypsa.writer import write_pypsa_netcdf

        write_pypsa_netcdf(model, path)
