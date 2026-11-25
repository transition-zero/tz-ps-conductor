"""A version's run values: one parquet file in ``RUN_VALUES_COLUMNS``, which the file-backed
warehouses keep beside the version's series and copy across without reading, or the
directory git keeps them in, one folder of parquet for each ``(kind, name)`` and the index
file beside them. Every read here takes either."""

from __future__ import annotations

import json
import shutil
from collections.abc import Collection, Iterable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any, TypeIs

from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    COMPUTED_MEASURES_KEY,
    FAILED_MEASURES_KEY,
    RUN_VALUES_COLUMNS,
    Framework,
    MeasureFailure,
    RunValueGroup,
    RunValueKind,
    RunValueName,
    RunValuesQuery,
    RunValueTable,
)
from tz_ps_ports import ObjectNotFoundError, StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    _PARTITION_FLUSH_ROWS,
    _open_connection,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

RUN_VALUES_FILE = "run_values.parquet"

RUN_VALUES_DIRECTORY = "run_values"

RUN_VALUES_INDEX_FILE = "index.json"
"""In a directory of run values: under ``partitions``, each ``[kind, name, folder]``; and
what a file holds in its key-value metadata, the measures computed and those failed, under
the same keys."""

_PARTITIONS = "partitions"

# A folder is named for a hash of its pair, not the pair itself: a constraint's name can be
# longer than a folder name may be, and DuckDB reads `__HIVE_DEFAULT_PARTITION__` as NULL.
_FOLDER = "md5(kind || '/' || name)"

_FOLDER_COLUMN = "pair"


_COMPONENTS = "components"

_RUN_VALUE_TYPES = {
    "kind": "VARCHAR",
    "name": "VARCHAR",
    "component_type": "VARCHAR",
    "component_name": "VARCHAR",
    "bus": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
}
"""As a solver writes them, for a file recording only failures."""

_IDENTITY_FIELDS = {COMPONENT_TYPE_KEY: ("component_type",), COMPONENT_KEY: ("name",)}

_BUS = "bus"


def copy_run_values(source: StoredObject | Path | None, destination: Path) -> bool:
    """Whether ``source`` held run values, which are then at ``destination``. A handover
    written before run values existed holds no such object, and that is not a fault."""
    if source is None:
        return False
    if isinstance(source, Path):
        if not source.is_file():
            return False
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        return True
    try:
        stream = source.open_for_read()
    except ObjectNotFoundError:
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    with stream, destination.open("wb") as written:
        shutil.copyfileobj(stream, written)
    return True


def read_run_value_names(path: Path | None, limits: DuckdbLimits) -> list[RunValueName]:
    """A measure the file names as computed is listed even when it holds no rows. A
    directory's names are in its index, so none of its partitions need be there."""
    if not _is_held(path):
        return []
    with _open_connection(limits) as connection:
        if path.is_dir():
            rows = [(kind, name) for kind, name, _ in _read_index(path)[_PARTITIONS]]
        else:
            rows = connection.execute(
                f"SELECT DISTINCT kind, name FROM {_build_held_source(connection, path)}"
            ).fetchall()
        computed = _read_computed_measures(connection, path)
    names = {RunValueName(RunValueKind(kind), str(name)) for kind, name in rows}
    names.update(RunValueName(RunValueKind.MEASURE, name) for name in computed)
    return sorted(names)


def write_merged_run_values(
    held: Path | None, incoming: StoredObject, destination: Path, limits: DuckdbLimits
) -> None:
    """Writes ``held``'s rows and ``incoming``'s to ``destination``, leaving out each of
    ``incoming``'s measures that ``held`` already computed, so a held measure keeps its
    values. ``destination`` names every measure either computed."""
    scratch = destination.with_name(f"{destination.name}.incoming")
    try:
        with incoming.open_for_read() as stream, scratch.open("wb") as written:
            shutil.copyfileobj(stream, written)
        with _open_connection(limits) as connection:
            _write_merged_file(connection, held, scratch, destination)
    finally:
        scratch.unlink(missing_ok=True)


def _write_merged_file(
    connection: duckdb.DuckDBPyConnection, held: Path | None, incoming: Path, destination: Path
) -> None:
    incoming_source = _build_held_source(connection, incoming)
    if not _is_held(held):
        kept_measures: set[str] = set()
        failures: dict[str, MeasureFailure] = {}
        query = f"SELECT * FROM {incoming_source}"
        parameters: list[Any] = []
    else:
        held_source = _build_held_source(connection, held)
        kept_measures = _read_held_measures(connection, held)
        failures = _read_failures(connection, held)
        query = (
            f"SELECT * FROM {held_source} UNION ALL BY NAME SELECT * FROM {incoming_source} "
            "WHERE NOT (kind = ? AND list_contains(?, name))"
        )
        parameters = [RunValueKind.MEASURE.value, sorted(kept_measures)]
    computed = kept_measures | _read_computed_measures(connection, incoming)
    _copy_with_metadata(connection, query, parameters, destination, computed, failures)


def write_measure_failures(
    held: Path | None, failures: Iterable[MeasureFailure], destination: Path, limits: DuckdbLimits
) -> None:
    """Writes ``held``'s rows to ``destination`` with ``failures`` recorded, each in place
    of one recorded before for its measure."""
    with _open_connection(limits) as connection:
        if not _is_held(held):
            computed: set[str] = set()
            recorded: dict[str, MeasureFailure] = {}
            query = f"{_build_empty_projection()} WHERE false"
        else:
            computed = _read_held_measures(connection, held)
            recorded = _read_failures(connection, held)
            query = f"SELECT * FROM {_build_held_source(connection, held)}"
        recorded.update((failure.measure, failure) for failure in failures)
        _copy_with_metadata(connection, query, [], destination, computed, recorded)


def read_measure_failures(path: Path | None, limits: DuckdbLimits) -> list[MeasureFailure]:
    if not _is_held(path):
        return []
    with _open_connection(limits) as connection:
        failures = _read_failures(connection, path)
    return [failures[measure] for measure in sorted(failures)]


def _copy_with_metadata(
    connection: duckdb.DuckDBPyConnection,
    query: str,
    parameters: list[Any],
    destination: Path,
    computed: set[str],
    failures: Mapping[str, MeasureFailure],
) -> None:
    """A measure computed is no longer failed, so its failure is dropped."""
    columns = ", ".join(RUN_VALUES_COLUMNS)
    failed = {
        measure: {"reason": failure.reason, "application_version": failure.application_version}
        for measure, failure in sorted(failures.items())
        if measure not in computed
    }
    metadata = (
        f"{COMPUTED_MEASURES_KEY}: {encode_sql_literal(','.join(sorted(computed)))}, "
        f"{FAILED_MEASURES_KEY}: {encode_sql_literal(json.dumps(failed))}"
    )
    connection.execute(
        f"COPY (SELECT {columns} FROM ({query})) TO {encode_sql_literal(destination.as_posix())} "
        f"(FORMAT PARQUET, KV_METADATA {{{metadata}}})",
        parameters,
    )


def _read_held_measures(connection: duckdb.DuckDBPyConnection, path: Path) -> set[str]:
    return _read_computed_measures(connection, path) | {
        str(row[0])
        for row in connection.execute(
            f"SELECT DISTINCT name FROM {_build_held_source(connection, path)} WHERE kind = ?",
            [RunValueKind.MEASURE.value],
        ).fetchall()
    }


def _read_metadata(connection: duckdb.DuckDBPyConnection, path: Path, key: str) -> list[str]:
    if path.is_dir():
        held = _read_index(path)
        return [str(held[key])] if key in held else []
    rows = connection.execute(
        "SELECT decode(value) FROM parquet_kv_metadata(?) WHERE decode(key) = ?",
        [path.as_posix(), key],
    ).fetchall()
    return [str(row[0]) for row in rows]


def _read_computed_measures(connection: duckdb.DuckDBPyConnection, path: Path) -> set[str]:
    return {
        name
        for value in _read_metadata(connection, path, COMPUTED_MEASURES_KEY)
        for name in value.split(",")
        if name
    }


def _read_failures(connection: duckdb.DuckDBPyConnection, path: Path) -> dict[str, MeasureFailure]:
    return {
        measure: MeasureFailure(measure, str(held["reason"]), str(held["application_version"]))
        for value in _read_metadata(connection, path, FAILED_MEASURES_KEY)
        for measure, held in json.loads(value).items()
    }


def read_run_value_table(
    path: Path | None, document: Mapping[str, Any], query: RunValuesQuery, limits: DuckdbLimits
) -> RunValueTable:
    """The query answered off one version's run values file and its stored document, from
    which a component's grouping and filter values are read."""
    framework_name = str(document.get("framework_name") or "")
    timesteps = tuple(str(label) for label in document.get("timesteps") or ())
    groups: tuple[RunValueGroup, ...] = ()
    if _is_held(path):
        groups = _read_groups(path, document, query, limits)
    return RunValueTable(framework_name, timesteps, groups)


def _read_groups(
    path: Path, document: Mapping[str, Any], query: RunValuesQuery, limits: DuckdbLimits
) -> tuple[RunValueGroup, ...]:
    keys = list(dict.fromkeys([*query.group_by, *query.filters]))
    columns = {key: f"key_{position}" for position, key in enumerate(keys)}
    timestep_count = len(document.get("timesteps") or ())
    with _open_connection(limits) as connection:
        _create_component_table(connection, document, keys, columns)
        source = _build_held_source(connection, path)
        statement, parameters = _build_group_query(source, query, columns, timestep_count)
        rows = connection.execute(statement, parameters).fetchall()
    return tuple(
        RunValueGroup(
            name=str(row[0]),
            group=tuple(None if value is None else str(value) for value in row[1:-2]),
            total=float(row[-2]),
            values=None
            if row[-1] is None
            else tuple(None if value is None else float(value) for value in row[-1]),
        )
        for row in rows
    )


def _create_component_table(
    connection: duckdb.DuckDBPyConnection,
    document: Mapping[str, Any],
    keys: list[str],
    columns: Mapping[str, str],
) -> None:
    """One row per component, holding the text of each key the query names. The identity
    keys read the component's own type and name, and another key the fields the network's
    framework names for it, or else the field of its own name."""
    declared = ["component_type", "component_name", *(columns[key] for key in keys)]
    fields = {**_read_measure_keys(str(document.get("framework_name") or "")), **_IDENTITY_FIELDS}
    rows = [
        (
            str(component.get("component_type")),
            str(component.get("name")),
            *(_read_key_text(component, fields.get(key, (key,))) for key in keys),
        )
        for component in document.get("components") or ()
    ]
    connection.execute(
        f"CREATE TABLE {_COMPONENTS} AS SELECT "
        + ", ".join(f"unnest(?::VARCHAR[]) AS {column}" for column in declared),
        [[row[position] for row in rows] for position in range(len(declared))],
    )


def _read_measure_keys(framework_name: str) -> Mapping[str, tuple[str, ...]]:
    if not Framework.is_registered(framework_name):
        return {}
    return Framework.get(framework_name).measure_keys


def _read_key_text(component: Mapping[str, Any], fields: tuple[str, ...]) -> str | None:
    held = next((component[field] for field in fields if field in component), None)
    if isinstance(held, bool) or not isinstance(held, (str, int, float)):
        return None
    return str(held)


def _is_held(path: Path | None) -> TypeIs[Path]:
    return path is not None and path.exists()


def _build_held_source(connection: duckdb.DuckDBPyConnection, path: Path) -> str:
    """A file solved before rows carried a bus reads as if each row's bus were NULL."""
    if path.is_dir():
        return _build_partitioned_source(path)
    literal = encode_sql_literal(path.as_posix())
    (held,) = connection.execute(
        "SELECT count(*) FROM parquet_schema(?) WHERE name = ?", [path.as_posix(), _BUS]
    ).fetchone() or (0,)
    if held:
        return f"read_parquet({literal})"
    return f"(SELECT *, NULL::VARCHAR AS {_BUS} FROM read_parquet({literal}))"


def _read_key_column(key: str, columns: Mapping[str, str]) -> str:
    component_column = f"{_COMPONENTS}.{columns[key]}"
    if key == _BUS:
        return f"coalesce(held.{_BUS}, {component_column})"
    return component_column


def _build_group_query(
    source: str, query: RunValuesQuery, columns: Mapping[str, str], timestep_count: int
) -> tuple[str, list[Any]]:
    """Each component's rows are summed into its group per timestep, then each group's
    timesteps are gathered in order beside its total. A group that varies over time
    holds every timestep of the axis, with NULL where none of its components holds a row,
    so each value stays in its timestep's place."""
    grouped = [columns[key] for key in query.group_by]
    conditions = ["held.kind = ?"]
    parameters: list[Any] = [query.kind.value]
    if query.names:
        conditions.append("list_contains(?, held.name)")
        parameters.append(sorted(query.names))
    for key, kept in query.filters.items():
        conditions.append(f"list_contains(?, {_read_key_column(key, columns)})")
        parameters.append(sorted(kept))
    if not query.is_over_time:
        conditions.append("held.timestep_index IS NULL")
    selected = "".join(
        f", {_read_key_column(key, columns)} AS {columns[key]}" for key in query.group_by
    )
    group_columns = "".join(f", {column}" for column in grouped)
    over_time_columns = "".join(f", over_time.{column}" for column in grouped)
    same_group = "".join(
        f" AND summed.{column} IS NOT DISTINCT FROM over_time.{column}" for column in grouped
    )
    statement = (
        f"WITH joined AS (SELECT held.name, held.timestep_index, held.value{selected} "
        f"FROM {source} AS held "
        f"LEFT JOIN {_COMPONENTS} ON {_COMPONENTS}.component_type = held.component_type "
        f"AND {_COMPONENTS}.component_name = held.component_name "
        f"WHERE {' AND '.join(conditions)}), "
        f"summed AS (SELECT name{group_columns}, timestep_index, sum(value) AS value "
        f"FROM joined GROUP BY ALL), "
        f"over_time AS (SELECT DISTINCT name{group_columns} FROM summed "
        "WHERE timestep_index IS NOT NULL), "
        f"padded AS (SELECT name{group_columns}, timestep_index, value FROM summed "
        "WHERE timestep_index IS NULL "
        f"UNION ALL SELECT over_time.name{over_time_columns}, axis.timestep_index, summed.value "
        f"FROM over_time CROSS JOIN range({int(timestep_count)}) AS axis(timestep_index) "
        "LEFT JOIN summed ON summed.timestep_index = axis.timestep_index "
        f"AND summed.name = over_time.name{same_group}) "
        f"SELECT name{group_columns}, "
        "sum(value) FILTER (WHERE timestep_index IS NULL) AS total, "
        "list(value ORDER BY timestep_index) FILTER (WHERE timestep_index IS NOT NULL) "
        f"FROM padded GROUP BY ALL "
        f"ORDER BY name{''.join(f', {column} NULLS FIRST' for column in grouped)}"
    )
    return statement, parameters


def _build_partitioned_source(directory: Path) -> str:
    """Each partition was written from a source that carries a bus."""
    files = sorted(directory.rglob("*.parquet"))
    if not files:
        return f"({_build_empty_projection()} WHERE false)"
    listed = ", ".join(encode_sql_literal(file.as_posix()) for file in files)
    return f"read_parquet([{listed}], hive_partitioning = false)"


def _read_index(directory: Path) -> dict[str, Any]:
    index = directory / RUN_VALUES_INDEX_FILE
    return json.loads(index.read_text("utf-8")) if index.is_file() else {_PARTITIONS: []}


def find_run_value_folders(directory: Path, wanted: Collection[tuple[str, str]]) -> set[str]:
    """The folders under ``directory`` that hold the pairs of ``wanted``, read from its
    index alone."""
    return {
        folder
        for kind, name, folder in _read_index(directory)[_PARTITIONS]
        if (kind, name) in wanted
    }


def _build_empty_projection() -> str:
    return "SELECT " + ", ".join(
        f"NULL::{_RUN_VALUE_TYPES[name]} AS {name}" for name in RUN_VALUES_COLUMNS
    )


def write_run_value_partitions(held: Path, directory: Path, limits: DuckdbLimits) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    with _open_connection(limits) as connection:
        index: dict[str, Any] = {
            key: value
            for key in (COMPUTED_MEASURES_KEY, FAILED_MEASURES_KEY)
            for value in _read_metadata(connection, held, key)
        }
        source = _build_held_source(connection, held)
        index[_PARTITIONS] = [
            [kind, name, f"{_FOLDER_COLUMN}={folder}"]
            for kind, name, folder in connection.execute(
                f"SELECT DISTINCT kind, name, {_FOLDER} FROM {source} ORDER BY kind, name"
            ).fetchall()
        ]
        connection.execute(f"SET partitioned_write_flush_threshold = {_PARTITION_FLUSH_ROWS}")
        connection.execute(
            f"COPY (SELECT {', '.join(RUN_VALUES_COLUMNS)}, {_FOLDER} AS {_FOLDER_COLUMN} "
            f"FROM {source}) TO {encode_sql_literal(directory.as_posix())} "
            f"(FORMAT PARQUET, PARTITION_BY ({_FOLDER_COLUMN}), OVERWRITE_OR_IGNORE)"
        )
    (directory / RUN_VALUES_INDEX_FILE).write_text(json.dumps(index), "utf-8")
