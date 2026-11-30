"""What the warehouse applies to every DuckDB connection it opens.

The settings are the bridge's, so a solve and a publish cannot carry different ones over
the same parquet. The bridge's own suite holds what each setting is for.
"""

from __future__ import annotations

from pathlib import Path

from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, DuckdbLimits


def test_the_settings_carry_the_budget_and_the_temp_directory(tmp_path: Path) -> None:
    found = dict(DuckdbLimits.build_default(tmp_path).settings)

    assert found["memory_limit"] == f"{DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES}B"
    assert found["temp_directory"].endswith("duckdb-temp")


def test_a_publish_writes_rows_in_any_order(tmp_path: Path) -> None:
    found = dict(DuckdbLimits.build_default(tmp_path).settings)

    assert found["preserve_insertion_order"] == "false"
