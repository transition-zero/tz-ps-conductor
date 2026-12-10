"""Run values written to local scratch space one frame at a time, so that no process holds
every row at once."""

from __future__ import annotations

import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import duckdb
from pandas import DataFrame
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS
from tz_ps_models import RUN_VALUES_COLUMNS
from tz_ps_ports import SolveLimits

from tz_ps_solver_support._duckdb import encode_sql_literal, set_limits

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


@contextmanager
def open_run_value_parts(limits: SolveLimits | None) -> Iterator[RunValueParts]:
    """The parts live under the spill directory, and are deleted when the block ends."""
    scratch = None if limits is None else limits.spill_directory
    if scratch is not None:
        scratch.mkdir(parents=True, exist_ok=True)
    with (
        tempfile.TemporaryDirectory(prefix="run-values-", dir=scratch) as directory,
        duckdb.connect() as connection,
    ):
        set_limits(connection, limits)
        yield RunValueParts(connection, Path(directory))


def build_run_values_projection() -> str:
    return ", ".join(f"{name}::{RUN_VALUE_TYPES[name]} AS {name}" for name in RUN_VALUES_COLUMNS)
