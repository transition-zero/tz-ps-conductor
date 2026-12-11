from __future__ import annotations

import io
import json
import math
from collections.abc import Buffer, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import duckdb
import pytest
from pandas import DataFrame
from tz_ps_models import RUN_VALUES_COLUMNS, FailureReason, ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ObjectNotFoundError,
    SolveError,
    SolveLimits,
    WritableBinaryStream,
)
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    _output_handover,
    open_connection,
    open_run_value_parts,
    write_output_handover,
    write_output_handover_through,
    write_run_values,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_DOCUMENT: dict[str, Any] = {
    "framework_name": "pypsa",
    "status": "succeeded",
    "metadata": {"objective": 5000.0, "solve_time": 0.5},
    "timesteps": ["h0", "h1"],
    "parameters": [],
}


def _handover() -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
    )


def _frames() -> tuple[SolvedFrame, ...]:
    return (
        SolvedFrame("Generator", "p", DataFrame({"gen_1": [500.0, 400.0]})),
        SolvedFrame("Load", "p_set", DataFrame({"load_1": [500.0, 400.0]})),
    )


def _rows_in(handover: NetworkHandover) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(
            "SELECT component_type, component_name, attribute, timestep_index, value "
            "FROM read_parquet('handover://series') ORDER BY 1, 2, 3, 4"
        ).fetchall()


def _handover_with_run_values() -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )


def _run_values_in(handover: NetworkHandover) -> tuple[list[str], list[tuple[Any, ...]]]:
    with open_connection(handover, None) as connection:
        result = connection.execute(
            "SELECT * FROM read_parquet('handover://run_values') ORDER BY ALL NULLS FIRST"
        )
        assert result.description is not None
        return [column[0] for column in result.description], result.fetchall()


def _build_supply_rows(timesteps: list[int | None], values: list[float]) -> DataFrame:
    count = len(values)
    return DataFrame(
        {
            "name": ["supply"] * count,
            "kind": ["measure"] * count,
            "component_type": ["Generator"] * count,
            "component_name": ["gen_1"] * count,
            "bus": ["north"] * count,
            "timestep_index": timesteps,
            "value": values,
        }
    )


def test_the_run_values_go_into_a_third_parquet_object_in_their_columns() -> None:
    handover = _handover_with_run_values()

    with (
        open_connection(handover, None) as connection,
        open_run_value_parts(connection, None) as parts,
    ):
        parts.write_part(_build_supply_rows([None, 0, 1], [900.0, 500.0, 400.0]))
        solved = SolvedNetwork(dict(_DOCUMENT), (), run_values=parts)
        write_output_handover_through(connection, handover, solved)

    assert _run_values_in(handover) == (
        list(RUN_VALUES_COLUMNS),
        [
            ("measure", "supply", "Generator", "gen_1", "north", None, 900.0),
            ("measure", "supply", "Generator", "gen_1", "north", 0, 500.0),
            ("measure", "supply", "Generator", "gen_1", "north", 1, 400.0),
        ],
    )


def test_every_part_of_the_run_values_goes_into_the_one_object() -> None:
    handover = _handover_with_run_values()

    with (
        open_connection(handover, None) as connection,
        open_run_value_parts(connection, None) as parts,
    ):
        parts.write_part(_build_supply_rows([0, 1], [500.0, 400.0]))
        parts.write_part(_build_supply_rows([None], [900.0]))
        write_run_values(handover, parts, ["supply"])

    assert _run_values_in(handover)[1] == [
        ("measure", "supply", "Generator", "gen_1", "north", None, 900.0),
        ("measure", "supply", "Generator", "gen_1", "north", 0, 500.0),
        ("measure", "supply", "Generator", "gen_1", "north", 1, 400.0),
    ]


def test_the_parts_sit_under_the_spill_directory_until_the_block_ends(tmp_path: Path) -> None:
    limits = SolveLimits(64 * 1024**2, tmp_path / "spill")

    with duckdb.connect() as connection, open_run_value_parts(connection, limits) as parts:
        parts.write_part(_build_supply_rows([0], [500.0]))
        held = [path.is_relative_to(limits.spill_directory) for path in parts.paths]

    assert (held, list(limits.spill_directory.iterdir())) == ([True], [])


def test_the_parts_are_written_through_the_job_s_one_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A connection of their own would hold a second query allowance beside the job's."""
    handover = _handover_with_run_values()

    with open_connection(handover, None) as connection, monkeypatch.context() as patched:
        patched.setattr(duckdb, "connect", _refuse_a_second_connection)
        with open_run_value_parts(connection, None) as parts:
            parts.write_part(_build_supply_rows([0], [500.0]))
            write_run_values(handover, parts, ["supply"])

    assert _run_values_in(handover)[1] == [
        ("measure", "supply", "Generator", "gen_1", "north", 0, 500.0)
    ]


def _refuse_a_second_connection(*arguments: Any, **settings: Any) -> duckdb.DuckDBPyConnection:
    raise AssertionError("a second DuckDB connection was opened")


def test_a_solve_that_computed_no_run_values_still_writes_their_object() -> None:
    handover = _handover_with_run_values()

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), ()), None)

    assert _run_values_in(handover) == (list(RUN_VALUES_COLUMNS), [])


def test_the_topology_object_holds_the_document() -> None:
    handover = _handover()

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), ()), None)

    with handover.open_topology_for_read() as stream:
        assert json.loads(stream.read().decode("utf-8")) == _DOCUMENT


def test_every_frame_goes_into_one_parquet_object() -> None:
    handover = _handover()

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), _frames()), None)

    assert _rows_in(handover) == [
        ("Generator", "gen_1", "p", 0, 500.0),
        ("Generator", "gen_1", "p", 1, 400.0),
        ("Load", "load_1", "p_set", 0, 500.0),
        ("Load", "load_1", "p_set", 1, 400.0),
    ]


def test_a_solve_that_produced_no_series_still_writes_a_parquet_object() -> None:
    """The warehouse groups that object to discover which series a handover holds, so an
    absent one is a failure rather than an empty result."""
    handover = _handover()

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), ()), None)

    assert _rows_in(handover) == []


def test_the_rows_carry_the_series_columns_in_order() -> None:
    handover = _handover()

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), _frames()), None)

    with open_connection(handover, None) as connection:
        found = connection.execute("SELECT * FROM read_parquet('handover://series')").description

    assert found is not None
    assert [column[0] for column in found] == [
        "component_type",
        "component_name",
        "attribute",
        "timestep_index",
        "value",
    ]


def test_a_value_that_is_not_a_number_keeps_its_row() -> None:
    """The warehouse refuses a series with a timestep missing, and leaves a series holding
    NaN out of the results whole. DuckDB reads a pandas NaN as NULL, so a NaN must not be
    dropped on the way to parquet."""
    handover = _handover()
    frames = (SolvedFrame("Generator", "p", DataFrame({"gen_1": [float("nan"), 400.0]})),)

    write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), frames), None)

    rows = _rows_in(handover)
    assert [row[:4] for row in rows] == [
        ("Generator", "gen_1", "p", 0),
        ("Generator", "gen_1", "p", 1),
    ]
    assert math.isnan(rows[0][4])
    assert rows[1][4] == 400.0


def test_a_component_named_timestep_index_does_not_collide_with_the_position_column() -> None:
    # "timestep_index" is a valid component name and pypsa reserves nothing, so it can
    # be a column of the solved frame. Inserting the position under the same name raises.
    handover = _handover()
    solved = SolvedNetwork(
        _DOCUMENT,
        (SolvedFrame("Generator", "p", DataFrame({"timestep_index": [500.0, 400.0]})),),
    )

    write_output_handover(handover, solved, None)

    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT component_name, timestep_index, value "
            "FROM read_parquet('handover://series') ORDER BY timestep_index"
        ).fetchall()
    assert found == [("timestep_index", 0, 500.0), ("timestep_index", 1, 400.0)]


def test_two_components_whose_names_differ_only_in_letter_case_each_keep_their_name() -> None:
    handover = _handover()
    frame = DataFrame({"bus A": [1.0, 2.0], "bus a": [3.0, 4.0]})
    solved = SolvedNetwork(_DOCUMENT, (SolvedFrame("Bus", "marginal_price", frame),))

    write_output_handover(handover, solved, None)

    assert [(row[1], row[3], row[4]) for row in _rows_in(handover)] == [
        ("bus A", 0, 1.0),
        ("bus A", 1, 2.0),
        ("bus a", 0, 3.0),
        ("bus a", 1, 4.0),
    ]


def test_the_write_leaves_the_solved_frame_s_columns_as_they_were() -> None:
    handover = _handover()
    frame = DataFrame({"gen_1": [500.0, 400.0]})

    write_output_handover(
        handover, SolvedNetwork(_DOCUMENT, (SolvedFrame("Generator", "p", frame),)), None
    )

    assert list(frame.columns) == ["gen_1"]


class _FailingSeriesStream(InMemoryObjectStore):
    """Commits the topology object, then fails the first write of the series object."""

    def __init__(self, series: ObjectKey) -> None:
        super().__init__()
        self._series = series

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        with super().open_for_write(key) as stream:
            if key == self._series:
                yield _RaisingStream()
            else:
                yield stream


class _RaisingStream(io.BytesIO):
    def write(self, buffer: Buffer, /) -> int:
        raise OSError("the disk is full")


def test_a_failed_write_leaves_no_output_handover() -> None:
    """The topology object is committed before the series write starts, so without the
    discard a reader finds a document and no series, and reads the handover as whole."""
    series = ObjectKey("out/series.parquet")
    handover = NetworkHandover(
        _FailingSeriesStream(series), topology=ObjectKey("out/topology.json"), series=series
    )

    # DuckDB wraps a failure raised inside the filesystem, and neither the wrapper type
    # nor its wording is a contract, so this asserts on what the write leaves behind.
    with pytest.raises(Exception):  # noqa: B017, PT011
        write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), _frames()), None)

    with pytest.raises(ObjectNotFoundError):
        handover.open_topology_for_read()
    with pytest.raises(ObjectNotFoundError):
        handover.open_series_for_read()


def test_duckdb_running_out_of_memory_is_a_solve_that_ran_out_of_memory(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    def _write_series(connection: object, frames: object) -> None:
        raise duckdb.OutOfMemoryException("could not allocate block of size 256.0 KiB")

    monkeypatch.setattr(_output_handover, "_write_series", _write_series)
    handover = _handover()

    # Act
    with pytest.raises(SolveError) as raised:
        write_output_handover(handover, SolvedNetwork(dict(_DOCUMENT), _frames()), None)

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "DuckDB ran out of memory: could not allocate block of size 256.0 KiB",
    )
    with pytest.raises(ObjectNotFoundError):
        handover.open_topology_for_read()
