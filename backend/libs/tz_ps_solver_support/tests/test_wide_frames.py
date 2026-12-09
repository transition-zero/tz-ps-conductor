from __future__ import annotations

from pathlib import Path
from typing import cast

import duckdb
import pytest
from tz_ps_models import SERIES_COLUMNS, FailureReason, ObjectKey
from tz_ps_ports import NetworkHandover, SolveError, SolveLimits
from tz_ps_solver_support import RaggedSeriesError, open_connection, read_wide_frames
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_TIMESTEPS = ("h0", "h1", "h2")

Row = tuple[str, str, str, int, float]


def _write_output_handover(rows: list[Row]) -> NetworkHandover:
    """A handover whose parquet holds ``rows`` in exactly the order given.

    The insertion order is the physical order of the file, and these tests exist because
    the physical order and the lexical order differ.
    """
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    with open_connection(handover, None) as connection:
        connection.execute(
            "CREATE TABLE series (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        if rows:
            connection.executemany(
                f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})", rows
            )
        connection.execute("COPY (SELECT * FROM series) TO 'handover://series' (FORMAT PARQUET)")
    return handover


def _rows_out_of_lexical_order() -> list[Row]:
    """Insertion order gen_1, gen_2, gen_10; lexical order gen_1, gen_10, gen_2.

    Each generator gets its own hundred, so a column holding the wrong generator's
    numbers is visible at a glance.
    """
    names = ("gen_1", "gen_2", "gen_10")
    return [
        ("Generator", name, "p", step, float(position * 100 + step))
        for step in range(3)
        for position, name in enumerate(names)
    ]


def test_the_reshape_puts_each_component_in_its_own_column() -> None:
    """A reshape over the physical order puts gen_10's numbers in gen_2's column and
    reports no error."""
    handover = _write_output_handover(_rows_out_of_lexical_order())

    with open_connection(handover, None) as connection:
        frames = list(read_wide_frames(connection, _TIMESTEPS))

    assert list(frames[0].frame["gen_1"]) == pytest.approx([0.0, 1.0, 2.0])
    assert list(frames[0].frame["gen_2"]) == pytest.approx([100.0, 101.0, 102.0])
    assert list(frames[0].frame["gen_10"]) == pytest.approx([200.0, 201.0, 202.0])


def test_the_frame_is_indexed_by_the_networks_timesteps() -> None:
    handover = _write_output_handover(_rows_out_of_lexical_order())

    with open_connection(handover, None) as connection:
        frames = list(read_wide_frames(connection, _TIMESTEPS))

    assert list(frames[0].frame.index) == list(_TIMESTEPS)


def test_each_pair_of_component_type_and_attribute_gets_one_frame() -> None:
    rows: list[Row] = [("Generator", "gen_1", "p", step, 1.0) for step in range(3)]
    rows += [("Load", "load_1", "p_set", step, 2.0) for step in range(3)]
    handover = _write_output_handover(rows)

    with open_connection(handover, None) as connection:
        found = [
            (frame.component_type, frame.attribute)
            for frame in read_wide_frames(connection, _TIMESTEPS)
        ]

    assert found == [("Generator", "p"), ("Load", "p_set")]


def test_a_parquet_holding_no_row_yields_no_frame() -> None:
    handover = _write_output_handover([])

    with open_connection(handover, None) as connection:
        assert list(read_wide_frames(connection, _TIMESTEPS)) == []


def test_a_series_short_by_one_number_raises() -> None:
    """Without this guard the reshape answers a wrong frame or a numpy error, and
    neither names the series that is wrong."""
    handover = _write_output_handover(_rows_out_of_lexical_order()[:-1])

    with (
        open_connection(handover, None) as connection,
        pytest.raises(RaggedSeriesError, match="Generator"),
    ):
        list(read_wide_frames(connection, _TIMESTEPS))


def test_a_duplicate_coordinate_standing_in_for_a_missing_one_is_refused() -> None:
    # Two components over three timesteps is six rows either way, so a row count alone
    # cannot tell this from a complete grid, and the reshape would misplace every value
    # after the duplicate.
    rows: list[Row] = [
        ("Generator", "gas", "p", 0, 1.0),
        ("Generator", "gas", "p", 1, 2.0),
        ("Generator", "gas", "p", 1, 3.0),
        ("Generator", "wind", "p", 0, 4.0),
        ("Generator", "wind", "p", 1, 5.0),
        ("Generator", "wind", "p", 2, 6.0),
    ]

    with (
        open_connection(_write_output_handover(rows), None) as connection,
        pytest.raises(RaggedSeriesError, match="distinct coordinate"),
    ):
        list(read_wide_frames(connection, _TIMESTEPS))


def test_a_timestep_index_beyond_the_network_is_refused() -> None:
    rows: list[Row] = [
        ("Generator", "gas", "p", 0, 1.0),
        ("Generator", "gas", "p", 1, 2.0),
        ("Generator", "gas", "p", 7, 3.0),
    ]

    with (
        open_connection(_write_output_handover(rows), None) as connection,
        pytest.raises(RaggedSeriesError, match="timesteps 0 to 7"),
    ):
        list(read_wide_frames(connection, _TIMESTEPS))


def test_a_timestep_index_below_zero_is_refused() -> None:
    # Three rows over three distinct coordinates whose highest is 2, so only the lowest
    # tells this from a sound series. The reshape would read -1 as timestep 0.
    rows: list[Row] = [
        ("Generator", "gas", "p", -1, 1.0),
        ("Generator", "gas", "p", 1, 2.0),
        ("Generator", "gas", "p", 2, 3.0),
    ]

    with (
        open_connection(_write_output_handover(rows), None) as connection,
        pytest.raises(RaggedSeriesError, match="timesteps -1 to 2"),
    ):
        list(read_wide_frames(connection, _TIMESTEPS))


class _OutOfMemoryConnection:
    def execute(self, query: str) -> object:
        raise duckdb.OutOfMemoryException("could not allocate block of size 256.0 KiB")


def test_duckdb_running_out_of_memory_is_a_solve_that_ran_out_of_memory() -> None:
    connection = cast("duckdb.DuckDBPyConnection", _OutOfMemoryConnection())

    with pytest.raises(SolveError) as raised:
        list(read_wide_frames(connection, ["h0"]))

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "DuckDB ran out of memory: could not allocate block of size 256.0 KiB",
    )


_WIDE_COMPONENT_COUNT = 100_000
_WIDE_TIMESTEP_COUNT = 40
_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024


def _write_wide_handover() -> NetworkHandover:
    """One frame of four million values, written with no Python object for a value."""
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    with open_connection(handover, None) as connection:
        connection.execute(
            "COPY (SELECT 'Generator' AS component_type, "
            "'gen_' || (position // ?) AS component_name, 'p' AS attribute, "
            "(position % ?)::INTEGER AS timestep_index, position::DOUBLE AS value "
            "FROM range(?) AS positions(position)) "
            "TO 'handover://series' (FORMAT PARQUET)",
            [
                _WIDE_TIMESTEP_COUNT,
                _WIDE_TIMESTEP_COUNT,
                _WIDE_COMPONENT_COUNT * _WIDE_TIMESTEP_COUNT,
            ],
        )
    return handover


def test_a_frame_of_more_values_than_the_memory_limit_holds_is_read(tmp_path: Path) -> None:
    """DuckDB holds a part of the frame, so the limit bounds the read of any frame.

    A check of the grid that groups or counts the whole frame at once holds a row for
    each value and does not spill, so it fails here however sound the numbers are.
    """
    limits = SolveLimits(memory_limit_bytes=_MEMORY_LIMIT_BYTES, spill_directory=tmp_path / "spill")
    timesteps = [f"h{step}" for step in range(_WIDE_TIMESTEP_COUNT)]

    with open_connection(_write_wide_handover(), limits) as connection:
        frames = list(read_wide_frames(connection, timesteps))

    assert frames[0].frame.shape == (_WIDE_TIMESTEP_COUNT, _WIDE_COMPONENT_COUNT)
    assert frames[0].frame["gen_7"].iloc[3] == pytest.approx(7 * _WIDE_TIMESTEP_COUNT + 3)
