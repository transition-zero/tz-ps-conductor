from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_models import NetworkModel
from tz_ps_ports import (
    NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
    NetworkFileFormat,
    NetworkFileReader,
    NetworkFileWriter,
)


class _Described:
    format = "example-netcdf"
    framework = "Example"
    title = "Example NetCDF"
    file_extension = ".nc"
    is_self_contained = True


class _Reader(_Described):
    def read(self, path: Path) -> Any:
        return path


class _Writer(_Described):
    def write(self, model: NetworkModel, path: Path) -> None:
        return None


class _ReaderWithoutATitle:
    format = "example-netcdf"
    framework = "Example"
    file_extension = ".nc"
    is_self_contained = True

    def read(self, path: Path) -> Any:
        return path


def test_the_entry_point_group_is_named_once() -> None:
    assert NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP == "tz_ps_composer.network_file_formats"


def test_a_class_that_reads_is_a_reader_and_not_a_writer() -> None:
    reader = _Reader()

    assert (isinstance(reader, NetworkFileReader), isinstance(reader, NetworkFileWriter)) == (
        True,
        False,
    )


def test_a_class_that_writes_is_a_writer_and_not_a_reader() -> None:
    writer = _Writer()

    assert (isinstance(writer, NetworkFileReader), isinstance(writer, NetworkFileWriter)) == (
        False,
        True,
    )


def test_a_class_without_every_description_is_not_a_format() -> None:
    incomplete = _ReaderWithoutATitle()

    assert (
        isinstance(incomplete, NetworkFileFormat),
        isinstance(incomplete, NetworkFileReader),
    ) == (
        False,
        False,
    )


@pytest.mark.parametrize(
    "name",
    [
        "Solver",
        "Executor",
        "NetworkFileFormat",
        "NetworkFileReader",
        "NetworkFileWriter",
        "NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP",
    ],
)
def test_every_plug_in_contract_is_exported_together(name: str) -> None:
    import tz_ps_ports

    assert name in tz_ps_ports.__all__
