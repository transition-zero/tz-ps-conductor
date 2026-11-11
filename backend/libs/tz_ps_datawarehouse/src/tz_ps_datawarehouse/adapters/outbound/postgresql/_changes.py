"""What each form of ``update`` content changes against the rows in its parent.

Only a whole model reads the parent's numbers, as bytes, because it holds its own arrays to
compare them with. Every other form names the parent's rows by key, and a series it adds is
copied inside the database. No number becomes a Python object."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import (
    ComponentKey,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    SeriesIdentity,
    VersionId,
)
from tz_ps_models.constraints import normalise_constraints
from tz_ps_models.derived_values import normalise_derived_values
from tz_ps_models.snapshot_weightings import (
    build_kept_snapshot_weightings,
    normalise_snapshot_weightings,
)
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse.adapters.outbound._components_change import (
    ParentHoldings,
    validate_components_change,
)
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_change_validation import (
    UnstorableSeriesError,
    build_misindexed_refusal,
    build_unstorable_refusal,
    validate_series_lengths,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    build_document_with_kept_timesteps,
)
from tz_ps_datawarehouse.adapters.outbound._solved_document import (
    build_document_with_changed_inputs,
    build_solved_document,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._array_series import list_unchanged_series
from tz_ps_datawarehouse.adapters.outbound.postgresql._crossings import (
    PostgresqlAttachment,
    write_staged_series,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    VersionAt,
    build_component_values_without_series_query,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._saves import (
    Change,
    VersionFields,
    VersionKeys,
    build_change,
    read_version_components_and_values,
    read_version_keys,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._series import (
    RenamedSeries,
    SlicedSeries,
    StagedSeries,
    build_value_keys,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    SERIES,
    IncomingModel,
    StoredValue,
    ValueKey,
    build_incoming_components_and_values,
    build_incoming_model,
    is_output,
    parse_stored_value,
)
from tz_ps_datawarehouse.warehouse import (
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    InputsChange,
    PutComponent,
    SeriesChange,
    SnapshotWeightingsChange,
    SolveResult,
    TimestepsChange,
    VersionContent,
    build_network_as_written,
)


@dataclass(frozen=True)
class UpdateRequest:
    key: NetworkKey
    content: VersionContent | SeriesChange
    title: str
    status: NetworkStatus | None
    description: str
    expected_version_id: VersionId | None
    restored_from: VersionId | None


@dataclass(frozen=True)
class Staged:
    """The series of one parquet object, in the staging table under ``staging_key``."""

    staging_key: str
    lengths: dict[SeriesIdentity, int]
    topology: dict[str, Any] | None = None
    """A solve's topology document, read before anything was staged."""


def write_staged_content(
    attachment: PostgresqlAttachment,
    key: NetworkKey,
    content: VersionContent | SeriesChange,
) -> Staged | None:
    """Raises before anything is staged when a solve's status or a series' indexes are
    not valid."""
    if isinstance(content, InputsChange) or (
        isinstance(content, SolveResult) and content.handover is not None
    ):
        assert content.handover is not None
        return _write_staged_solve(
            attachment, key, content.handover, content.authored_by.attempt_id
        )
    if isinstance(content, SeriesChange):
        return _write_staged_series_change(attachment, key, content)
    return None


def _write_staged_solve(
    attachment: PostgresqlAttachment, key: NetworkKey, handover: NetworkHandover, attempt_id: str
) -> Staged:
    """A replay of the attempt stages under the same key, which clears what a killed
    process left there."""
    topology = read_topology(handover)
    _validate_status(topology)
    staging_key = build_attempt_staging_key(key, attempt_id)
    return Staged(
        staging_key, write_staged_series(attachment, handover.series, staging_key), topology
    )


def build_attempt_staging_key(key: NetworkKey, attempt_id: str) -> str:
    return json.dumps(["attempt", key.project, key.name, attempt_id])


def _validate_status(topology: dict[str, Any]) -> None:
    """Raises ValueError for a status no ``NetworkStatus`` holds."""
    NetworkStatus(topology["status"])


def _write_staged_series_change(
    attachment: PostgresqlAttachment, key: NetworkKey, change: SeriesChange
) -> Staged:
    staging_key = json.dumps(["change", uuid4().hex])
    try:
        lengths = write_staged_series(attachment, change.series_to_write, staging_key)
    except MisindexedSeriesError as misindexed:
        raise build_misindexed_refusal(key, misindexed) from misindexed
    except UnstorableSeriesError as unstorable:
        raise build_unstorable_refusal(key, unstorable) from unstorable
    return Staged(staging_key, lengths)


def build_fields(document: dict[str, Any], title: str, description: str) -> VersionFields:
    return VersionFields(
        title=title,
        description=description,
        created_at=datetime.now(UTC),
        status=NetworkStatus(document["status"]),
        framework_name=document["framework_name"],
        network_description=document["description"],
        metadata=document["metadata"],
        timesteps=tuple(document["timesteps"]),
        constraints=tuple(document["constraints"]),
        derived_values=tuple(document.get("derived_values") or ()),
        snapshot_weightings=document.get("snapshot_weightings") or None,
    )


async def build_model_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, network: NetworkModel
) -> tuple[Change, VersionFields]:
    incoming = await asyncio.to_thread(_build_incoming_as_written, request, network)
    in_parent = await read_version_components_and_values(connection, parent.lineage)
    unchanged = await list_unchanged_series(
        connection, in_parent.series.values(), incoming.content.series
    )
    framework_name = incoming.document["framework_name"]
    change = await asyncio.to_thread(
        build_change, in_parent, incoming.content, unchanged, framework_name
    )
    return change, build_fields(incoming.document, request.title, request.description)


def _build_incoming_as_written(request: UpdateRequest, network: NetworkModel) -> IncomingModel:
    return build_incoming_model(build_network_as_written(request.key, network, request.status))


async def build_change_without_outputs(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest
) -> tuple[Change, VersionFields]:
    in_parent = await read_version_keys(connection, parent.lineage)
    return Change(removed_values=in_parent.outputs), _build_cleared_fields(parent, request)


async def build_constraints_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    content: ConstraintsChange,
) -> tuple[Change, VersionFields]:
    constraints = normalise_constraints(content.constraints)
    change, fields = await build_change_without_outputs(connection, parent, request)
    return change, replace(fields, constraints=tuple(c.model_dump() for c in constraints))


async def build_snapshot_weightings_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    content: SnapshotWeightingsChange,
) -> tuple[Change, VersionFields]:
    weightings = normalise_snapshot_weightings(content.snapshot_weightings)
    change, fields = await build_change_without_outputs(connection, parent, request)
    return change, replace(fields, snapshot_weightings=weightings or None)


def build_derived_values_change(
    parent: VersionAt, request: UpdateRequest, content: DerivedValuesChange
) -> tuple[Change, VersionFields]:
    """No row changes, so the new version holds the parent's outputs, and its status and
    metadata are the parent's."""
    derived_values = normalise_derived_values(content.derived_values)
    fields = replace(
        _build_cleared_fields(parent, request),
        status=request.status or NetworkStatus(parent.row.status),
        metadata=parent.row.metadata,
        derived_values=tuple(held.model_dump() for held in derived_values),
    )
    return Change(), fields


def _build_cleared_fields(parent: VersionAt, request: UpdateRequest) -> VersionFields:
    """The parent less its outputs, as ``document_without_results`` makes it: no metadata,
    and the status the caller names."""
    return VersionFields(
        title=request.title,
        description=request.description,
        created_at=datetime.now(UTC),
        status=request.status or NetworkStatus.NOT_RUN,
        framework_name=parent.row.framework_name,
        network_description=parent.row.network_description,
        metadata={},
        timesteps=tuple(parent.row.timesteps),
        constraints=tuple(parent.row.constraints),
        derived_values=tuple(parent.row.derived_values),
        snapshot_weightings=parent.row.snapshot_weightings,
    )


async def build_components_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    content: ComponentsChange,
) -> tuple[Change, VersionFields]:
    """Reads the keys of the parent's rows and the values of the components the change puts,
    and no series' numbers. Raises ComponentsChangeRefusedError before anything is
    written."""
    in_parent = await read_version_keys(connection, parent.lineage)
    validate_components_change(request.key, content, _build_parent_holdings(in_parent))
    put = {held.component.component_key: held for held in content.put_components}
    held = await _read_static_values(
        connection, parent, [key for key in put if key in in_parent.components]
    )
    incoming = _build_incoming_static_values(content.put_components, parent.row.framework_name)
    change = Change(
        added_components=frozenset(put.keys() - in_parent.components.keys()),
        removed_components=tuple(
            in_parent.components[key] for key in sorted(content.removed_components)
        ),
        added_values={
            key: value for key, value in incoming.items() if _find_value(held, key) != value
        },
        removed_values=_build_removed_row_ids(
            in_parent.outputs,
            _list_value_rows_of(in_parent, content.removed_components),
            tuple(row_id for key, (row_id, value) in held.items() if incoming.get(key) != value),
            _list_series_put_aside(in_parent, put),
        ),
        copied_values=_build_renamed_series(in_parent, content.put_components),
    )
    fields = _build_cleared_fields(parent, request)
    if content.network_description is not None:
        fields = replace(fields, network_description=content.network_description)
    return change, fields


def _build_parent_holdings(in_parent: VersionKeys) -> ParentHoldings:
    return ParentHoldings(
        set(in_parent.components),
        {
            _build_identity(key)
            for key, value in in_parent.values.items()
            if value.is_series and not value.is_output
        },
    )


async def _read_static_values(
    connection: AsyncConnection, parent: VersionAt, components: list[ComponentKey]
) -> dict[ValueKey, tuple[int, StoredValue]]:
    if not components:
        return {}
    rows = await connection.execute(
        build_component_values_without_series_query(parent.lineage, components)
    )
    return {
        ValueKey(row.component_type, row.component_name, row.attribute, row.is_unmapped): (
            row.row_id,
            parse_stored_value(row),
        )
        for row in rows
        if row.value_kind != SERIES
    }


def _find_value(
    held: Mapping[ValueKey, tuple[int, StoredValue]], key: ValueKey
) -> StoredValue | None:
    found = held.get(key)
    return None if found is None else found[1]


def _build_incoming_static_values(
    put_components: tuple[PutComponent, ...], framework_name: str
) -> dict[ValueKey, StoredValue]:
    """Each value of the put components as a whole model's save stores it, less the
    outputs, which an edit drops."""
    components = [held.component for held in put_components]
    document = {
        "components": [component.serialize_stored_body("json") for component in components],
        "parameters": [
            {"component_type": component.component_type, "component_name": component.name, **body}
            for component in components
            for body in component.serialize_parameters("json")
        ],
    }
    values = build_incoming_components_and_values(document, {}).values
    return {key: value for key, value in values.items() if not is_output(framework_name, key)}


def _list_value_rows_of(
    in_parent: VersionKeys, components: AbstractSet[ComponentKey]
) -> tuple[int, ...]:
    return tuple(
        value.row_id
        for key, value in in_parent.values.items()
        if _build_owner_key(key) in components
    )


def _list_series_put_aside(
    in_parent: VersionKeys, put: Mapping[ComponentKey, PutComponent]
) -> tuple[int, ...]:
    """Each input series of a put component's key that the put component does not keep."""
    return tuple(
        value.row_id
        for key, value in in_parent.values.items()
        if value.is_series
        and _build_owner_key(key) in put
        and _build_identity(key) not in put[_build_owner_key(key)].kept_series
    )


def _build_owner_key(key: ValueKey) -> ComponentKey:
    return ComponentKey(name=key.component_name, component_type=key.component_type)


def _build_identity(key: ValueKey) -> SeriesIdentity:
    return SeriesIdentity(key.component_type, key.component_name, key.attribute)


def _build_renamed_series(
    in_parent: VersionKeys, put_components: tuple[PutComponent, ...]
) -> RenamedSeries:
    """A kept series of another component is copied under the put component's name."""
    renamed = [
        (in_parent.values[ValueKey(*source, is_unmapped=False)].row_id, held.component.name)
        for held in put_components
        for source in sorted(held.kept_series)
        if source.component_name != held.component.name
    ]
    return RenamedSeries(tuple(row_id for row_id, _ in renamed), tuple(name for _, name in renamed))


async def build_sliced_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, sliced: TimestepsChange
) -> tuple[Change, VersionFields]:
    """Raises ValueError for indexes no slice can take, before anything is written."""
    axis = {"timesteps": list(parent.row.timesteps)}
    kept = build_document_with_kept_timesteps(axis, sliced.keep_indices)["timesteps"]
    in_parent = await read_version_keys(connection, parent.lineage)
    copied = SlicedSeries(in_parent.input_series, sliced.keep_indices)
    change = Change(
        removed_values=(*in_parent.outputs, *in_parent.input_series), copied_values=copied
    )
    weightings = build_kept_snapshot_weightings(
        parent.row.snapshot_weightings or {}, sliced.keep_indices
    )
    return change, replace(
        _build_cleared_fields(parent, request),
        timesteps=tuple(kept),
        snapshot_weightings=weightings or None,
    )


@dataclass(frozen=True)
class SeriesChangeAgainstParent:
    change: Change
    fields: VersionFields
    changed: frozenset[SeriesIdentity]
    unchanged: frozenset[SeriesIdentity]


async def build_series_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged,
) -> SeriesChangeAgainstParent:
    """The change holds only the series that differ from the parent's, compared in SQL.

    Raises SeriesChangeRefusedError, naming every series the parent cannot take."""
    assert isinstance(request.content, SeriesChange)
    removed_series = request.content.removed_series
    in_parent = await read_version_keys(connection, parent.lineage)
    document = _build_parent_skeleton(parent, in_parent)
    validate_series_lengths(request.key, document, staged.lengths, removed_series)
    unchanged = {
        identity for identity in removed_series if not _holds_an_input_value(in_parent, identity)
    }
    unchanged |= await _read_unchanged_writes(connection, staged, in_parent)
    changed = frozenset((set(staged.lengths) | removed_series) - unchanged)
    written = build_value_keys(
        sorted(identity for identity in staged.lengths if identity in changed)
    )
    removed = build_value_keys(sorted(removed_series & changed))
    replaced = in_parent.list_row_ids([*written, *removed])
    copied = _build_staged_series(staged, written, parent.row.framework_name)
    change = Change(
        removed_values=_build_removed_row_ids(in_parent.outputs, replaced), copied_values=copied
    )
    return SeriesChangeAgainstParent(
        change, _build_cleared_fields(parent, request), changed, frozenset(unchanged)
    )


def _holds_an_input_value(in_parent: VersionKeys, identity: SeriesIdentity) -> bool:
    """A removal is compared against inputs only: an output is never part of the change."""
    (key,) = build_value_keys([identity])
    held = in_parent.values.get(key)
    return held is not None and not held.is_output


_UNCHANGED_STAGED_SERIES = text("""
SELECT staged.component_type, staged.component_name, staged.attribute
FROM staging_value AS staged
JOIN value AS held
  ON held.component_type = staged.component_type
 AND held.component_name = staged.component_name
 AND held.attribute = staged.attribute
WHERE staged.staging_key = :staging_key
  AND held.row_id = ANY(CAST(:row_ids AS bigint[]))
  AND held."values" = staged."values"
""")
"""PostgreSQL's float8 equality takes a NaN as equal to a NaN, and so does an array's."""


async def _read_unchanged_writes(
    connection: AsyncConnection, staged: Staged, in_parent: VersionKeys
) -> set[SeriesIdentity]:
    held_series = [
        in_parent.values[key].row_id
        for key in build_value_keys(sorted(staged.lengths))
        if key in in_parent.values and in_parent.values[key].is_series
    ]
    if not held_series:
        return set()
    found = await connection.execute(
        _UNCHANGED_STAGED_SERIES,
        {"staging_key": staged.staging_key, "row_ids": held_series},
    )
    return {SeriesIdentity(*row) for row in found.all()}


async def build_solved_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, staged: Staged
) -> tuple[Change, VersionFields]:
    """The parent less its outputs, with what the solve produced for the components the
    parent holds; a series in the parquet wins over one of the same name in the
    topology."""
    assert staged.topology is not None
    in_parent = await read_version_keys(connection, parent.lineage)
    solved = build_solved_document(_build_parent_skeleton(parent, in_parent), staged.topology)
    written = _list_held_series(staged, in_parent)
    # A solver writes every series to the parquet, so the topology holds none.
    statics = {
        key: value
        for key, value in build_incoming_components_and_values(solved, {}).values.items()
        if key not in written
    }
    replaced = in_parent.list_row_ids([*written, *statics])
    copied = _build_staged_series(staged, written, parent.row.framework_name)
    change = Change(
        added_values=statics,
        removed_values=_build_removed_row_ids(in_parent.outputs, replaced),
        copied_values=copied,
    )
    return change, _build_solved_fields(parent, request, solved)


async def build_inputs_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, staged: Staged
) -> tuple[Change, VersionFields]:
    """The parent less its outputs, with each input the solve wrote for a component the
    parent holds in place of the parent's; a series in the parquet wins over one of the
    same name in the topology."""
    assert staged.topology is not None
    framework_name = parent.row.framework_name
    in_parent = await read_version_keys(connection, parent.lineage)
    changed = build_document_with_changed_inputs(
        _build_parent_skeleton(parent, in_parent), staged.topology
    )
    written = tuple(
        key for key in _list_held_series(staged, in_parent) if not is_output(framework_name, key)
    )
    statics = {
        key: value
        for key, value in build_incoming_components_and_values(changed, {}).values.items()
        if key not in written
    }
    replaced = in_parent.list_row_ids([*written, *statics])
    change = Change(
        added_values=statics,
        removed_values=_build_removed_row_ids(in_parent.outputs, replaced),
        copied_values=_build_staged_series(staged, written, framework_name),
    )
    fields = replace(_build_cleared_fields(parent, request), timesteps=tuple(changed["timesteps"]))
    return change, fields


def _list_held_series(staged: Staged, in_parent: VersionKeys) -> tuple[ValueKey, ...]:
    """A solve's series naming a component the parent does not hold is left out."""
    held = {(key.component_type, key.name) for key in in_parent.components}
    return build_value_keys(sorted(identity for identity in staged.lengths if identity[:2] in held))


def _build_staged_series(
    staged: Staged, keys: tuple[ValueKey, ...], framework_name: str
) -> StagedSeries:
    outputs = tuple(is_output(framework_name, key) for key in keys)
    return StagedSeries(staged.staging_key, keys, outputs)


def _build_parent_skeleton(parent: VersionAt, in_parent: VersionKeys) -> dict[str, Any]:
    """The parent's document as far as the components, the framework and the axis go: it
    holds no value, so it holds no number."""
    return {
        "framework_name": parent.row.framework_name,
        "timesteps": list(parent.row.timesteps),
        "components": [
            {"component_type": key.component_type, "name": key.name} for key in in_parent.components
        ],
        "parameters": [],
    }


def _build_solved_fields(
    parent: VersionAt, request: UpdateRequest, solved: dict[str, Any]
) -> VersionFields:
    return replace(
        _build_cleared_fields(parent, request),
        status=request.status or NetworkStatus(solved["status"]),
        metadata=solved["metadata"],
        timesteps=tuple(solved["timesteps"]),
    )


def _build_removed_row_ids(*row_ids: tuple[int, ...]) -> tuple[int, ...]:
    """A row is removed once, however many reasons name it."""
    return tuple(dict.fromkeys(row_id for each in row_ids for row_id in each))
