from __future__ import annotations

from pathlib import Path

from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_files_pypsa.loader import load_pypsa_network
from tz_ps_ports import NetworkFileReader, NetworkFileWriter

WRITTEN_BY_PYPSA_1_4_0 = Path(__file__).parent / "fixtures" / "written_by_pypsa_1_4_0.nc"


def test_the_pypsa_netcdf_format_is_described_once() -> None:
    described = PyPSANetCDF()

    assert (
        described.format,
        described.framework,
        described.title,
        described.file_extension,
        described.is_self_contained,
        described.holds_results,
    ) == ("pypsa-netcdf", "PyPSA", "PyPSA NetCDF", ".nc", True, True)


def test_the_pypsa_netcdf_format_reads_and_writes() -> None:
    described = PyPSANetCDF()

    assert (
        isinstance(described, NetworkFileReader),
        isinstance(described, NetworkFileWriter),
    ) == (True, True)


def test_the_pypsa_netcdf_format_reads_what_the_loader_reads() -> None:
    read = PyPSANetCDF().read(WRITTEN_BY_PYPSA_1_4_0)

    assert [group.name for group in read.components] == [
        group.name for group in load_pypsa_network(WRITTEN_BY_PYPSA_1_4_0).components
    ]
