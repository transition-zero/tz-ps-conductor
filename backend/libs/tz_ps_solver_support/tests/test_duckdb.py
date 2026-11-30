from __future__ import annotations

import os
from pathlib import Path

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolveLimits
from tz_ps_solver_support._duckdb import (
    BYTES_PER_THREAD,
    calculate_thread_count,
    encode_sql_literal,
    open_connection,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


def _handover() -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )


_A_WIDE_MACHINE = 64
_A_NARROW_MACHINE = 4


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


def test_a_connection_affords_each_thread_a_share_of_the_budget(tmp_path: Path) -> None:
    """512 MiB over the 128 MiB a thread of a large query needs."""
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('threads')").fetchone()

    assert found is not None
    assert found[0] == min(os.process_cpu_count() or 1, 4)


def test_a_connection_leaves_insertion_order_alone(tmp_path: Path) -> None:
    """Turning it off makes the write stream, but it interleaves the series in the
    parquet, and the PostgreSQL staging aggregate then passes its own budget."""
    with open_connection(_handover(), _limits(tmp_path)) as connection:
        found = connection.execute("SELECT current_setting('preserve_insertion_order')").fetchone()

    assert found is not None
    assert found[0] is True


def test_the_thread_count_is_the_budget_divided_by_one_thread_s_share(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: _A_WIDE_MACHINE)

    assert calculate_thread_count(8 * BYTES_PER_THREAD) == 8


def test_the_thread_count_never_passes_the_machine_s_own_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: _A_NARROW_MACHINE)

    assert calculate_thread_count(8 * BYTES_PER_THREAD) == _A_NARROW_MACHINE


def test_a_budget_under_one_thread_s_share_still_affords_one_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DuckDB refuses a count of zero, and a connection with no thread runs nothing."""
    monkeypatch.setattr("os.process_cpu_count", lambda: _A_WIDE_MACHINE)

    assert calculate_thread_count(1024) == 1


def test_a_machine_whose_count_cannot_be_read_affords_one_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("os.process_cpu_count", lambda: None)

    assert calculate_thread_count(8 * BYTES_PER_THREAD) == 1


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
