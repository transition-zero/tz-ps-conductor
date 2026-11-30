"""What the warehouse applies to every DuckDB connection it opens.

The settings a connection needs are the bridge's, so a solve and a publish cannot carry
different ones over the same parquet. The bridge's own suite holds how each is worked out.
"""

from __future__ import annotations

import os
from pathlib import Path

from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, DuckdbLimits

MIB = 1024**2


def test_the_settings_carry_the_budget_and_the_temp_directory(tmp_path: Path) -> None:
    found = dict(DuckdbLimits.build_default(tmp_path).settings)

    assert found["memory_limit"] == f"{DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES}B"
    assert found["temp_directory"].endswith("duckdb-temp")


def test_a_publish_writes_rows_in_any_order(tmp_path: Path) -> None:
    """A publish writes a version's series with one COPY, as a solve writes its handover,
    so it meets the same buffer that neither spills nor shrinks as DuckDB adds threads."""
    found = dict(DuckdbLimits.build_default(tmp_path).settings)

    assert found["preserve_insertion_order"] == "false"


def test_a_publish_affords_each_thread_a_share_of_the_budget(tmp_path: Path) -> None:
    """512 MiB over the 128 MiB a thread of a large query needs."""
    found = dict(DuckdbLimits(512 * MIB, tmp_path).settings)

    assert found["threads"] == str(min(os.process_cpu_count() or 1, 4))
