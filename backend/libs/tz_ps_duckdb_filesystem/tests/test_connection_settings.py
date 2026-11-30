"""The settings a bridge connection carries, and the thread count they derive."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_duckdb_filesystem import build_connection_settings
from tz_ps_duckdb_filesystem.connection_settings import BYTES_PER_THREAD, calculate_thread_count

GIB = 1024**3
MIB = 1024**2

_A_WIDE_MACHINE = 64
_A_NARROW_MACHINE = 4


@pytest.fixture
def wide_machine(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: _A_WIDE_MACHINE)


@pytest.fixture
def narrow_machine(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: _A_NARROW_MACHINE)


def test_the_thread_count_is_the_budget_divided_by_one_thread_s_share(wide_machine: None) -> None:
    assert calculate_thread_count(8 * BYTES_PER_THREAD) == 8


def test_the_thread_count_never_passes_the_machine_s_own_count(narrow_machine: None) -> None:
    assert calculate_thread_count(8 * BYTES_PER_THREAD) == _A_NARROW_MACHINE


def test_a_budget_under_one_thread_s_share_still_affords_one_thread(wide_machine: None) -> None:
    """DuckDB refuses a count of zero, and a connection with no thread runs nothing."""
    assert calculate_thread_count(MIB) == 1


def test_a_machine_whose_count_cannot_be_read_affords_one_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: None)

    assert calculate_thread_count(8 * BYTES_PER_THREAD) == 1


def test_the_settings_turn_insertion_order_off(tmp_path: Path) -> None:
    """The write buffers each finished row group until its turn without this, and that
    buffer does not spill."""
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["preserve_insertion_order"] == "false"


def test_the_settings_carry_the_budget_in_bytes(tmp_path: Path) -> None:
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["memory_limit"] == f"{GIB}B"


def test_the_settings_carry_the_spill_directory(tmp_path: Path) -> None:
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["temp_directory"] == tmp_path.as_posix()


def test_the_settings_carry_the_thread_count(tmp_path: Path, wide_machine: None) -> None:
    found = dict(build_connection_settings(8 * BYTES_PER_THREAD, tmp_path))

    assert found["threads"] == "8"
