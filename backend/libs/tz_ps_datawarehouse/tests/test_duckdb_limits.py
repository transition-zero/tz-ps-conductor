"""What the warehouse applies to every DuckDB connection it opens.

The settings are the bridge's, so a solve and a publish cannot carry different ones over
the same parquet. The bridge's own suite holds what each setting is for.
"""

from __future__ import annotations

from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, DuckdbLimits


def test_the_statements_carry_the_budget_and_the_spill_directory(tmp_path: Path) -> None:
    limits = DuckdbLimits.build_default(tmp_path)

    found = limits.build_statements_in(tmp_path / "duckdb-temp" / "one")

    assert f"SET memory_limit='{DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES}B'" in found
    assert any(held.startswith("SET temp_directory='") for held in found)
    assert any(held.endswith("duckdb-temp/one'") for held in found)


def test_each_connection_spills_where_it_is_told_to(tmp_path: Path) -> None:
    """Two connections that share a spill directory write the same file names and corrupt
    each other's blocks, so the directory is the caller's to name."""
    limits = DuckdbLimits.build_default(tmp_path)

    one = limits.build_statements_in(tmp_path / "one")
    two = limits.build_statements_in(tmp_path / "two")

    assert one != two


def test_a_spill_directory_holding_a_quotation_mark_is_escaped(tmp_path: Path) -> None:
    """Every caller executes the statement as it comes, so the quoting belongs here."""
    limits = DuckdbLimits.build_default(tmp_path)

    found = limits.build_statements_in(tmp_path / "it's")

    assert any("it''s" in held for held in found)


def test_two_connections_at_once_spill_into_folders_of_their_own(tmp_path: Path) -> None:
    """Two that share one write the same file names: one then answers "Corrupt temporary
    file" or fails to remove a block while the other still runs."""
    limits = DuckdbLimits(64 * 1024 * 1024, tmp_path / "duckdb-temp")

    with _open_connection(limits) as one, _open_connection(limits) as two:
        spilling = [
            connection.execute("SELECT current_setting('temp_directory')").fetchone()
            for connection in (one, two)
        ]

    assert all(found is not None for found in spilling)
    assert spilling[0] != spilling[1]


def test_a_connection_takes_its_spill_folder_away_with_it(tmp_path: Path) -> None:
    limits = DuckdbLimits(64 * 1024 * 1024, tmp_path / "duckdb-temp")

    with _open_connection(limits) as connection:
        (found,) = connection.execute("SELECT current_setting('temp_directory')").fetchone() or (
            "",
        )
        assert Path(str(found)).is_dir()

    assert not Path(str(found)).exists()
    assert list(limits.temp_directory.iterdir()) == []


def test_a_publish_writes_rows_in_any_order(tmp_path: Path) -> None:
    found = DuckdbLimits.build_default(tmp_path).build_statements_in(tmp_path)

    assert "SET preserve_insertion_order='false'" in found
