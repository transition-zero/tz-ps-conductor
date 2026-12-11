from __future__ import annotations

from collections.abc import Collection, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any, override

from tz_ps_conductor.errors import (
    SeriesFileNotANumberError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_file_columns import (
    Column,
    copy_file,
    encode_literal,
    list_named_columns,
    locate_unreadable_file,
    write_columns,
)
from tz_ps_conductor.series_patch import SeriesChangeTable, SeriesSource

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

_COPY = "series.parquet"

_MOST_PRECISE_DECIMAL = 38
"""DuckDB's own limit. A column declared past it is read as a DOUBLE of the wrong number."""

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
        with TemporaryDirectory(dir=table.scratch) as folder:
            copy = copy_file(self.path, Path(folder) / _COPY)
            file = _ParquetFile(self.path, copy)
            fields = _read_fields(table.connection, file)
            _validate_label_field(file, fields[0])
            columns = list_named_columns(
                self.path, [field.name for field in fields], frozenset(self.component_names)
            )
            _validate_numeric_fields(file, fields, columns)
            as_text = frozenset(
                position
                for position, field in enumerate(fields)
                if field.type == "FLOAT" or field.type.startswith("DECIMAL(")
            )
            write_columns(table, self, replace(file, as_text=as_text), columns)


@dataclass(frozen=True)
class _ParquetFile:
    path: Path
    copy: Path
    has_empty_label: bool = False
    """A NULL label is padding and ``""`` a label like any other."""

    as_text: frozenset[int] = frozenset()
    """The positions of the FLOAT and DECIMAL columns, which are read through their text:
    a CSV of the same frame holds the shortest text that reads back as the number, and a
    direct cast writes ``0.1`` held as a FLOAT as ``0.10000000149011612``."""

    def build_read(self, columns: Sequence[Column]) -> str:
        """The label, then ``columns`` as DOUBLE, each selected by its position."""
        kept = "".join(
            f", CAST({self._build_cell(column)} AS DOUBLE) AS {column.sql_name}"
            for column in columns
        )
        return f"(SELECT #1 AS label{kept} FROM {_build_read_parquet(self.copy)})"

    def _build_cell(self, column: Column) -> str:
        cell = f"#{column.position + 1}"
        return f"CAST({cell} AS VARCHAR)" if column.position in self.as_text else cell

    def build_blank_label(self, label: str) -> str:
        return f"{label} IS NULL"

    def build_cell(self, cell: str) -> str:
        return cell

    def build_number(self, text: str) -> str:
        return text

    def locate_unreadable(self) -> AbstractContextManager[None]:
        return locate_unreadable_file(self.path, self.copy, "Parquet")


@dataclass(frozen=True)
class _Field:
    name: str
    type: str
    precision: int | None = None
    scale: int | None = None


def _build_read_parquet(copy: Path) -> str:
    """Not read as a partition of the folder it lies in, whose name DuckDB would take for a
    column."""
    return f"read_parquet({encode_literal(copy.as_posix())}, hive_partitioning = false)"


def _read_fields(connection: DuckDBPyConnection, file: _ParquetFile) -> list[_Field]:
    """The names are the file's own, which DuckDB's are not for a repeat apart from case,
    and a nested column is one field, as it is to DuckDB.

    The types are the columns of an empty read, not the rows of ``DESCRIBE``: a connection
    that does not preserve insertion order returns those in any order. The schema is read
    with it kept, because the file's order is that of the rows."""
    with file.locate_unreadable():
        described = connection.execute(
            f"SELECT * FROM {_build_read_parquet(file.copy)} LIMIT 0"
        ).description
        schema = _read_schema_in_file_order(connection, file)
    if not described:
        raise UnreadableSeriesFileError(file.path, "it holds no columns")
    top_level = _list_top_level(schema)
    if len(top_level) != len(described):
        raise UnreadableSeriesFileError(file.path, "its schema cannot be read")
    return [
        _Field(str(name), str(row[1]), _parse_optional_int(precision), _parse_optional_int(scale))
        for (name, _, precision, scale), row in zip(top_level, described, strict=True)
    ]


def _read_schema_in_file_order(
    connection: DuckDBPyConnection, file: _ParquetFile
) -> list[tuple[Any, ...]]:
    """The rows of ``parquet_schema`` less the root, which is the first, read with insertion
    order kept and the connection's setting restored after."""
    found = connection.execute("SELECT current_setting('preserve_insertion_order')").fetchone()
    was = bool(found[0]) if found else True
    connection.execute("SET preserve_insertion_order = true")
    try:
        return connection.execute(
            "SELECT name, num_children, precision, scale FROM "
            f"parquet_schema({encode_literal(file.copy.as_posix())}) OFFSET 1"
        ).fetchall()
    finally:
        connection.execute(f"SET preserve_insertion_order = {str(was).lower()}")


def _list_top_level(schema: Sequence[tuple[Any, ...]]) -> list[tuple[Any, ...]]:
    """The schema's rows less each nested field's descendants."""
    fields: list[tuple[Any, ...]] = []
    index = 0
    while index < len(schema):
        fields.append(schema[index])
        index = _find_end_of_field(schema, index)
    return fields


def _find_end_of_field(schema: Sequence[tuple[Any, ...]], index: int) -> int:
    end = index + 1
    for _ in range(int(schema[index][1] or 0)):
        end = _find_end_of_field(schema, end)
    return end


def _parse_optional_int(value: object) -> int | None:
    return None if value is None else int(str(value))


def _validate_label_field(file: _ParquetFile, field: _Field) -> None:
    if field.type != "VARCHAR":
        raise SeriesFileTimestepsMismatchError(
            file.path, f"column 1 ({field.name!r}) holds {field.type} values, not timestep labels"
        )


def _validate_numeric_fields(
    file: _ParquetFile, fields: Sequence[_Field], columns: Sequence[Column]
) -> None:
    for field, column in zip(fields[1:], columns, strict=True):
        if field.precision is not None and field.precision > _MOST_PRECISE_DECIMAL:
            raise SeriesFileNotANumberError(
                file.path,
                f"{column.location} holds DECIMAL({field.precision}, {field.scale}) values, "
                f"past the precision of {_MOST_PRECISE_DECIMAL} that is read",
            )
        if field.type not in _NUMERIC_TYPES and not field.type.startswith("DECIMAL("):
            raise SeriesFileNotANumberError(
                file.path, f"{column.location} holds {field.type} values, not numbers"
            )
