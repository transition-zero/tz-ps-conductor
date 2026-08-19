"""Results as parquet under the storage root, queried with DuckDB.

A run's results are written once and read back filtered, which is what a columnar file
is for, and what any other tool can read without going through this service. Where they
live beyond a local directory is #10 and is deliberately still open.
"""

from __future__ import annotations

import logging
import shutil
import uuid
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import duckdb
from tz_ps_models import (
    ExtendedFloat,
    RecordResult,
    RunAttribute,
    RunId,
    RunResult,
    UnknownAttributeError,
)

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._parquet_records import (
    ATTRIBUTE_COLUMNS,
    META_COLUMNS,
    PARAMETER_COLUMNS,
    attribute_rows,
    parameter_rows,
    parameters_by_component,
    to_value,
)
from tz_ps_datawarehouse.errors import UnknownResultError
from tz_ps_datawarehouse.result_warehouse import ResultWarehouse

logger = logging.getLogger(__name__)

_META = "meta.parquet"
_ATTRIBUTES = "attributes.parquet"
_PARAMETERS = "parameters.parquet"

_META_FIELDS = "framework_name, timesteps"
_ATTRIBUTE_FIELDS = "name, value"


class DuckDbResultWarehouse(ResultWarehouse):
    def __init__(self, root: Path) -> None:
        self._root = root

    def put(self, run_id: RunId, results: RunResult) -> RecordResult:
        if self.exists(run_id):
            logger.info("run %r already has results; the stored copy stands", run_id)
            return RecordResult.DUPLICATE
        staged = self._root / f"{run_id}.{uuid.uuid4().hex}.tmp"
        try:
            _write(staged, results)
            return self._publish(staged, run_id)
        finally:
            shutil.rmtree(staged, ignore_errors=True)

    def _publish(self, staged: Path, run_id: RunId) -> RecordResult:
        """Renaming the whole directory is what leaves the previous state behind when a
        write fails partway: nothing is visible under the run until all of it is."""
        try:
            staged.replace(self._directory(run_id))
        except OSError:
            # Another writer published first; its copy is as good as ours.
            logger.info("run %r was published concurrently; the stored copy stands", run_id)
            return RecordResult.DUPLICATE
        logger.info("stored results for run %r", run_id)
        return RecordResult.APPLIED

    def get(self, run_id: RunId) -> RunResult:
        self._require(run_id)
        with duckdb.connect() as connection:
            meta = _fetch(connection, self._select(run_id, _META, _META_FIELDS))
            attributes = _fetch(connection, self._select(run_id, _ATTRIBUTES, _ATTRIBUTE_FIELDS))
            parameters = _fetch(connection, self._select(run_id, _PARAMETERS, "*"))
        logger.debug("read results for run %r", run_id)
        return _to_result(meta[0], attributes, parameters)

    def exists(self, run_id: RunId) -> bool:
        return self._directory(run_id).is_dir()

    def attribute(self, run_id: RunId, name: str) -> ExtendedFloat:
        self._require(run_id)
        rows = self._query(f"{self._select(run_id, _ATTRIBUTES, 'value')} WHERE name = ?", [name])
        if not rows:
            log_and_raise(logger, UnknownAttributeError(f"run {run_id!r} produced no {name!r}"))
        return to_value(rows[0][0])

    def timesteps(self, run_id: RunId) -> tuple[str, ...]:
        self._require(run_id)
        rows = self._query(self._select(run_id, _META, _META_FIELDS))
        return tuple(rows[0][1])

    def _select(self, run_id: RunId, file_name: str, fields: str) -> str:
        return f"SELECT {fields} FROM read_parquet('{self._file(run_id, file_name)}')"

    def _query(self, statement: str, arguments: Sequence[Any] | None = None) -> list[Any]:
        with duckdb.connect() as connection:
            return _fetch(connection, statement, arguments)

    def _require(self, run_id: RunId) -> None:
        if not self.exists(run_id):
            log_and_raise(logger, UnknownResultError(run_id))

    def _directory(self, run_id: RunId) -> Path:
        # A run id is a uuid hex, so it needs none of _paths.encode_segment's escaping.
        return self._root / run_id

    def _file(self, run_id: RunId, name: str) -> str:
        # as_posix, or the path carries backslashes DuckDB reads as escapes on Windows.
        return (self._directory(run_id) / name).as_posix()


def _fetch(
    connection: duckdb.DuckDBPyConnection,
    statement: str,
    arguments: Sequence[Any] | None = None,
) -> list[Any]:
    return connection.execute(statement, arguments).fetchall()


def _to_result(meta: tuple[Any, ...], attributes: list[Any], parameters: list[Any]) -> RunResult:
    return RunResult(
        framework_name=meta[0],
        timesteps=tuple(meta[1]),
        attributes=tuple(
            RunAttribute(name=name, value=to_value(value)) for name, value in attributes
        ),
        result_parameters=parameters_by_component(parameters),
    )


def _write(staged: Path, results: RunResult) -> None:
    staged.mkdir(parents=True)
    with duckdb.connect() as connection:
        _copy_out(
            connection,
            META_COLUMNS,
            [(results.framework_name, list(results.timesteps))],
            staged / _META,
        )
        _copy_out(
            connection,
            ATTRIBUTE_COLUMNS,
            attribute_rows((each.name, each.value) for each in results.attributes),
            staged / _ATTRIBUTES,
        )
        _copy_out(
            connection,
            PARAMETER_COLUMNS,
            parameter_rows(results.result_parameters),
            staged / _PARAMETERS,
        )


def _copy_out(
    connection: duckdb.DuckDBPyConnection,
    columns: tuple[str, ...],
    rows: Sequence[tuple[Any, ...]],
    path: Path,
) -> None:
    """Staged through a table rather than an arrow frame, so this needs no pyarrow."""
    table = path.stem
    connection.execute(f"CREATE TABLE {table} ({', '.join(columns)})")
    if rows:
        placeholders = ", ".join("?" * len(columns))
        connection.executemany(f"INSERT INTO {table} VALUES ({placeholders})", rows)
    connection.execute(f"COPY {table} TO '{path.as_posix()}' (FORMAT PARQUET)")
