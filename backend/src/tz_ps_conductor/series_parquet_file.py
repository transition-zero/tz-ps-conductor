from __future__ import annotations

from collections.abc import Collection, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, override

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
            file = _ParquetFile(self.path, copy, "" in self.timesteps)
            fields = _read_fields(table.connection, file)
            _validate_label_field(file, fields[0])
            columns = list_named_columns(
                self.path, [field.name for field in fields], frozenset(self.component_names)
            )
            _validate_numeric_fields(file, fields, columns)
            write_columns(table, self, file, columns)


@dataclass(frozen=True)
class _ParquetFile:
    path: Path
    """The caller's file, which a refusal names."""

    copy: Path
    has_empty_label: bool

    def build_read(self, columns: Sequence[Column]) -> str:
        """The label, then ``columns`` as DOUBLE, each selected by its position because
        DuckDB renames a column whose name repeats another's but for case."""
        kept = "".join(
            f", CAST(#{column.position + 1} AS DOUBLE) AS {column.sql_name}" for column in columns
        )
        read = f"read_parquet({encode_literal(self.copy.as_posix())})"
        return f"(SELECT #1 AS label{kept} FROM {read})"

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


def _read_fields(connection: DuckDBPyConnection, file: _ParquetFile) -> list[_Field]:
    """The names are the file's own, which DuckDB's ``DESCRIBE`` is not for a repeat
    apart from case. A nested column adds rows to the schema, and the file is then
    refused for it, whatever it is named."""
    source = encode_literal(file.copy.as_posix())
    with file.locate_unreadable():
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


def _validate_numeric_fields(
    file: _ParquetFile, fields: Sequence[_Field], columns: Sequence[Column]
) -> None:
    for field, column in zip(fields[1:], columns, strict=True):
        if field.type not in _NUMERIC_TYPES and not field.type.startswith("DECIMAL("):
            raise SeriesFileNotANumberError(
                file.path, f"{column.location} holds {field.type} values, not numbers"
            )
