"""One new version (design section 6): its row, the rows it added and removed, and the
guard on the current version."""

from __future__ import annotations

import asyncio
from collections.abc import Iterable, Mapping, Sequence, Set
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, NamedTuple, Protocol

from sqlalchemy import Row, Table, insert, update
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_expressions import list_outstanding_figures
from tz_ps_models import (
    AuthoringStep,
    ComponentKey,
    CopiedFrom,
    NetworkKey,
    NetworkStatus,
    VersionId,
)

from tz_ps_datawarehouse.adapters.outbound.postgresql._array_series import (
    IncomingSeries,
    SeriesInVersion,
    build_series_in_version,
    get_transaction_driver,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    Lineage,
    VersionAt,
    build_child_lineage,
    build_rows_in_version_query,
    build_value_keys_in_version_query,
    build_values_in_version_without_series_query,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    NETWORK,
    VALUE,
    VALUE_REMOVAL,
    VERSION,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    SERIES,
    IncomingComponentsAndValues,
    StoredValue,
    ValueKey,
    build_document_without_series,
    is_output,
    parse_stored_value,
    serialize_stored_value,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.figure_metadata import build_figure_metadata


class HeldNetwork(NamedTuple):
    """A network row, read under the lock its caller holds."""

    network_id: int
    current_version_number: int


@dataclass(frozen=True)
class VersionFields:
    title: str
    description: str
    created_at: datetime
    status: NetworkStatus
    framework_name: str
    network_description: str
    metadata: Mapping[str, Any]
    timesteps: tuple[str, ...]
    constraints: tuple[Mapping[str, Any], ...]
    derived_values: tuple[Mapping[str, Any], ...]
    snapshot_weightings: Mapping[str, Sequence[float]] | None
    dimensions: Sequence[Mapping[str, Any]] | None
    requires: Sequence[str] | None
    authoring_run_id: str | None = None
    authoring_attempt_id: str | None = None
    restored_from: VersionId | None = None
    copied_from: CopiedFrom | None = None
    authoring_import_id: str | None = None
    authoring_step: AuthoringStep | None = None


class ValueCopy(Protocol):
    """Value rows a version adds by copying them inside the database."""

    @property
    def count(self) -> int: ...

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None: ...


@dataclass(frozen=True)
class Change:
    """Row ids name what the parent held; keys name what is new."""

    added_components: frozenset[ComponentKey] = frozenset()
    removed_components: tuple[int, ...] = ()
    added_values: Mapping[ValueKey, StoredValue] = field(default_factory=dict)
    removed_values: tuple[int, ...] = ()
    copied_values: ValueCopy | None = None

    @property
    def count(self) -> int:
        copied = 0 if self.copied_values is None else self.copied_values.count
        return (
            len(self.added_components)
            + len(self.removed_components)
            + len(self.added_values)
            + len(self.removed_values)
            + copied
        )


class VersionComponentsAndValues(NamedTuple):
    """Each series is named without its numbers, which ``list_unchanged_series`` compares."""

    components: dict[ComponentKey, int]
    values: dict[ValueKey, tuple[int, StoredValue]]
    series: dict[ValueKey, SeriesInVersion]


async def read_version_components_and_values(
    connection: AsyncConnection, lineage: Lineage
) -> VersionComponentsAndValues:
    components = (await connection.execute(build_rows_in_version_query(COMPONENTS, lineage))).all()
    values = (await connection.execute(build_values_in_version_without_series_query(lineage))).all()
    return VersionComponentsAndValues(
        {
            ComponentKey(name=row.name, component_type=row.component_type): row.row_id
            for row in components
        },
        {
            _build_value_key(row): (row.row_id, parse_stored_value(row))
            for row in values
            if row.value_kind != SERIES
        },
        {
            _build_value_key(row): build_series_in_version(row)
            for row in values
            if row.value_kind == SERIES
        },
    )


class ValueInVersion(NamedTuple):
    row_id: int
    is_output: bool
    is_series: bool


class VersionKeys(NamedTuple):
    """The rows in a version, named without any of their numbers."""

    components: dict[ComponentKey, int]
    values: dict[ValueKey, ValueInVersion]

    @property
    def outputs(self) -> tuple[int, ...]:
        return tuple(value.row_id for value in self.values.values() if value.is_output)

    @property
    def input_series(self) -> tuple[int, ...]:
        return tuple(
            value.row_id
            for value in self.values.values()
            if value.is_series and not value.is_output
        )

    def list_row_ids(self, keys: Iterable[ValueKey]) -> tuple[int, ...]:
        return tuple(self.values[key].row_id for key in keys if key in self.values)


async def read_version_keys(connection: AsyncConnection, lineage: Lineage) -> VersionKeys:
    components = (await connection.execute(build_rows_in_version_query(COMPONENTS, lineage))).all()
    values = (await connection.execute(build_value_keys_in_version_query(lineage))).all()
    return VersionKeys(
        {
            ComponentKey(name=row.name, component_type=row.component_type): row.row_id
            for row in components
        },
        {
            _build_value_key(row): ValueInVersion(
                row.row_id, row.is_output, row.value_kind == SERIES
            )
            for row in values
        },
    )


def _build_value_key(row: Row[Any]) -> ValueKey:
    return ValueKey(row.component_type, row.component_name, row.attribute, row.is_unmapped)


def build_change(
    parent: VersionComponentsAndValues,
    content: IncomingComponentsAndValues,
    unchanged_series: Set[ValueKey],
    framework_name: str,
) -> Change:
    """A changed value is one removal row and one new row; an unchanged one is nothing.
    ``unchanged_series`` names each series of ``parent`` that ``content`` holds unchanged."""
    held = {key: value for key, (_, value) in parent.values.items()}
    return Change(
        added_components=content.components - parent.components.keys(),
        removed_components=tuple(
            row_id for key, row_id in parent.components.items() if key not in content.components
        ),
        added_values={
            key: value for key, value in content.values.items() if held.get(key) != value
        },
        removed_values=(
            *(
                row_id
                for key, (row_id, value) in parent.values.items()
                if content.values.get(key) != value
            ),
            *(
                series.row_id
                for key, series in parent.series.items()
                if key not in unchanged_series
            ),
        ),
        copied_values=IncomingSeries.build(
            framework_name,
            {key: values for key, values in content.series.items() if key not in unchanged_series},
        ),
    )


async def create_version(
    connection: AsyncConnection,
    key: NetworkKey,
    parent: VersionAt,
    fields: VersionFields,
    change: Change,
    *,
    limits: DuckdbLimits,
) -> Row[Any]:
    network_id = parent.row.network_id
    number = await _update_last_version_number(connection, network_id)
    statement = (
        insert(VERSION)
        .values(
            network_id=network_id, version_number=number, ancestors=[number, *parent.row.ancestors]
        )
        .values(parent_version_number=parent.row.version_number)
        .values(keyframe_id=parent.row.keyframe_id)
        .values(changes_since_keyframe=parent.row.changes_since_keyframe + change.count)
        .values(serialize_version_fields(fields))
        .returning(*VERSION.c)
    )
    row = (await connection.execute(statement)).one()
    await write_change(connection, network_id, number, fields.framework_name, change)
    return await write_figures(connection, key, parent, row, limits=limits)


def _is_a_succeeded_version(row: Row[Any]) -> bool:
    return bool(row.status == NetworkStatus.SUCCEEDED.value)


def _build_figures_of_version(
    key: NetworkKey,
    row: Row[Any],
    rows: tuple[Sequence[Row[Any]], Sequence[Row[Any]]],
    limits: DuckdbLimits,
) -> dict[str, str]:
    components, values = rows
    return build_figure_metadata(
        build_document_without_series(key, row, components, values),
        read_series=None,
        read_run_values=None,
        fills_results=_is_a_succeeded_version(row),
        limits=limits,
    )


async def write_figures(
    connection: AsyncConnection,
    key: NetworkKey,
    parent: VersionAt,
    row: Row[Any],
    *,
    limits: DuckdbLimits,
) -> Row[Any]:
    """``row`` again, with each figure its own document answers in its metadata (#2801).

    The rows this save wrote are the version's document, so the figures are worked out
    after the write and inside its transaction. A figure that reads a series or a measure
    is stored as not worked out, for the filling job: this warehouse keeps no run values,
    and reading a series back here would read every number the save has just written.

    A write whose metadata answers every figure, such as a components change that carries
    each one from its parent, reads no row: the rows are only what a figure is worked out
    from.
    """
    if not list_outstanding_figures(
        row.metadata or {}, row.framework_name, fills_results=_is_a_succeeded_version(row)
    ):
        return row
    lineage = build_child_lineage(parent.lineage, row)
    components = (await connection.execute(build_rows_in_version_query(COMPONENTS, lineage))).all()
    values = (await connection.execute(build_values_in_version_without_series_query(lineage))).all()
    # Off the loop, as every other parse in this adapter is: the engine runs over every
    # component of the version, inside the save's open transaction.
    figures = await asyncio.to_thread(
        _build_figures_of_version, key, row, (components, values), limits
    )
    if not figures:
        return row
    statement = (
        update(VERSION)
        .where(
            VERSION.c.network_id == row.network_id,
            VERSION.c.version_number == row.version_number,
        )
        .values(metadata={**row.metadata, **figures})
        .returning(*VERSION.c)
    )
    return (await connection.execute(statement)).one()


def serialize_version_fields(fields: VersionFields) -> dict[str, Any]:
    return {
        "title": fields.title,
        "description": fields.description,
        "created_at": fields.created_at,
        "last_accessed_at": fields.created_at,
        "status": fields.status.value,
        "framework_name": fields.framework_name,
        "network_description": fields.network_description,
        "metadata": dict(fields.metadata),
        "timesteps": list(fields.timesteps),
        "constraints": [dict(constraint) for constraint in fields.constraints],
        "derived_values": [dict(held) for held in fields.derived_values],
        "snapshot_weightings": _serialize_snapshot_weightings(fields.snapshot_weightings),
        # NULL for a network with no dimension, as a version saved before the column holds.
        "dimensions": [dict(held) for held in fields.dimensions] if fields.dimensions else None,
        # NULL for a network that requires no feature, as a version saved before the column
        # holds.
        "requires": list(fields.requires) if fields.requires else None,
        "authoring_run_id": fields.authoring_run_id,
        "authoring_attempt_id": fields.authoring_attempt_id,
        "restored_from": fields.restored_from,
        **_serialize_copied_from(fields.copied_from),
        "authoring_import_id": fields.authoring_import_id,
        **_serialize_authoring_step(fields.authoring_step),
    }


def _serialize_snapshot_weightings(
    weightings: Mapping[str, Sequence[float]] | None,
) -> dict[str, list[float]] | None:
    """NULL while every weighting is 1, as a version saved before the column holds."""
    if not weightings:
        return None
    return {name: list(values) for name, values in weightings.items()}


def _serialize_authoring_step(step: AuthoringStep | None) -> dict[str, str]:
    if step is None:
        return {}
    return {"authoring_workflow_run_id": step.workflow_run_id, "authoring_step_key": step.step_key}


def _serialize_copied_from(copied_from: CopiedFrom | None) -> dict[str, str | None]:
    if copied_from is None:
        return {}
    return {
        "copied_from_project": copied_from.project,
        "copied_from_network": copied_from.network,
        "copied_from_version_id": copied_from.version_id,
    }


async def _update_last_version_number(connection: AsyncConnection, network_id: int) -> int:
    """Counts past a deleted version, so its number never names another version."""
    statement = (
        update(NETWORK)
        .where(NETWORK.c.network_id == network_id)
        .values(last_version_number=NETWORK.c.last_version_number + 1)
        .returning(NETWORK.c.last_version_number)
    )
    number: int = (await connection.execute(statement)).scalar_one()
    return number


async def write_change(
    connection: AsyncConnection, network_id: int, number: int, framework_name: str, change: Change
) -> None:
    """``number`` is the version that makes the change."""
    added = {"network_id": network_id, "added_in": number}
    components = [
        {**added, "component_type": key.component_type, "name": key.name}
        for key in change.added_components
    ]
    values = [
        {**added, **_serialize_value_row(framework_name, key, value)}
        for key, value in change.added_values.items()
    ]
    await _write_rows(connection, COMPONENT, components)
    await _write_rows(connection, VALUE, values)
    if change.copied_values is not None:
        await change.copied_values.write(connection, network_id, number)
    for table, row_ids in (
        (COMPONENT_REMOVAL, change.removed_components),
        (VALUE_REMOVAL, change.removed_values),
    ):
        removals = [
            {"network_id": network_id, "row_id": row_id, "removed_in": number} for row_id in row_ids
        ]
        await _write_rows(connection, table, removals)


async def _write_rows(
    connection: AsyncConnection, table: Table, rows: list[dict[str, Any]]
) -> None:
    """One binary ``COPY``, because an ``INSERT`` of many rows costs the server a statement for
    each row. Every row names the same columns."""
    if not rows:
        return
    columns = list(rows[0])
    records = [tuple(row[column] for column in columns) for row in rows]
    driver = await get_transaction_driver(connection)
    await driver.copy_records_to_table(table.name, records=records, columns=columns)


def _serialize_value_row(framework_name: str, key: ValueKey, value: StoredValue) -> dict[str, Any]:
    return {
        "component_type": key.component_type,
        "component_name": key.component_name,
        "attribute": key.attribute,
        "is_unmapped": key.is_unmapped,
        "is_output": is_output(framework_name, key),
        **serialize_stored_value(value),
    }


async def update_current_version(
    connection: AsyncConnection, network: HeldNetwork, written: Row[Any], expected: int
) -> bool:
    """The guard of design section 7: the write and the check are one statement. False
    when the current version was not ``expected``."""
    statement = (
        update(NETWORK)
        .where(
            NETWORK.c.network_id == network.network_id,
            NETWORK.c.current_version_number == expected,
        )
        .values(
            current_version_number=written.version_number, current_created_at=written.created_at
        )
    )
    return bool((await connection.execute(statement)).rowcount)
