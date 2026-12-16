"""A measure failure is stored under the metadata field ``application_version``, which a
version written before the field was named the retry key still holds."""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
from tz_ps_datawarehouse import DuckdbLimits
from tz_ps_datawarehouse.adapters.outbound._run_values import (
    read_measure_failures,
    write_measure_failures,
)
from tz_ps_models import FAILED_MEASURES_KEY, MeasureFailure


def _limits(tmp_path: Path) -> DuckdbLimits:
    return DuckdbLimits.build_default(tmp_path)


def test_a_failure_stored_under_the_application_version_reads_as_its_retry_key(
    tmp_path: Path,
) -> None:
    # Arrange
    stored = tmp_path / "run_values.parquet"
    legacy = json.dumps({"cost": {"reason": "boom", "application_version": "26"}})
    duckdb.execute(
        f"COPY (SELECT 1 AS row) TO '{stored.as_posix()}' "
        f"(FORMAT parquet, KV_METADATA {{{FAILED_MEASURES_KEY}: '{legacy}'}})"
    )

    # Act
    failures = read_measure_failures(stored, _limits(tmp_path))

    # Assert
    assert failures == [MeasureFailure("cost", "boom", "26")]


def test_a_recorded_failure_stores_its_retry_key_as_the_application_version(
    tmp_path: Path,
) -> None:
    # Arrange
    written = tmp_path / "run_values.parquet"

    # Act
    write_measure_failures(
        None, [MeasureFailure("cost", "boom", "key")], written, _limits(tmp_path)
    )

    # Assert
    (value,) = duckdb.execute(
        "SELECT decode(value) FROM parquet_kv_metadata(?) WHERE decode(key) = ?",
        [written.as_posix(), FAILED_MEASURES_KEY],
    ).fetchone() or (None,)
    assert json.loads(str(value)) == {"cost": {"reason": "boom", "application_version": "key"}}
