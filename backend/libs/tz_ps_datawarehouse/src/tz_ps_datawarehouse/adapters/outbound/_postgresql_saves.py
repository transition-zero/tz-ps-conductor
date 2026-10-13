"""One new version (design section 6): its row, and the rows it added and removed."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, NamedTuple

from sqlalchemy import Table, insert
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import ComponentKey, CopiedFrom, NetworkStatus, VersionId

from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    VALUE,
    VALUE_REMOVAL,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_values import (
    StoredValue,
    ValueKey,
    is_output,
    serialize_stored_value,
)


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
    authoring_run_id: str | None = None
    authoring_attempt_id: str | None = None
    restored_from: VersionId | None = None
    copied_from: CopiedFrom | None = None
    authoring_import_id: str | None = None


@dataclass(frozen=True)
class Change:
    """Row ids name what the parent held; keys name what is new."""

    added_components: frozenset[ComponentKey] = frozenset()
    removed_components: tuple[int, ...] = ()
    added_values: Mapping[ValueKey, StoredValue] = field(default_factory=dict)
    removed_values: tuple[int, ...] = ()

    @property
    def count(self) -> int:
        return (
            len(self.added_components)
            + len(self.removed_components)
            + len(self.added_values)
            + len(self.removed_values)
        )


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
        "authoring_run_id": fields.authoring_run_id,
        "authoring_attempt_id": fields.authoring_attempt_id,
        "restored_from": fields.restored_from,
        **_serialize_copied_from(fields.copied_from),
        "authoring_import_id": fields.authoring_import_id,
    }


def _serialize_copied_from(copied_from: CopiedFrom | None) -> dict[str, str | None]:
    if copied_from is None:
        return {}
    return {
        "copied_from_project": copied_from.project,
        "copied_from_network": copied_from.network,
        "copied_from_version_id": copied_from.version_id,
    }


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
    await _insert_rows(connection, COMPONENT, components)
    await _insert_rows(connection, VALUE, values)
    for table, row_ids in (
        (COMPONENT_REMOVAL, change.removed_components),
        (VALUE_REMOVAL, change.removed_values),
    ):
        removals = [
            {"network_id": network_id, "row_id": row_id, "removed_in": number} for row_id in row_ids
        ]
        await _insert_rows(connection, table, removals)


async def _insert_rows(
    connection: AsyncConnection, table: Table, rows: list[dict[str, Any]]
) -> None:
    if rows:
        await connection.execute(insert(table), rows)


def _serialize_value_row(framework_name: str, key: ValueKey, value: StoredValue) -> dict[str, Any]:
    return {
        "component_type": key.component_type,
        "component_name": key.component_name,
        "attribute": key.attribute,
        "is_unmapped": key.is_unmapped,
        "is_output": is_output(framework_name, key),
        **serialize_stored_value(value),
    }
