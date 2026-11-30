"""The settings a connection over a filesystem here carries."""

from __future__ import annotations

from pathlib import Path

from tz_ps_duckdb_filesystem import build_connection_settings

GIB = 1024**3


def test_the_settings_turn_insertion_order_off(tmp_path: Path) -> None:
    """Without this the parquet writer holds each finished row group until its turn in the
    query's row order, and that buffer does not spill."""
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["preserve_insertion_order"] == "false"


def test_the_settings_carry_the_budget_in_bytes(tmp_path: Path) -> None:
    """In bytes, never DuckDB's own ``1GB`` spelling, which only a connection knows."""
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["memory_limit"] == f"{GIB}B"


def test_the_settings_carry_the_spill_directory(tmp_path: Path) -> None:
    found = dict(build_connection_settings(GIB, tmp_path))

    assert found["temp_directory"] == tmp_path.as_posix()
