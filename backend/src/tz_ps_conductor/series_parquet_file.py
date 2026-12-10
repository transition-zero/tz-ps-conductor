from __future__ import annotations

import re
import shutil
import uuid
from collections.abc import Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, override

from tz_ps_conductor.errors import (
    SeriesFileComponentNotFoundError,
    SeriesFileNotANumberError,
    SeriesFileRepeatedComponentError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_csv_file import BYTES_PER_STAGED_COLUMN, BYTES_PER_STAGED_VALUE
from tz_ps_conductor.series_patch import SeriesChangeTable, SeriesSource

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

_UNIT_SUFFIX = re.compile(r"^(.*?)\s*\[([^\]]*)\]$")

_NUMERIC_TYPES = frozenset(
    {
        "TINYINT",
        "SMALLINT",
        "INTEGER",
        "BIGINT",
        "HUGEINT",
        "UTINYINT",
        "USMALLINT",
        "UINTEGER",
        "UBIGINT",
        "UHUGEINT",
        "FLOAT",
        "DOUBLE",
    }
)

_LABELS = "series_parquet_labels"

_AXIS = "series_parquet_axis"

_COLUMNS = "series_parquet_columns"

_BATCH = "series_parquet_batch"

_TABLES = (_LABELS, _AXIS, _COLUMNS, _BATCH)


@dataclass(frozen=True)
class SeriesParquetFile(SeriesSource):
    """A Parquet file of the shape of a wide CSV: a text column of timestep labels, then a
    numeric column for each component. A NULL is a blank cell.

    The file is copied into the change's scratch folder and read there, so a path that
    holds a glob character reads that file alone, and a file replaced during the write
    changes nothing.
    """

    path: Path
    url_token: str
    attribute: str
    timesteps: Sequence[str]
    component_names: Collection[str]

    @override
    def write_into(self, table: SeriesChangeTable) -> None:
        folder = table.scratch / uuid.uuid4().hex
        connection = table.connection
        try:
            file = _ParquetFile(self.path, _copy_into(self.path, folder))
            fields = _read_fields(connection, file)
            _validate_label_field(file, fields[0])
            columns = _list_columns(file, fields, frozenset(self.component_names))
            _create_axis(connection, self.timesteps)
            _create_labels(connection, file)
            _validate_labels(connection, file.path)
            if columns:
                _create_columns(connection, self, columns)
            column_bytes = len(self.timesteps) * BYTES_PER_STAGED_VALUE + BYTES_PER_STAGED_COLUMN
            batch_columns = max(1, table.limits.memory_limit_bytes // column_bytes)
            for start in range(0, len(columns), batch_columns):
                _write_batch(table, file, columns[start : start + batch_columns])
        finally:
            for name in _TABLES:
                connection.execute(f"DROP TABLE IF EXISTS {name}")
            shutil.rmtree(folder, ignore_errors=True)


@dataclass(frozen=True)
class _ParquetFile:
    path: Path
    copy: Path

    def build_read(self, columns: Sequence[_Column]) -> str:
        """The label, then ``columns`` as DOUBLE, each selected by its position because
        DuckDB renames a column whose name repeats another's but for case."""
        kept = "".join(
            f", CAST(#{column.position + 1} AS DOUBLE) AS {column.sql_name}" for column in columns
        )
        return (
            f"(SELECT #1 AS label{kept} FROM read_parquet({_encode_literal(self.copy.as_posix())}))"
        )


@dataclass(frozen=True)
class _Field:
    name: str
    type: str


@dataclass(frozen=True)
class _Column:
    position: int
    header: str
    component_name: str | None
    """None for a column with no header, which may only be blank."""

    @property
    def sql_name(self) -> str:
        return f"c{self.position}"

    @property
    def location(self) -> str:
        return f"column {self.position + 1} ({self.header!r})"


def _copy_into(path: Path, folder: Path) -> Path:
    copy = folder / f"{uuid.uuid4().hex}.parquet"
    try:
        folder.mkdir()
        shutil.copyfile(path, copy)
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    return copy


@contextmanager
def _translate_read_errors(file: _ParquetFile) -> Iterator[None]:
    import duckdb

    try:
        yield
    except (duckdb.InvalidInputException, duckdb.IOException) as malformed:
        first = str(malformed).splitlines()[0].split("Error: ", 1)[-1]
        reason = first.replace(file.copy.as_posix(), file.path.name)
        raise UnreadableSeriesFileError(
            file.path, f"it cannot be read as Parquet: {reason}"
        ) from None


def _read_fields(connection: DuckDBPyConnection, file: _ParquetFile) -> list[_Field]:
    """The names are the file's own, which DuckDB's ``DESCRIBE`` is not for a repeat
    apart from case. A nested column adds rows to the schema, and the file is then
    refused for it, whatever it is named."""
    source = _encode_literal(file.copy.as_posix())
    with _translate_read_errors(file):
        described = connection.execute(f"DESCRIBE SELECT * FROM read_parquet({source})").fetchall()
        raw = connection.execute(f"SELECT name FROM parquet_schema({source}) OFFSET 1").fetchall()
    if not described:
        raise UnreadableSeriesFileError(file.path, "it holds no columns")
    names = raw if len(raw) == len(described) else described
    return [_Field(str(name[0]), str(row[1])) for name, row in zip(names, described, strict=True)]


def _validate_label_field(file: _ParquetFile, field: _Field) -> None:
    if field.type != "VARCHAR":
        raise SeriesFileTimestepsMismatchError(
            file.path, f"column 1 ({field.name!r}) holds {field.type} values, not timestep labels"
        )


def _list_columns(
    file: _ParquetFile, fields: Sequence[_Field], component_names: frozenset[str]
) -> list[_Column]:
    columns: list[_Column] = []
    first_position_of: dict[str, int] = {}
    for position, field in enumerate(fields[1:], start=1):
        component_name = None
        if field.name.strip():
            component_name = _find_component_name(field.name, component_names)
        column = _Column(position, field.name, component_name)
        if field.name.strip():
            if component_name is None:
                raise SeriesFileComponentNotFoundError(
                    file.path, f"{column.location} names no component"
                )
            if (first := first_position_of.get(component_name)) is not None:
                raise SeriesFileRepeatedComponentError(
                    file.path,
                    f"columns {first + 1} and {position + 1} both name {component_name!r}",
                )
            first_position_of[component_name] = position
        if field.type not in _NUMERIC_TYPES and not field.type.startswith("DECIMAL("):
            raise SeriesFileNotANumberError(
                file.path, f"{column.location} holds {field.type} values, not numbers"
            )
        columns.append(column)
    return columns


def _find_component_name(header: str, component_names: frozenset[str]) -> str | None:
    if header in component_names:
        return header
    found = _UNIT_SUFFIX.match(header)
    if found is not None and found[1] in component_names:
        return found[1]
    return None


def _encode_literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def _create_axis(connection: DuckDBPyConnection, timesteps: Sequence[str]) -> None:
    connection.execute(
        f"CREATE OR REPLACE TABLE {_AXIS} AS SELECT unnest($1) AS label, "
        "generate_subscripts($1, 1) - 1 AS position",
        [list(timesteps)],
    )


def _create_labels(connection: DuckDBPyConnection, file: _ParquetFile) -> None:
    """Every label but a blank one. A row with a blank label may only be blank, which each
    batch checks for its own columns."""
    with _translate_read_errors(file):
        connection.execute(
            f"CREATE OR REPLACE TABLE {_LABELS} AS SELECT label FROM {file.build_read(())} "
            "WHERE coalesce(label, '') <> ''"
        )


def _validate_labels(connection: DuckDBPyConnection, path: Path) -> None:
    """A label is the timestep it names exactly, once."""
    if found := _find_one(
        connection,
        f"SELECT label FROM {_LABELS} ANTI JOIN {_AXIS} USING (label) ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(
            path, f"{found[0]!r} is not a timestep of this network"
        )
    if found := _find_one(
        connection,
        f"SELECT label, count(*) FROM {_LABELS} GROUP BY label HAVING count(*) > 1 ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"{found[0]!r} is on {found[1]} rows")
    if found := _find_one(
        connection,
        f"SELECT label FROM {_AXIS} ANTI JOIN {_LABELS} USING (label) ORDER BY position",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"no row holds the timestep {found[0]!r}")


def _find_one(connection: DuckDBPyConnection, query: str) -> tuple[object, ...] | None:
    return connection.execute(f"{query} LIMIT 1").fetchone()


def _create_columns(
    connection: DuckDBPyConnection, source: SeriesParquetFile, columns: Sequence[_Column]
) -> None:
    connection.execute(
        f"CREATE OR REPLACE TABLE {_COLUMNS} (column_name VARCHAR, position INTEGER, "
        "header VARCHAR, url_token VARCHAR, attribute VARCHAR, component_name VARCHAR)"
    )
    connection.executemany(
        f"INSERT INTO {_COLUMNS} VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                column.sql_name,
                column.position,
                column.header,
                source.url_token,
                source.attribute,
                column.component_name,
            )
            for column in columns
        ],
    )


def _write_batch(table: SeriesChangeTable, file: _ParquetFile, columns: Sequence[_Column]) -> None:
    """Each column of the batch as one series, read from the file again, so the ordered
    aggregate holds one batch of values."""
    connection = table.connection
    names = ", ".join(column.sql_name for column in columns)
    with _translate_read_errors(file):
        connection.execute(
            f"""
            CREATE OR REPLACE TABLE {_BATCH} AS
            WITH cells AS (
                SELECT label, column_name, cell
                FROM {file.build_read(columns)}
                UNPIVOT INCLUDE NULLS (cell FOR column_name IN ({names}))
            )
            SELECT columns.position, columns.header, columns.url_token, columns.attribute,
                   columns.component_name,
                   bool_or(cells.cell IS NOT NULL) AS holds_values,
                   bool_or(axis.position IS NULL AND cells.cell IS NOT NULL)
                       AS holds_unlabelled_values,
                   list(cells.cell ORDER BY axis.position) FILTER (axis.position IS NOT NULL)
                       AS numbers
            FROM cells
            JOIN {_COLUMNS} AS columns USING (column_name)
            LEFT JOIN {_AXIS} AS axis USING (label)
            GROUP BY ALL
            """
        )
    _validate_batch(connection, file.path)
    table.write_rows(
        "SELECT url_token, attribute, component_name, numbers, CAST(NULL AS JSON[]) AS value "
        f"FROM {_BATCH} WHERE holds_values"
    )


def _validate_batch(connection: DuckDBPyConnection, path: Path) -> None:
    if _find_one(connection, f"SELECT 1 FROM {_BATCH} WHERE holds_unlabelled_values"):
        raise SeriesFileTimestepsMismatchError(path, "a row holds values but no timestep label")
    if found := _find_one(
        connection,
        f"SELECT position FROM {_BATCH} WHERE holds_values AND component_name IS NULL "
        "ORDER BY position",
    ):
        raise SeriesFileComponentNotFoundError(
            path, f"column {int(str(found[0])) + 1} holds values but no header"
        )
    if found := _find_one(
        connection,
        f"SELECT batch.position, batch.header, axis.label FROM {_BATCH} AS batch "
        f"JOIN {_AXIS} AS axis ON axis.position = list_position(batch.numbers, NULL) - 1 "
        "WHERE batch.holds_values ORDER BY batch.position",
    ):
        position, header, label = found
        column = _Column(int(str(position)), str(header), None)
        raise SeriesFileNotANumberError(
            path, f"the cell at timestep {label!r} in {column.location} holds no number"
        )
