"""A staged series' gap reads as a gap.

`read_staged_series` says a timestep a series holds no value at is NaN, and the engine
reads a NaN as a cell it does not hold. DuckDB answers a NULL in a masked numpy array, and
the mask carries the gap: dropped, the gap reads as the 0.0 under it, so a total counts a
zero the version does not hold and a division by it is refused.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ObjectKey, SeriesIdentity
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.derived_value_results import read_staged_series
from tz_ps_conductor.series_patch import SeriesChangeStaging

TIMESTEPS = 3

_ROWS = (("Generator", "g0", "p_max_pu", 0, 2.0), ("Generator", "g0", "p_max_pu", 2, 4.0))
"""The second timestep holds no value, which the staged rows carry as a NULL."""


def _build_staging(tmp_path: Path) -> SeriesChangeStaging:
    import duckdb

    held = tmp_path / "staged.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?)", list(_ROWS))
        connection.execute("INSERT INTO held VALUES ('Generator', 'g0', 'p_max_pu', 1, NULL)")
        connection.execute(f"COPY held TO '{held.as_posix()}' (FORMAT parquet)")
    stored = StoredObject(InMemoryObjectStore(), ObjectKey("staging/series.parquet"))
    with stored.open_for_write() as stream:
        stream.write(held.read_bytes())
    return SeriesChangeStaging(
        stored, ComponentTypeSpellings(()), DuckdbLimits(256 * 1024 * 1024, tmp_path / "tmp")
    )


def test_a_staged_series_holding_no_value_at_a_timestep_reads_that_cell_as_a_gap(
    tmp_path: Path,
) -> None:
    # Arrange
    staging = _build_staging(tmp_path)

    # Act
    found = read_staged_series(staging, TIMESTEPS)

    # Assert
    held = found[SeriesIdentity("Generator", "g0", "p_max_pu")]
    assert held[0] == pytest.approx(2.0)
    assert np.isnan(held[1])
    assert held[2] == pytest.approx(4.0)
