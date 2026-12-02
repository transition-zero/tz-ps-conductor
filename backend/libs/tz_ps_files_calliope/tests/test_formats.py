from __future__ import annotations

import importlib
import sys
from pathlib import Path

import pytest
from tz_ps_files_calliope import CalliopeNetCDF, CalliopeYaml
from tz_ps_ports import NetworkFileReader, NetworkFileWriter, NetworkLoadError
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"


@pytest.mark.parametrize(
    ("advertised", "described"),
    [
        (CalliopeNetCDF, ("calliope-netcdf", "Calliope", "Calliope NetCDF", ".nc", True)),
        (CalliopeYaml, ("calliope-yaml", "Calliope", "Calliope model.yaml", ".yaml", False)),
    ],
)
def test_each_calliope_format_is_described_once(
    advertised: type[NetworkFileReader], described: tuple[str, str, str, str, bool]
) -> None:
    file_format = advertised()

    assert (
        file_format.format,
        file_format.framework,
        file_format.title,
        file_format.file_extension,
        file_format.is_self_contained,
    ) == described


@pytest.mark.parametrize(
    ("advertised", "is_writer"), [(CalliopeNetCDF, True), (CalliopeYaml, False)]
)
def test_the_netcdf_format_reads_and_writes_and_the_yaml_format_only_reads(
    advertised: type[NetworkFileReader], is_writer: bool
) -> None:
    file_format = advertised()

    assert (
        isinstance(file_format, NetworkFileReader),
        isinstance(file_format, NetworkFileWriter),
    ) == (True, is_writer)


def test_the_netcdf_format_reads_a_netcdf_file_without_calliope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange: the package is imported afresh, so an import of calliope anywhere in it
    # fails here.
    monkeypatch.setitem(sys.modules, "calliope", None)
    for name in [name for name in sys.modules if name.startswith("tz_ps_files_calliope")]:
        monkeypatch.delitem(sys.modules, name)
    package = importlib.import_module("tz_ps_files_calliope")

    # Act
    read = package.CalliopeNetCDF().read(FIXTURES / "national_scale.nc")

    # Assert
    assert len(read.timesteps) == 120


def test_the_yaml_format_reads_through_calliope(tmp_path: Path) -> None:
    path = tmp_path / "model.yaml"
    path.write_text("config: {init: {name: nothing}}\n", encoding="utf-8")

    with pytest.raises(NetworkLoadError, match="Calliope could not read the model"):
        CalliopeYaml().read(path)
