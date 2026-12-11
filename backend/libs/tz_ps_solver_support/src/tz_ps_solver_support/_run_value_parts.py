"""Run values written to local scratch space one frame at a time, so that no process holds
every row at once."""

from __future__ import annotations

import tempfile
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path

import duckdb
from pandas import DataFrame
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, RUN_VALUES_URL
from tz_ps_models import COMPUTED_MEASURES_KEY, RUN_VALUES_COLUMNS
from tz_ps_ports import SolveLimits

from tz_ps_solver_support._duckdb import encode_sql_literal

RUN_VALUE_TYPES = {
    "kind": "VARCHAR",
    "name": "VARCHAR",
    "component_type": "VARCHAR",
    "component_name": "VARCHAR",
    "bus": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
}

_REGISTERED_PART = "run_value_part"


class RunValueParts:
    def __init__(self, connection: duckdb.DuckDBPyConnection, directory: Path) -> None:
        self._connection = connection
        self._directory = directory
        self._paths: list[Path] = []

    @property
    def paths(self) -> tuple[Path, ...]:
        return tuple(self._paths)

    def write_part(self, frame: DataFrame) -> None:
        """``frame`` holds a column for each of ``RUN_VALUES_COLUMNS``, in any order."""
        if frame.empty:
            return
        path = self._directory / f"part-{len(self._paths):06d}.parquet"
        self._connection.register(_REGISTERED_PART, frame)
        try:
            self._connection.execute(
                f"COPY (SELECT {build_run_values_projection()} FROM {_REGISTERED_PART}) "
                f"TO {encode_sql_literal(path)} ({PARQUET_COPY_OPTIONS})"
            )
        finally:
            self._connection.unregister(_REGISTERED_PART)
        self._paths.append(path)

    def write_object(self, measures: Sequence[str]) -> None:
        """The run values object of the handover the connection is over, from every part.
        ``measures`` names every measure computed, as ``SolvedNetwork.measures`` does."""
        write_run_values_object(self._connection, self, measures)


@contextmanager
def open_run_value_parts(
    connection: duckdb.DuckDBPyConnection, limits: SolveLimits | None
) -> Iterator[RunValueParts]:
    """The parts live under the spill directory, and are deleted when the block ends. They
    are written through ``connection``, so a job holds one DuckDB allowance, not one for its
    reads and another for its parts."""
    scratch = None if limits is None else limits.spill_directory
    if scratch is not None:
        scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="run-values-", dir=scratch) as directory:
        yield RunValueParts(connection, Path(directory))


def write_run_values_object(
    connection: duckdb.DuckDBPyConnection,
    run_values: RunValueParts | None,
    measures: Sequence[str],
) -> None:
    """Written whether or not the solve computed any, so that a version's empty set of run
    values reads apart from one written before they existed."""
    metadata = f"KV_METADATA {{{COMPUTED_MEASURES_KEY}: {encode_sql_literal(','.join(measures))}}}"
    connection.execute(
        f"COPY ({_build_run_values_query(run_values)}) TO {encode_sql_literal(RUN_VALUES_URL)} "
        f"({PARQUET_COPY_OPTIONS}, {metadata})"
    )


def _build_run_values_query(run_values: RunValueParts | None) -> str:
    if run_values is None or not run_values.paths:
        projection = ", ".join(
            f"NULL::{RUN_VALUE_TYPES[name]} AS {name}" for name in RUN_VALUES_COLUMNS
        )
        return f"SELECT {projection} WHERE false"
    paths = ", ".join(encode_sql_literal(path) for path in run_values.paths)
    return f"SELECT {build_run_values_projection()} FROM read_parquet([{paths}])"


def build_run_values_projection() -> str:
    return ", ".join(f"{name}::{RUN_VALUE_TYPES[name]} AS {name}" for name in RUN_VALUES_COLUMNS)
