"""``LocalProcessExporter.write_file`` writes an export's file in a process of its own, as a
solve runs, against stand-ins from ``tz_ps_testing.solve_process_stand_ins``."""

from __future__ import annotations

import functools
import os
import pickle
import time
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, HandoverKeys, ObjectKey
from tz_ps_models.network_export import build_unresolved_constraint_problem
from tz_ps_ports import SolveCancelledError, SolveError, UnwritableNetworkError
from tz_ps_runner import (
    ExportFileRecord,
    LocalProcessExporter,
    PreparedExportFactory,
    SolveProcessSettings,
)
from tz_ps_testing import solve_process_stand_ins as stand_ins

_POLL_SECONDS = 0.01
_KILL_DEADLINE_SECONDS = 10.0
_QUIET_SECONDS = 0.5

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


class _NeverCancelled:
    def is_cancelled(self) -> bool:
        return False


class _CancelledOnceStarted:
    def __init__(self, heartbeat: Path) -> None:
        self._heartbeat = heartbeat
        self.cancelled_at: float | None = None

    def is_cancelled(self) -> bool:
        if self.cancelled_at is None and self._heartbeat.exists():
            self.cancelled_at = time.monotonic()
        return self.cancelled_at is not None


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
    _exporter(tmp_path, keep).write_file(_RECORD, _NeverCancelled())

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
        _exporter(tmp_path, raise_one).write_file(_RECORD, _NeverCancelled())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "RuntimeError: no such carrier",
    )


def test_the_problems_a_refused_write_located_cross_back_from_the_process(
    tmp_path: Path,
) -> None:
    # Arrange
    problem = build_unresolved_constraint_problem(
        "ghost", "the constraint does not resolve on Calliope"
    )
    raise_one = functools.partial(
        stand_ins.build_an_export_that_raises, UnwritableNetworkError((problem,))
    )

    # Act
    with pytest.raises(UnwritableNetworkError) as raised:
        _exporter(tmp_path, raise_one).write_file(_RECORD, _NeverCancelled())

    # Assert
    assert raised.value.problems == (problem,)
    assert str(raised.value) == str(UnwritableNetworkError((problem,)))


def test_a_refused_write_that_located_nothing_crosses_back_with_its_words(
    tmp_path: Path,
) -> None:
    # Arrange
    refusal = UnwritableNetworkError(detail="calliope refused the model: no carrier")
    raise_one = functools.partial(stand_ins.build_an_export_that_raises, refusal)

    # Act
    with pytest.raises(UnwritableNetworkError) as raised:
        _exporter(tmp_path, raise_one).write_file(_RECORD, _NeverCancelled())

    # Assert
    assert (raised.value.problems, str(raised.value)) == (
        (),
        "calliope refused the model: no carrier",
    )


def test_a_write_that_runs_out_of_memory_is_raised_as_out_of_memory(tmp_path: Path) -> None:
    raise_one = functools.partial(stand_ins.build_an_export_that_raises, MemoryError())

    with pytest.raises(SolveError) as raised:
        _exporter(tmp_path, raise_one).write_file(_RECORD, _NeverCancelled())

    assert raised.value.reason is FailureReason.OUT_OF_MEMORY


def test_a_process_that_writes_no_exports_refuses_one(tmp_path: Path) -> None:
    with pytest.raises(SolveError) as raised:
        _exporter(tmp_path, None).write_file(_RECORD, _NeverCancelled())

    assert raised.value.reason is FailureReason.SOLVER_ERROR


def test_a_cancelled_write_kills_its_process_and_raises(tmp_path: Path) -> None:
    # Arrange
    heartbeat = tmp_path / "heartbeat"
    cancellation = _CancelledOnceStarted(heartbeat)
    beat = functools.partial(stand_ins.build_an_export_that_beats_into, heartbeat)

    # Act
    with pytest.raises(SolveCancelledError):
        _exporter(tmp_path, beat).write_file(_RECORD, cancellation)

    # Assert
    assert cancellation.cancelled_at is not None
    assert time.monotonic() - cancellation.cancelled_at < _KILL_DEADLINE_SECONDS
    size = heartbeat.stat().st_size
    time.sleep(_QUIET_SECONDS)
    assert heartbeat.stat().st_size == size
