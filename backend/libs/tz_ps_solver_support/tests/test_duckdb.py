from __future__ import annotations

import os
from pathlib import Path

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolveLimits
from tz_ps_solver_support._duckdb import encode_sql_literal, open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


def _handover() -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )


def _limits(root: Path) -> SolveLimits:
    return SolveLimits(memory_limit_bytes=536_870_912, spill_directory=root / "spill")


def test_a_connection_applies_the_memory_budget(tmp_path: Path) -> None:
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('memory_limit')").fetchone()

    assert found is not None
    assert found[0] == "512.0 MiB"


def test_a_connection_applies_the_spill_directory(tmp_path: Path) -> None:
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('temp_directory')").fetchone()

    assert found is not None
    assert found[0] == (tmp_path / "spill").as_posix()


def test_a_connection_writes_rows_in_any_order(tmp_path: Path) -> None:
    """On DuckDB's default the parquet writer holds each finished row group until its turn
    in the query's row order, and that buffer neither spills nor shrinks as DuckDB adds
    threads, so a wide machine passes the budget on a write a narrow one completes."""
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('preserve_insertion_order')").fetchone()

    assert found is not None
    assert found[0] is False


def test_a_connection_affords_each_thread_a_share_of_the_budget(tmp_path: Path) -> None:
    """512 MiB over the 128 MiB a thread of a large query needs."""
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('threads')").fetchone()

    assert found is not None
    assert found[0] == min(os.process_cpu_count() or 1, 4)


def test_the_spill_directory_is_created(tmp_path: Path) -> None:
    """DuckDB spills into it under load, and it will not make the directory itself."""
    with open_connection(_handover(), _limits(tmp_path)):
        pass

    assert (tmp_path / "spill").is_dir()


def test_no_limits_applies_no_setting_of_ours(tmp_path: Path) -> None:
    """None means no limit for a solve in this process, so the machine decides.

    Asserted against the limits a budget would have applied rather than against DuckDB's
    own default, which is its to change.
    """
    with open_connection(_handover(), None) as connection:
        found = connection.execute(
            "SELECT current_setting('temp_directory'), current_setting('memory_limit')"
        ).fetchone()

    assert found is not None
    assert found[0] != (tmp_path / "spill").as_posix()
    assert found[1] != "512.0 MiB"


def test_no_limits_makes_no_spill_directory(tmp_path: Path) -> None:
    with open_connection(_handover(), None):
        pass

    assert not (tmp_path / "spill").exists()


def test_a_connection_resolves_the_handover_protocol() -> None:
    handover = _handover()

    with open_connection(handover, None) as connection:
        connection.execute("COPY (SELECT 1 AS value) TO 'handover://series' (FORMAT PARQUET)")

    assert handover.open_series_for_read().read()[:4] == b"PAR1"


@pytest.mark.parametrize(("value", "expected"), [("plain", "'plain'"), ("it's", "'it''s'")])
def test_a_literal_closes_over_a_quote(value: str, expected: str) -> None:
    assert encode_sql_literal(value) == expected
