from __future__ import annotations

import shutil
from collections.abc import Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

from tz_ps_conductor.errors import (
    SeriesFileComponentNotFoundError,
    SeriesFileNotANumberError,
    SeriesFileRepeatedComponentError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_patch import SeriesChangeTable

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

BYTES_PER_STAGED_VALUE = 512
"""What one value costs the statement that gathers a batch of columns into series, with
headroom over what it was measured at.

``list(... ORDER BY ...)`` holds every value of every group and does not spill, so the
columns are gathered a batch at a time. Measured on DuckDB 1.5.6 with 14 threads, the
smallest figure that finished was 256 under 128 MiB, on a file of 240 columns, and 160
under 1 GiB, on a file of 1,142 columns: the CSV reader's own blocks cost more of a small
limit.
"""

BYTES_PER_STAGED_COLUMN = 2 * 1024 * 1024
"""What one column costs that statement whatever its length, with headroom over what it
was measured at: DuckDB works on blocks of 2,048 rows, and gives each group of the ordered
aggregate its own. Measured on DuckDB 1.5.6 with 14 threads on a file of 24 rows, a batch
of 112 columns failed under 128 MiB (1.1 MiB a column) and one of 1,142 under 1 GiB.
"""

_UNIT_START = " ["

_LABELS = "series_file_labels"

_AXIS = "series_file_axis"

_COLUMNS = "series_file_columns"

_BATCH = "series_file_batch"

_TABLES = (_LABELS, _AXIS, _COLUMNS, _BATCH)


@dataclass(frozen=True)
class Column:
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


class SeriesFileSource(Protocol):
    @property
    def url_token(self) -> str: ...

    @property
    def attribute(self) -> str: ...

    @property
    def timesteps(self) -> Sequence[str]: ...


class SeriesFile(Protocol):
    """A file read as a column of timestep labels, then a column for each component.

    ``build_read`` answers a subquery of ``label`` (VARCHAR) and the cell of each column
    given, under its ``sql_name``, every cell of one type. ``build_blank_label`` is true of
    a label that is none, which is padding unless ``has_empty_label``. ``build_cell`` is
    the value a cell of that read holds, NULL for a blank one, and ``build_number`` is a
    DOUBLE, or NULL where that value is not a number.
    """

    @property
    def path(self) -> Path:
        """The caller's file, which a refusal names."""
        ...

    @property
    def has_empty_label(self) -> bool:
        """Whether a blank label that holds a value is the timestep ``""``."""
        ...

    def build_read(self, columns: Sequence[Column]) -> str: ...

    def build_blank_label(self, label: str) -> str: ...

    def build_cell(self, cell: str) -> str: ...

    def build_number(self, text: str) -> str: ...

    def locate_unreadable(self) -> AbstractContextManager[None]: ...


def copy_file(path: Path, copy: Path) -> Path:
    try:
        shutil.copyfile(path, copy)
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    return copy


@contextmanager
def locate_unreadable_file(path: Path, copy: Path, kind: str) -> Iterator[None]:
    """Re-raises DuckDB's refusal of a read of the file's ``copy`` against the caller's
    file, whose name replaces the copy's in the reason."""
    import duckdb

    try:
        yield
    except duckdb.OutOfMemoryException as exhausted:
        reason = build_reason(exhausted).replace(copy.as_posix(), path.name)
        raise UnreadableSeriesFileError(
            path, f"it cannot be read within the memory limit: {reason}"
        ) from None
    except duckdb.Error as malformed:
        # DuckDB raises a corrupt Parquet's Thrift errors as the base class, so the
        # subclasses that mean something else, such as a full disk, are left out.
        if not isinstance(
            malformed, duckdb.InvalidInputException | duckdb.ConversionException
        ) and (type(malformed) is not duckdb.Error):
            raise
        reason = build_reason(malformed).replace(copy.as_posix(), path.name)
        raise UnreadableSeriesFileError(path, f"it cannot be read as {kind}: {reason}") from None


def build_reason(error: Exception) -> str:
    """DuckDB's line number and its reason: the last line before the fixes it suggests,
    the statement it quotes, or the indented options it read with, which name the file's
    path. The line it quotes comes first and may run over several lines, with a blank one
    among them."""
    lines = str(error).splitlines()
    where = lines[0].split("Error: ", 1)[-1] if lines else ""
    reason = ""
    for line in lines[1:]:
        if line.startswith(("Possible", "LINE ", "  ")):
            break
        reason = line.strip() or reason
    return f"{where}: {reason}" if reason else where


def find_component_name(header: str, component_names: frozenset[str]) -> str | None:
    """The header whole, or else the header less a final `` [unit]``, as the UI's export
    writes one after the name."""
    if header in component_names:
        return header
    start = header.rfind(_UNIT_START)
    if start >= 0 and header.endswith("]") and header[:start] in component_names:
        return header[:start]
    return None


def list_named_columns(
    path: Path, headers: Sequence[str], component_names: frozenset[str]
) -> list[Column]:
    """Every column after the labels, each named by its position in the file, never by its
    header: DuckDB matches a column name without regard to case."""
    columns: list[Column] = []
    first_position_of: dict[str, int] = {}
    for position, text in enumerate(headers[1:], start=1):
        if not text.strip():
            columns.append(Column(position, text, None))
            continue
        component_name = find_component_name(text, component_names)
        column = Column(position, text, component_name)
        if component_name is None:
            raise SeriesFileComponentNotFoundError(path, f"{column.location} names no component")
        if (first := first_position_of.get(component_name)) is not None:
            raise SeriesFileRepeatedComponentError(
                path, f"columns {first + 1} and {position + 1} both name {component_name!r}"
            )
        first_position_of[component_name] = position
        columns.append(column)
    return columns


def build_blank(text: str) -> str:
    return f"coalesce({text}, '') = ''"


def encode_literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def write_columns(
    table: SeriesChangeTable,
    source: SeriesFileSource,
    file: SeriesFile,
    columns: Sequence[Column],
) -> None:
    """Write each of ``columns`` as the series of its component, a batch of columns at a
    time, each read from the file again."""
    connection = table.connection
    length = len(source.timesteps)
    try:
        _create_axis(connection, source.timesteps)
        _create_labels(connection, file)
        _validate_labels(connection, file, columns)
        if columns:
            _create_columns(connection, source, columns)
        column_bytes = length * BYTES_PER_STAGED_VALUE + BYTES_PER_STAGED_COLUMN
        batch_columns = max(1, table.limits.memory_limit_bytes // column_bytes)
        for start in range(0, len(columns), batch_columns):
            _write_batch(table, file, columns[start : start + batch_columns], length)
    finally:
        for name in _TABLES:
            connection.execute(f"DROP TABLE IF EXISTS {name}")


def _create_axis(connection: DuckDBPyConnection, timesteps: Sequence[str]) -> None:
    connection.execute(
        f"CREATE OR REPLACE TABLE {_AXIS} AS SELECT unnest($1) AS label, "
        "generate_subscripts($1, 1) - 1 AS position",
        [list(timesteps)],
    )


def _create_labels(connection: DuckDBPyConnection, file: SeriesFile) -> None:
    """Every label, a blank one as NULL. A row with a blank label may only be blank, which
    each batch checks for its own columns, unless the axis holds ``""``."""
    with file.locate_unreadable():
        connection.execute(
            f"CREATE OR REPLACE TABLE {_LABELS} AS "
            f"SELECT CASE WHEN NOT {file.build_blank_label('label')} THEN label END AS label "
            f"FROM {file.build_read(())}"
        )


def _validate_labels(
    connection: DuckDBPyConnection, file: SeriesFile, columns: Sequence[Column]
) -> None:
    """A label is the timestep it names exactly, once."""
    path = file.path
    if found := _find_one(
        connection,
        f"SELECT label FROM {_LABELS} ANTI JOIN {_AXIS} USING (label) "
        "WHERE label IS NOT NULL ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(
            path, f"{found[0]!r} is not a timestep of this network"
        )
    if found := _find_one(
        connection,
        f"SELECT label, count(*) FROM {_LABELS} WHERE label IS NOT NULL GROUP BY label "
        "HAVING count(*) > 1 ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"{found[0]!r} is on {found[1]} rows")
    unmatched = "WHERE label <> '' " if file.has_empty_label else ""
    if found := _find_one(
        connection,
        f"SELECT label FROM {_AXIS} ANTI JOIN {_LABELS} USING (label) {unmatched}ORDER BY position",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"no row holds the timestep {found[0]!r}")
    if file.has_empty_label:
        _validate_empty_label(connection, file, columns)


def _validate_empty_label(
    connection: DuckDBPyConnection, file: SeriesFile, columns: Sequence[Column]
) -> None:
    """A row with a blank label is the timestep ``""`` when it holds a value, and padding
    when it does not, so this reads every column at once. A file whose only rows with a
    blank label are padding leaves each column's ``""`` cell blank, which a batch refuses
    for a column that holds values elsewhere."""
    count = 0
    if columns:
        with file.locate_unreadable():
            found = connection.execute(
                f"SELECT count(*) FROM {file.build_read(columns)} WHERE label = ''"
            ).fetchone()
        count = int(str(found[0])) if found else 0
    if count == 0 and not _find_one(connection, f"SELECT 1 FROM {_LABELS} WHERE label IS NULL"):
        raise SeriesFileTimestepsMismatchError(file.path, "no row holds the timestep ''")
    if count > 1:
        raise SeriesFileTimestepsMismatchError(file.path, f"'' is on {count} rows")


def _find_one(connection: DuckDBPyConnection, query: str) -> tuple[object, ...] | None:
    return connection.execute(f"{query} LIMIT 1").fetchone()


def _create_columns(
    connection: DuckDBPyConnection, source: SeriesFileSource, columns: Sequence[Column]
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


def _write_batch(
    table: SeriesChangeTable, file: SeriesFile, columns: Sequence[Column], length: int
) -> None:
    """Each column of the batch as one series, read from the file again, so the ordered
    aggregate holds one batch of values. The labels are checked first, so a row the axis
    does not hold is a row with a blank label."""
    connection = table.connection
    names = ", ".join(column.sql_name for column in columns)
    number = file.build_number("cells.text")
    with file.locate_unreadable():
        connection.execute(
            f"""
            CREATE OR REPLACE TABLE {_BATCH} AS
            WITH cells AS (
                SELECT label, column_name, {file.build_cell("cell")} AS text
                FROM {file.build_read(columns)}
                UNPIVOT INCLUDE NULLS (cell FOR column_name IN ({names}))
            )
            SELECT columns.position, columns.header, columns.url_token, columns.attribute,
                   columns.component_name,
                   bool_or(cells.text IS NOT NULL) AS holds_values,
                   bool_or(axis.position IS NULL AND cells.text IS NOT NULL)
                       AS holds_unlabelled_values,
                   list({number} ORDER BY axis.position) FILTER (axis.position IS NOT NULL)
                       AS numbers,
                   arg_min(axis.label, axis.position) FILTER ({number} IS NULL)
                       AS first_blank_label
            FROM cells
            JOIN {_COLUMNS} AS columns USING (column_name)
            LEFT JOIN {_AXIS} AS axis USING (label)
            GROUP BY ALL
            """
        )
    _validate_batch(connection, file.path, length)
    table.write_rows(
        "SELECT url_token, attribute, component_name, numbers, CAST(NULL AS JSON[]) AS value "
        f"FROM {_BATCH} WHERE holds_values"
    )


def _validate_batch(connection: DuckDBPyConnection, path: Path, length: int) -> None:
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
        f"SELECT position, header, first_blank_label FROM {_BATCH} "
        "WHERE holds_values AND first_blank_label IS NOT NULL ORDER BY position",
    ):
        position, header, label = found
        column = Column(int(str(position)), str(header), None)
        raise SeriesFileNotANumberError(
            path, f"the cell at timestep {label!r} in {column.location} holds no number"
        )
    if found := _find_one(
        connection,
        f"SELECT position, header FROM {_BATCH} WHERE holds_values AND len(numbers) < {length} "
        "ORDER BY position",
    ):
        position, header = found
        column = Column(int(str(position)), str(header), None)
        raise SeriesFileNotANumberError(
            path, f"the cell at timestep '' in {column.location} holds no number"
        )
