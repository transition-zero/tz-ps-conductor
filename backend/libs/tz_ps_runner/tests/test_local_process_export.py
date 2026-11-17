"""``LocalProcessExporter.write_file`` writes an export's file in a process of its own, as a
solve runs, against stand-ins from ``tz_ps_testing.solve_process_stand_ins``."""

from __future__ import annotations

import functools
import os
import pickle
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, HandoverKeys, ObjectKey
from tz_ps_ports import SolveError
from tz_ps_runner import (
    ExportFileRecord,
    LocalProcessExporter,
    PreparedExportFactory,
    SolveProcessSettings,
)
from tz_ps_testing import solve_process_stand_ins as stand_ins

_POLL_SECONDS = 0.01

_RECORD = ExportFileRecord(
    export_id="export-1",
    file_format="pypsa-netcdf",
    framework="PyPSA",
    handover=HandoverKeys(
        topology=ObjectKey("exports/export-1/input/topology.json"),
        series=ObjectKey("exports/export-1/input/series.parquet"),
    ),
    file_key=ObjectKey("exports/export-1/file"),
)


def _exporter(
    tmp_path: Path, build_prepared_export: PreparedExportFactory | None
) -> LocalProcessExporter:
    settings = SolveProcessSettings(
        stand_ins.build_a_success,
        tmp_path / "work",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        _POLL_SECONDS,
        build_prepared_export=build_prepared_export,
    )
    return LocalProcessExporter(settings)


def test_the_file_is_written_in_another_process_in_a_directory_of_its_own(tmp_path: Path) -> None:
    # Arrange
    kept = tmp_path / "kept"
    keep = functools.partial(stand_ins.build_an_export_that_keeps_its_record, kept)

    # Act
    _exporter(tmp_path, keep).write_file(_RECORD)

    # Assert
    pid, export_id, file_format, had_a_directory = pickle.loads(kept.read_bytes())
    assert pid != os.getpid()
    assert (export_id, file_format, had_a_directory) == ("export-1", "pypsa-netcdf", True)
    assert list((tmp_path / "work").iterdir()) == []


def test_an_error_in_the_write_is_raised_with_its_type_and_message(tmp_path: Path) -> None:
    raise_one = functools.partial(
        stand_ins.build_an_export_that_raises, RuntimeError("no such carrier")
    )

    with pytest.raises(SolveError) as raised:
        _exporter(tmp_path, raise_one).write_file(_RECORD)

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "RuntimeError: no such carrier",
    )


def test_a_write_that_runs_out_of_memory_is_raised_as_out_of_memory(tmp_path: Path) -> None:
    raise_one = functools.partial(stand_ins.build_an_export_that_raises, MemoryError())

    with pytest.raises(SolveError) as raised:
        _exporter(tmp_path, raise_one).write_file(_RECORD)

    assert raised.value.reason is FailureReason.OUT_OF_MEMORY


def test_a_process_that_writes_no_exports_refuses_one(tmp_path: Path) -> None:
    with pytest.raises(SolveError) as raised:
        _exporter(tmp_path, None).write_file(_RECORD)

    assert raised.value.reason is FailureReason.SOLVER_ERROR
