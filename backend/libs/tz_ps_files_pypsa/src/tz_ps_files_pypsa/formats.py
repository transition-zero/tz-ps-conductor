from __future__ import annotations

from pathlib import Path

from tz_ps_ports import NetworkFileReader

from tz_ps_files_pypsa._projection import ReadNetwork
from tz_ps_files_pypsa.loader import load_pypsa_network


class PyPSANetCDF(NetworkFileReader):
    format = "pypsa-netcdf"
    framework = "PyPSA"
    title = "PyPSA NetCDF"
    file_extension = ".nc"
    is_self_contained = True

    def read(self, path: Path) -> ReadNetwork:
        return load_pypsa_network(path)
