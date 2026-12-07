"""What each form of ``update`` content changes against the rows in its parent.

Only a whole model reads the parent's numbers, as bytes, because it holds its own arrays to
compare them with. Every other form names the parent's rows by key, and a series it adds is
copied inside the database. No number becomes a Python object."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterable, Mapping
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, NamedTuple
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_expressions import ChangedInputs, build_carried_figures
from tz_ps_models import (
    ComponentKey,
    CustomConstraint,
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
    build_replaced_series,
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
    SeriesCopies,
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
    build_whole_network_to_write,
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
    components_change: ComponentsChange | None = None
    """The components change a series change is written with."""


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
    return build_incoming_model(build_whole_network_to_write(request.key, network, request.status))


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
    change, fields = await build_change_without_outputs(connection, parent, request)
    return change, replace(fields, constraints=_serialize_constraints(content.constraints))


def _serialize_constraints(
    constraints: tuple[CustomConstraint, ...],
) -> tuple[dict[str, Any], ...]:
    return tuple(constraint.model_dump() for constraint in normalise_constraints(constraints))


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


class _HeldAfter(NamedTuple):
    row_id: int | None
    """The parent's row whose value the version holds at this key, or None for a value the
    change adds."""

    is_series: bool


@dataclass(frozen=True)
class _ComponentsApplied:
    """A components change against its parent, and the inputs the version holds after it."""

    change: Change
    """Copies nothing: ``renamed`` holds the series it copies."""

    fields: VersionFields
    components: frozenset[ComponentKey]
    held: dict[ValueKey, _HeldAfter]
    renamed: dict[ValueKey, int]
    """Each series a renamed component keeps, by the parent's row it copies."""

    def build_change(self, replaced: AbstractSet[ValueKey], staged: StagedSeries | None) -> Change:
        """The change with each value under ``replaced`` taken out of the version, and
        ``staged`` copied in."""
        own_rows = tuple(
            after.row_id
            for key in sorted(replaced)
            if (after := self.held.get(key)) is not None
            and after.row_id is not None
            and key not in self.renamed
        )
        renamed = _build_renamed_series(
            {key: row_id for key, row_id in self.renamed.items() if key not in replaced}
        )
        return replace(
            self.change,
            added_values={
                key: value for key, value in self.change.added_values.items() if key not in replaced
            },
            removed_values=_build_removed_row_ids(self.change.removed_values, own_rows),
            copied_values=renamed if staged is None else SeriesCopies(renamed, staged),
        )


async def build_components_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    content: ComponentsChange,
) -> tuple[Change, VersionFields]:
    applied = await _read_applied_components_change(connection, parent, request, content)
    return applied.build_change(frozenset(), None), applied.fields


async def _read_applied_components_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    content: ComponentsChange,
) -> _ComponentsApplied:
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
    added_values = {
        key: value for key, value in incoming.items() if _find_value(held, key) != value
    }
    change = Change(
        added_components=frozenset(put.keys() - in_parent.components.keys()),
        removed_components=tuple(
            in_parent.components[key] for key in sorted(content.removed_components)
        ),
        added_values=added_values,
        removed_values=_build_removed_row_ids(
            in_parent.outputs,
            _list_value_rows_of(in_parent, content.removed_components),
            tuple(row_id for key, (row_id, value) in held.items() if incoming.get(key) != value),
            _list_series_put_aside(in_parent, put),
        ),
    )
    fields = replace(
        _build_cleared_fields(parent, request),
        metadata=build_carried_figures(
            parent.row.metadata or {},
            parent.row.framework_name,
            _build_changed_inputs(content, in_parent, held, incoming),
        ),
    )
    if content.network_description is not None:
        fields = replace(fields, network_description=content.network_description)
    if content.constraints is not None:
        fields = replace(fields, constraints=_serialize_constraints(content.constraints))
    kept = _list_kept_series(in_parent, content.put_components)
    return _ComponentsApplied(
        change,
        fields,
        frozenset((in_parent.components.keys() - content.removed_components) | put.keys()),
        _list_inputs_held_after(
            in_parent, content, held, incoming.keys() - added_values.keys(), incoming.keys(), kept
        ),
        {key: row_id for key, row_id in kept.items() if in_parent.list_row_ids([key]) != (row_id,)},
    )


def _build_changed_inputs(
    content: ComponentsChange,
    in_parent: VersionKeys,
    held: Mapping[ValueKey, tuple[int, StoredValue]],
    incoming: Mapping[ValueKey, StoredValue],
) -> ChangedInputs:
    """What the change does to the values a figure reads: each attribute it writes another
    value to, and each type it adds a component to or takes one from.

    ``held`` and ``incoming`` hold every value but a series, so an attribute a put
    component holds apart from its body is compared like any other. A series it keeps is
    counted as changed instead, because neither names its numbers.

    This form holds no timesteps, so no figure over the timestep set moves.
    """
    moved = {key for key in incoming if _find_value(held, key) != incoming[key]}
    moved |= {key for key, (_, value) in held.items() if incoming.get(key) != value}
    added = (
        put.component.component_key
        for put in content.put_components
        if put.component.component_key not in in_parent.components
    )
    changed_attributes = {(key.component_type, key.attribute) for key in moved}
    changed_attributes |= {
        (identity.component_type, identity.attribute)
        for put in content.put_components
        for identity in put.kept_series
    }
    return ChangedInputs(
        changed_attributes,
        {key.component_type for key in (*content.removed_components, *added)},
    )


def _list_inputs_held_after(
    in_parent: VersionKeys,
    content: ComponentsChange,
    held: Mapping[ValueKey, tuple[int, StoredValue]],
    unchanged: AbstractSet[ValueKey],
    incoming: AbstractSet[ValueKey],
    kept: Mapping[ValueKey, int],
) -> dict[ValueKey, _HeldAfter]:
    """Each input of the version the change makes: a component it does not touch keeps the
    parent's, and a put component holds its own values and the series it keeps."""
    touched = {put.component.component_key for put in content.put_components}
    touched |= content.removed_components
    after = {
        key: _HeldAfter(value.row_id, value.is_series)
        for key, value in in_parent.values.items()
        if not value.is_output and _build_owner_key(key) not in touched
    }
    after |= {
        key: _HeldAfter(held[key][0] if key in unchanged else None, False) for key in incoming
    }
    after |= {key: _HeldAfter(row_id, True) for key, row_id in kept.items()}
    return after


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


def _list_kept_series(
    in_parent: VersionKeys, put_components: tuple[PutComponent, ...]
) -> dict[ValueKey, int]:
    """Each series a put component keeps, under its key, by the parent's row it takes."""
    return {
        ValueKey(*source._replace(component_name=held.component.name), is_unmapped=False): (
            in_parent.values[ValueKey(*source, is_unmapped=False)].row_id
        )
        for held in put_components
        for source in sorted(held.kept_series)
    }


def _build_renamed_series(renamed: Mapping[ValueKey, int]) -> RenamedSeries:
    return RenamedSeries(tuple(renamed.values()), tuple(key.component_name for key in renamed))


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
    applied = await _read_applied_components_change(
        connection, parent, request, request.components_change or ComponentsChange()
    )
    document = _build_parent_skeleton(parent, applied.components)
    validate_series_lengths(request.key, document, staged.lengths, removed_series)
    # A removal is compared against inputs only: an output is never part of the change.
    unchanged = {
        identity
        for identity in removed_series
        if build_value_keys([identity])[0] not in applied.held
    }
    unchanged |= await _read_unchanged_writes(connection, staged, applied.held)
    changed = frozenset((set(staged.lengths) | removed_series) - unchanged)
    written = build_value_keys(
        sorted(identity for identity in staged.lengths if identity in changed)
    )
    removed = build_value_keys(
        sorted((removed_series & changed) - build_replaced_series(request.components_change))
    )
    copied = _build_staged_series(staged, written, parent.row.framework_name)
    change = applied.build_change({*written, *removed}, copied)
    return SeriesChangeAgainstParent(change, applied.fields, changed, frozenset(unchanged))


_UNCHANGED_STAGED_SERIES = text("""
SELECT staged.component_type, staged.component_name, staged.attribute
FROM staging_value AS staged
JOIN unnest(CAST(:component_types AS text[]), CAST(:component_names AS text[]),
            CAST(:attributes AS text[]), CAST(:row_ids AS bigint[]))
     AS wanted(component_type, component_name, attribute, row_id)
  ON wanted.component_type = staged.component_type
 AND wanted.component_name = staged.component_name
 AND wanted.attribute = staged.attribute
JOIN value AS held ON held.row_id = wanted.row_id
WHERE staged.staging_key = :staging_key
  AND held."values" = staged."values"
""")
"""Each staged series against the parent's row that the version holds under its name, which
a renamed component's series takes from another name. PostgreSQL's float8 equality takes a
NaN as equal to a NaN, and so does an array's."""


async def _read_unchanged_writes(
    connection: AsyncConnection, staged: Staged, held: Mapping[ValueKey, _HeldAfter]
) -> set[SeriesIdentity]:
    wanted = [
        (key, after.row_id)
        for key in build_value_keys(sorted(staged.lengths))
        if (after := held.get(key)) is not None and after.is_series and after.row_id is not None
    ]
    if not wanted:
        return set()
    found = await connection.execute(
        _UNCHANGED_STAGED_SERIES,
        {
            "staging_key": staged.staging_key,
            "component_types": [key.component_type for key, _ in wanted],
            "component_names": [key.component_name for key, _ in wanted],
            "attributes": [key.attribute for key, _ in wanted],
            "row_ids": [row_id for _, row_id in wanted],
        },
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
    solved = build_solved_document(
        _build_parent_skeleton(parent, in_parent.components), staged.topology
    )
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
        _build_parent_skeleton(parent, in_parent.components), staged.topology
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


def _build_parent_skeleton(parent: VersionAt, components: Iterable[ComponentKey]) -> dict[str, Any]:
    """The parent's document as far as ``components``, the framework and the axis go: it
    holds no value, so it holds no number."""
    return {
        "framework_name": parent.row.framework_name,
        "timesteps": list(parent.row.timesteps),
        "components": [
            {"component_type": key.component_type, "name": key.name} for key in components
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
