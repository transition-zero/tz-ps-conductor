"""Results as parquet under the storage root, queried with DuckDB.

A run's results are written once and read back filtered, which is what a columnar file
is for, and what any other tool can read without going through this service. Where they
live beyond a local directory is #10 and is deliberately still open.
"""

from __future__ import annotations

import logging
import shutil
import uuid
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import duckdb
from tz_ps_models import (
    ComponentKey,
    ExtendedFloat,
    Parameter,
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
from tz_ps_datawarehouse.result_warehouse import ResultParameterQuery, ResultWarehouse

logger = logging.getLogger(__name__)

_META = "meta.parquet"
_ATTRIBUTES = "attributes.parquet"
_PARAMETERS = "parameters.parquet"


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
        framework_name, timesteps = self._meta(run_id)
        attributes = self._query(
            f"SELECT name, value FROM read_parquet('{self._file(run_id, _ATTRIBUTES)}')"
        )
        parameters = self._query(f"SELECT * FROM read_parquet('{self._file(run_id, _PARAMETERS)}')")
        logger.debug("read results for run %r", run_id)
        return RunResult(
            framework_name=framework_name,
            timesteps=timesteps,
            attributes=tuple(
                RunAttribute(name=name, value=to_value(value)) for name, value in attributes
            ),
            result_parameters=parameters_by_component(parameters),
        )

    def exists(self, run_id: RunId) -> bool:
        return self._directory(run_id).is_dir()

    def attribute(self, run_id: RunId, name: str) -> ExtendedFloat:
        self._require(run_id)
        rows = self._query(
            f"SELECT value FROM read_parquet('{self._file(run_id, _ATTRIBUTES)}') WHERE name = ?",
            [name],
        )
        if not rows:
            log_and_raise(logger, UnknownAttributeError(f"run {run_id!r} produced no {name!r}"))
        return to_value(rows[0][0])

    def timesteps(self, run_id: RunId) -> tuple[str, ...]:
        return self._meta(run_id)[1]

    def result_parameters(
        self, query: ResultParameterQuery
    ) -> Mapping[ComponentKey, tuple[Parameter, ...]]:
        self._require(query.run_id)
        predicates, arguments = _filters(query)
        rows = self._query(
            f"SELECT * FROM read_parquet('{self._file(query.run_id, _PARAMETERS)}') "
            f"WHERE {' AND '.join(predicates)} ORDER BY timestep_index",
            arguments,
        )
        logger.debug("read %d result values for run %r", len(rows), query.run_id)
        return parameters_by_component(rows)

    def _meta(self, run_id: RunId) -> tuple[str, tuple[str, ...]]:
        self._require(run_id)
        rows = self._query(
            f"SELECT framework_name, timesteps FROM read_parquet('{self._file(run_id, _META)}')"
        )
        return rows[0][0], tuple(rows[0][1])

    def _query(self, statement: str, arguments: Sequence[Any] | None = None) -> list[Any]:
        with duckdb.connect() as connection:
            return connection.execute(statement, arguments).fetchall()

    def _require(self, run_id: RunId) -> None:
        if not self.exists(run_id):
            log_and_raise(logger, UnknownResultError(run_id))

    def _directory(self, run_id: RunId) -> Path:
        # A run id is a uuid hex, so it needs none of _paths.encode_segment's escaping.
        return self._root / run_id

    def _file(self, run_id: RunId, name: str) -> str:
        # as_posix, or the path carries backslashes DuckDB reads as escapes on Windows.
        return (self._directory(run_id) / name).as_posix()


def _filters(query: ResultParameterQuery) -> tuple[list[str], list[Any]]:
    predicates = ["attribute = ?"]
    arguments: list[Any] = [query.attribute]
    if query.start is not None:
        predicates.append("timestep_index >= ?")
        arguments.append(query.start)
    if query.end is not None:
        predicates.append("timestep_index < ?")
        arguments.append(query.end)
    for name, value in query.coordinates.items():
        # A subset match: the row may hold coordinates the query does not name.
        predicates.append("json_extract_string(coordinates, ?) = ?")
        arguments += [name, value]
    return predicates, arguments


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
