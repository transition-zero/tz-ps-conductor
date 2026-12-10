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
            write_columns(table, self, file, columns)


@dataclass(frozen=True)
class _ParquetFile:
    path: Path
    copy: Path
    has_empty_label: bool = False
    """A NULL label is padding and ``""`` a label like any other."""

    def build_read(self, columns: Sequence[Column]) -> str:
        """The label, then ``columns`` as DOUBLE, each selected by its position because
        DuckDB renames a column whose name repeats another's but for case."""
        kept = "".join(
            f", CAST(#{column.position + 1} AS DOUBLE) AS {column.sql_name}" for column in columns
        )
        return f"(SELECT #1 AS label{kept} FROM {_build_read_parquet(self.copy)})"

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
    """The names are the file's own, which DuckDB's ``DESCRIBE`` is not for a repeat
    apart from case. A nested column adds rows to the schema, and the file is then
    refused for it, whatever it is named."""
    with file.locate_unreadable():
        described = connection.execute(
            f"DESCRIBE SELECT * FROM {_build_read_parquet(file.copy)}"
        ).fetchall()
        raw = connection.execute(
            "SELECT name, precision, scale FROM "
            f"parquet_schema({encode_literal(file.copy.as_posix())}) OFFSET 1"
        ).fetchall()
    if not described:
        raise UnreadableSeriesFileError(file.path, "it holds no columns")
    if len(raw) != len(described):
        return [_Field(str(row[0]), str(row[1])) for row in described]
    return [
        _Field(str(name), str(row[1]), _to_int(precision), _to_int(scale))
        for (name, precision, scale), row in zip(raw, described, strict=True)
    ]


def _to_int(value: object) -> int | None:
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
