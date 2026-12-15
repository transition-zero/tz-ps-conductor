"""Networks as lineage rows."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import (
    AsyncIterator,
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    Sequence,
)
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, NamedTuple, NoReturn

from sqlalchemy import Row, Select, cast, delete, func, insert, select, text, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.dialects.postgresql import insert as insert_or_update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_expression_sql import AggregatePlan, build_series_components
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentReferenceRule,
    ComponentReferenceRules,
    ComponentSelection,
    CopiedFrom,
    HeldSeries,
    MeasureFailure,
    NetworkAlias,
    NetworkAwaitingSeries,
    NetworkDiff,
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkOrder,
    NetworkRecord,
    NetworkStatus,
    NetworkSummaryPage,
    NetworkVersion,
    ProjectModel,
    RunValueName,
    RunValuesQuery,
    RunValueTable,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIdentity,
    SeriesIndex,
    SeriesSelection,
    TypeColumns,
    VersionId,
    VersionInfo,
    build_column_document,
)
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import (
    UnresolvedReference,
    build_component_reference_rules,
    normalise_type_name,
)
from tz_ps_models.snapshot_weightings import (
    SnapshotWeightings,
    normalise_snapshot_weightings,
)
from tz_ps_models.types import NUL_CHARACTER
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._components_change import holds_changes
from tz_ps_datawarehouse.adapters.outbound._diffing import build_network_diff
from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
    validate_no_zero_divisor,
)
from tz_ps_datawarehouse.adapters.outbound._figures import WrittenSeries
from tz_ps_datawarehouse.adapters.outbound._handover_codec import HANDOVER_INLINE_LIMIT
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    build_version_to_write,
    build_window,
    parse_stored_network_awaiting_series,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _references
from tz_ps_datawarehouse.adapters.outbound.postgresql._array_series import (
    IncomingSeries,
    SeriesBytes,
    build_series_in_version,
    list_parts,
    parse_series_part,
    read_series_part,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._attempt_locks import AttemptLocks
from tz_ps_datawarehouse.adapters.outbound.postgresql._changes import (
    Staged,
    UpdateRequest,
    build_attempt_staging_key,
    build_change_without_outputs,
    build_components_change,
    build_constraints_change,
    build_derived_values_change,
    build_fields,
    build_inputs_change,
    build_model_change,
    build_series_change,
    build_sliced_change,
    build_snapshot_weightings_change,
    build_solved_change,
    write_staged_content,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._crossings import (
    PostgresqlAttachment,
    copy_series,
    read_expression_aggregate,
    write_handover_objects,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._deleted_networks import (
    build_hide_statement,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._deletes import (
    build_delete_refusal,
    delete_version,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._keyframes import (
    create_keyframe,
    write_first_keyframe,
    write_keyframe,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import PROJECT_NAME
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    AGGREGATE_LABELS,
    COMPONENTS,
    Lineage,
    ValueSelection,
    VersionAt,
    build_child_lineage,
    build_components_of_types_query,
    build_parameter_values_query,
    build_rows_in_version_query,
    build_scalars_by_component_query,
    build_series_aggregates_query,
    build_values_in_version_without_series_query,
    find_version,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    BYTE_ORDER,
    build_network_record,
    build_network_record_query,
    build_version_info,
    share_project_row,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._saves import (
    Change,
    HeldNetwork,
    VersionFields,
    create_version,
    serialize_version_fields,
    update_current_version,
    write_change,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    AUTHORING_RUN_FOREIGN_KEY,
    NETWORK,
    PROJECT,
    VERSION,
    VERSION_QUERY_ANSWER,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._series import discard_staged_rows
from tz_ps_datawarehouse.adapters.outbound.postgresql._statistics import (
    list_tables_to_analyze,
    read_inserted_row_counts,
    update_statistics,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._summaries import (
    build_network_summary,
    build_summary_page_query,
    build_summary_total_query,
    read_casefolded_summary_page,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    SERIES,
    build_document_from_scalar_groups,
    build_document_without_series,
    build_incoming_model,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    ProjectNotFoundError,
    RunNotFoundError,
    RunValuesNotKeptError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.figure_metadata import build_figure_metadata
from tz_ps_datawarehouse.warehouse import (
    MAX_STORED_ANSWERS_FOR_A_VERSION,
    AsyncNetworkWarehouse,
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    ExpressionAggregate,
    InputsChange,
    SeriesChange,
    SeriesWriteResult,
    SnapshotWeightingsChange,
    SolveResult,
    StepSave,
    TimestepsChange,
    VersionContent,
    as_finite_aggregate,
    build_metadata_without_figures,
    list_selected_versions,
    validate_update_arguments,
    validate_version_text,
)

_UnresolvedQueryBuilder = Callable[
    [Lineage, ComponentReferenceRules, ReferenceStrength | None], Select[Any]
]

_NAMED = _references.build_named_unresolved_query
_GROWN = _references.build_grown_unresolved_query


logger = logging.getLogger(__name__)

FIRST_VERSION = 1
LAST_VERSION = 2**31 - 1
"""The highest number the ``int`` version columns hold."""


class _Written(NamedTuple):
    row: Row[Any]
    is_new: bool
    """False for a replayed publish, which answers the version the first publish wrote."""


class _PreparedChange(NamedTuple):
    """A whole model's change, built against one parent before the save locks the network."""

    network_id: int
    parent_version_number: int
    change: Change
    fields: VersionFields


class _RowsWithoutSeries(NamedTuple):
    found: VersionAt
    components: list[Row[Any]]
    values: list[Row[Any]]


class _VersionRows(NamedTuple):
    """The rows in one version, with no series number among them: each component's scalars
    as one row, and each other value as a row of its own."""

    found: VersionAt
    components: list[Row[Any]]
    scalar_groups: list[Row[Any]]
    parameters: list[Row[Any]]
    record: Row[Any]
    component_total: int | None = None

    def build_record(self, key: NetworkKey) -> NetworkRecord:
        return build_network_record(key, self.record)

    def build_document(self, key: NetworkKey) -> dict[str, Any]:
        """Raises KeyError as ``build_document_without_series`` does."""
        return build_document_from_scalar_groups(
            key, self.found.row, self.components, self.scalar_groups, self.parameters
        )

    def list_held_series(self, *, are_outputs: bool) -> tuple[HeldSeries, ...]:
        return _build_held_series(self.parameters, are_outputs=are_outputs)


class _SeriesRows(NamedTuple):
    """The value rows of one version that a selection's own series can be among: none of
    its components, no scalar, and no series number."""

    found: VersionAt
    parameters: list[Row[Any]]
    record: Row[Any]

    def build_record(self, key: NetworkKey) -> NetworkRecord:
        return build_network_record(key, self.record)

    def list_series(self, *, are_outputs: bool) -> list[Row[Any]]:
        return _list_series_rows(self.parameters, are_outputs=are_outputs)

    def list_held_series(self, *, are_outputs: bool) -> tuple[HeldSeries, ...]:
        return _build_held_series(self.parameters, are_outputs=are_outputs)


def _list_series_rows(parameters: list[Row[Any]], *, are_outputs: bool) -> list[Row[Any]]:
    """``is_output`` was fixed when each row was written, from the framework registered
    then."""
    return [row for row in parameters if row.value_kind == SERIES and row.is_output is are_outputs]


def _build_held_series(parameters: list[Row[Any]], *, are_outputs: bool) -> tuple[HeldSeries, ...]:
    return _build_held_series_from_rows(_list_series_rows(parameters, are_outputs=are_outputs))


def _build_held_series_from_rows(rows: Sequence[Row[Any]]) -> tuple[HeldSeries, ...]:
    """A series of no value is left out, because the copy writes no row for it."""
    return tuple(
        sorted(HeldSeries(_build_series_identity(row), row.length) for row in rows if row.length)
    )


class PostgresqlNetworkWarehouse(AsyncNetworkWarehouse):
    """A handover crosses through a DuckDB session of its own, in a worker thread, so the
    event loop serves other calls meanwhile."""

    def __init__(
        self,
        engine: AsyncEngine,
        attempt_locks: AttemptLocks,
        limits: DuckdbLimits,
        keyframe_interval: int,
    ) -> None:
        self._engine = engine
        self._attempt_locks = attempt_locks
        self._limits = limits
        self._attachment = PostgresqlAttachment.build(engine.url, limits)
        self._keyframe_interval = keyframe_interval

    @property
    def keeps_history(self) -> bool:
        return True

    @property
    def keeps_run_values(self) -> bool:
        return False

    @property
    def has_unique_version_ids(self) -> bool:
        return False

    async def add(
        self,
        network: NetworkModel,
        title: str,
        *,
        description: str = "",
        copied_from: CopiedFrom | None = None,
        authoring_import_id: str | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> VersionInfo:
        validate_version_text(title, description)
        incoming = await asyncio.to_thread(build_incoming_model, network)
        # Off the loop, as the parse above is: this reads every series of the model.
        metadata = await asyncio.to_thread(
            _build_metadata_with_figures, network, incoming.document, self._limits
        )
        fields = replace(
            build_fields(incoming.document, title, description),
            copied_from=copied_from,
            authoring_import_id=authoring_import_id,
            authoring_step=authoring_step,
            metadata=metadata,
        )
        content = incoming.content
        change = Change(
            added_components=content.components,
            added_values=content.values,
            copied_values=IncomingSeries.build(fields.framework_name, content.series),
        )
        async with self._engine.begin() as connection:
            at_start = await read_inserted_row_counts(connection)
            project_id = await share_project_row(connection, network.project_name)
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(network.project_name))
            network_id = await _create_network(connection, project_id, network, fields.created_at)
            row = await _create_first_version(connection, network_id, fields)
            await write_change(connection, network_id, FIRST_VERSION, fields.framework_name, change)
            await write_first_keyframe(connection, network_id, FIRST_VERSION, row.keyframe_id)
            at_end = await read_inserted_row_counts(connection)
        await update_statistics(self._engine, list_tables_to_analyze(at_start, at_end))
        logger.info("created network %r (project %r)", network.name, network.project_name)
        return build_version_info(row)

    async def update(
        self,
        key: NetworkKey,
        content: VersionContent,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
        restored_from: VersionId | None = None,
    ) -> VersionInfo:
        validate_update_arguments(content, status, parent_version_id, expected_version_id)
        validate_version_text(title, description)
        request = UpdateRequest(
            key, content, title, status, description, expected_version_id, restored_from
        )
        async with self._build_attempt_lock(request):
            if isinstance(content, SolveResult | InputsChange):
                replayed = await self._find_replayed_version(key, content.authored_by.attempt_id)
                if replayed is not None:
                    return build_version_info(replayed)
            written = await self._write_version_through_staging(request, parent_version_id)
        logger.info(
            "saved version %d of network %r (project %r)",
            written.version_number,
            key.name,
            key.project,
        )
        return build_version_info(written)

    async def write_series(
        self,
        key: NetworkKey,
        change: SeriesChange,
        title: str,
        *,
        components_change: ComponentsChange | None = None,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> SeriesWriteResult:
        validate_version_text(title, description)
        request = UpdateRequest(
            key,
            change,
            title,
            None,
            description,
            expected_version_id,
            None,
            components_change if holds_changes(components_change) else None,
        )
        staged = await asyncio.to_thread(write_staged_content, self._attachment, key, change)
        try:
            written = await self._write_series_in_one_transaction(request, staged)
        finally:
            await self._discard_staged(staged)
        logger.info(
            "%s version %d of network %r (project %r)",
            "saved" if written.created else "a series change changed nothing; kept",
            written.version.version_number,
            key.name,
            key.project,
        )
        return written

    async def _write_series_in_one_transaction(
        self, request: UpdateRequest, staged: Staged | None
    ) -> SeriesWriteResult:
        assert staged is not None
        async with self._engine.begin() as connection:
            at_start = await read_inserted_row_counts(connection)
            written = await self._write_series_version(connection, request, staged)
            at_end = await read_inserted_row_counts(connection)
        await update_statistics(self._engine, list_tables_to_analyze(at_start, at_end))
        return written

    async def _write_series_version(
        self, connection: AsyncConnection, request: UpdateRequest, staged: Staged
    ) -> SeriesWriteResult:
        network = await _lock_network(connection, request.key)
        parent = await _get_version_at(connection, request.key, network, VersionId.LATEST)
        against = await build_series_change(connection, parent, request, staged)
        if not against.changed and request.components_change is None:
            return SeriesWriteResult(
                build_version_info(parent.row), False, against.changed, against.unchanged
            )
        _validate_expected_version(request.key, request.expected_version_id, network)
        written = await create_version(
            connection, request.key, parent, against.fields, against.change, limits=self._limits
        )
        if not await update_current_version(
            connection, network, written, network.current_version_number
        ):
            _raise_version_conflict(request.key, request.expected_version_id, network)
        if self._is_keyframe_due(_Written(written, is_new=True)):
            await write_keyframe(connection, written, build_child_lineage(parent.lineage, written))
        return SeriesWriteResult(
            build_version_info(written), True, against.changed, against.unchanged
        )

    @asynccontextmanager
    async def _build_attempt_lock(self, request: UpdateRequest) -> AsyncIterator[None]:
        """Calls that publish one attempt run one at a time, because they stage, move and
        discard rows under one staging key."""
        content = request.content
        if not isinstance(content, SolveResult | InputsChange):
            yield
            return
        key = build_attempt_staging_key(request.key, content.authored_by.attempt_id)
        async with self._attempt_locks.build_lock(key):
            yield

    async def _write_version_through_staging(
        self, request: UpdateRequest, parent_version_id: VersionId
    ) -> Row[Any]:
        staged = await asyncio.to_thread(
            write_staged_content, self._attachment, request.key, request.content
        )
        try:
            return await self._write_version(request, parent_version_id, staged)
        finally:
            await self._discard_staged(staged)

    async def _find_replayed_version(self, key: NetworkKey, attempt_id: str) -> Row[Any] | None:
        """Before the handover is read, which a replay need not find again."""
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            return await _find_attempt_version(connection, network.network_id, attempt_id)

    async def _write_version(
        self, request: UpdateRequest, parent_version_id: VersionId, staged: Staged | None
    ) -> Row[Any]:
        try:
            return await self._write_version_in_one_transaction(request, parent_version_id, staged)
        except IntegrityError as refusal:
            if not isinstance(
                request.content, SolveResult | InputsChange
            ) or not _is_an_unknown_run(refusal):
                raise
            run_id = request.content.authored_by.run_id
            raise_logged(logger, RunNotFoundError(run_id), refusal)

    async def _write_version_in_one_transaction(
        self, request: UpdateRequest, parent_version_id: VersionId, staged: Staged | None
    ) -> Row[Any]:
        prepared = await self._build_change_before_locking(request, parent_version_id)
        async with self._engine.begin() as connection:
            at_start = await read_inserted_row_counts(connection)
            network = await _lock_network(connection, request.key)
            parent = await _get_version_at(connection, request.key, network, parent_version_id)
            written = await _write_version(
                connection, network, parent, request, staged, prepared, limits=self._limits
            )
            if self._is_keyframe_due(written):
                lineage = build_child_lineage(parent.lineage, written.row)
                await write_keyframe(connection, written.row, lineage)
            at_end = await read_inserted_row_counts(connection)
        await update_statistics(self._engine, list_tables_to_analyze(at_start, at_end))
        return written.row

    async def _build_change_before_locking(
        self, request: UpdateRequest, parent_version_id: VersionId
    ) -> _PreparedChange | None:
        """Holds no lock while it compares, so neither a read nor another save waits for it. A
        version's rows never change while it exists, and the save checks under its lock that
        the parent is still the one this change was built on."""
        if not isinstance(request.content, NetworkModel):
            return None
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, request.key)
            parent = await _get_version_at(connection, request.key, network, parent_version_id)
        _validate_expected_version(request.key, request.expected_version_id, network)
        async with self._engine.connect() as connection:
            change, fields = await build_model_change(connection, parent, request, request.content)
        return _PreparedChange(network.network_id, parent.row.version_number, change, fields)

    def _is_keyframe_due(self, written: _Written) -> bool:
        is_due = written.row.changes_since_keyframe >= self._keyframe_interval
        return written.is_new and is_due

    async def _discard_staged(self, staged: Staged | None) -> None:
        """The move takes a version's rows out of the staging table itself; this clears
        what a failed save left there."""
        if staged is None:
            return
        async with self._engine.begin() as connection:
            await discard_staged_rows(connection, staged.staging_key)

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        rows = await self._read_version_without_series(key, version_id)
        topology = build_version_to_write(rows.build_document(key), HANDOVER_INLINE_LIMIT).document
        series = [row.row_id for row in rows.parameters if row.value_kind == SERIES]
        try:
            await asyncio.to_thread(
                write_handover_objects, self._attachment, handover, topology, series
            )
            await self._validate_still_held(key, rows.found)
        except Exception:
            handover.discard()
            raise
        logger.debug("wrote the input handover for network %r (project %r)", key.name, key.project)

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return await self._write_selected_series(
            key, target, version_id, selection, are_outputs=False
        )

    async def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        """The arrays are unnested in the attached database, so none of a stored number
        becomes a Python object. This warehouse keeps no measure, so a plan that names one
        is refused rather than answered as a formula holding no cell, after the read that
        says whether the network and the version are there at all."""
        rows = await self._read_series_rows(key, version_id, None)
        if any(leaf.is_measure for leaf in plan.stored):
            raise_logged(logger, RunValuesNotKeptError(key))
        wanted = build_series_components(plan)
        selected = [
            row.row_id
            for row in (*rows.list_series(are_outputs=False), *rows.list_series(are_outputs=True))
            if _is_read_by(wanted, _build_series_identity(row))
        ]
        answer = await asyncio.to_thread(
            read_expression_aggregate, self._attachment, plan, selected
        )
        await self._validate_still_held(key, rows.found)
        validate_no_zero_divisor(plan, answer)
        return ExpressionAggregate(rows.build_record(key), answer.cells)

    async def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return await self._write_selected_series(
            key, target, version_id, selection, are_outputs=True
        )

    async def _write_selected_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        version_id: VersionId | None,
        selection: SeriesSelection | None,
        *,
        are_outputs: bool,
    ) -> SeriesIndex:
        rows = await self._read_series_rows(key, version_id, selection)
        held = rows.list_series(are_outputs=are_outputs)
        if not are_outputs and selection is not None and selection.includes_results:
            held = [*held, *rows.list_series(are_outputs=True)]
        selected = [
            row
            for row in held
            if selection is None or selection.is_selected(_build_series_identity(row))
        ]
        window = build_window(selection)
        try:
            await asyncio.to_thread(
                copy_series, self._attachment, target, [row.row_id for row in selected], window
            )
            await self._validate_still_held(key, rows.found)
        except Exception:
            target.discard()
            raise
        return SeriesIndex(rows.build_record(key), _build_held_series_from_rows(selected))

    async def _validate_still_held(self, key: NetworkKey, found: VersionAt) -> None:
        """A copy runs after its read's transaction ends, so a delete in between takes rows
        the copy then lacks, or hides the network for a scheduled job to take them. Neither a
        deleted version nor a hidden network comes back, and a version number is never given
        again."""
        number = found.row.version_number
        statement = (
            select(VERSION.c.version_number)
            .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
            .where(VERSION.c.network_id == found.row.network_id, VERSION.c.version_number == number)
            .where(NETWORK.c.project_id.is_not(None))
        )
        async with self._engine.connect() as connection:
            held = (await connection.execute(statement)).first()
        if held is None:
            raise_logged(logger, VersionNotFoundError(key, VersionId(str(number))))

    async def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates:
        rows = await self._read_series_rows(key, version_id, selection)
        held = rows.list_series(are_outputs=False)
        if selection is not None and selection.includes_results:
            held = [*held, *rows.list_series(are_outputs=True)]
        selected = [
            row
            for row in held
            if row.length
            and (selection is None or selection.is_selected(_build_series_identity(row)))
        ]
        found = await self._read_aggregates_of(selected, aggregates)
        await self._validate_still_held(key, rows.found)
        return SeriesAggregates(rows.build_record(key), found)

    async def _read_aggregates_of(
        self, selected: Sequence[Row[Any]], aggregates: Sequence[SeriesAggregate]
    ) -> dict[SeriesIdentity, dict[SeriesAggregate, float | None]]:
        if not selected or not aggregates:
            return {}
        statement = build_series_aggregates_query(
            [row.row_id for row in selected], list(aggregates)
        )
        async with self._engine.connect() as connection:
            found = (await connection.execute(statement)).all()
        return {
            _build_series_identity(row): {
                aggregate: as_finite_aggregate(row._mapping[AGGREGATE_LABELS[aggregate]])
                for aggregate in aggregates
            }
            for row in found
        }

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        rows = await self._read_series_rows(key, version_id, None)
        return SeriesIndex(rows.build_record(key), rows.list_held_series(are_outputs=False))

    async def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        rows = await self._read_series_rows(key, version_id, None)
        return SeriesIndex(rows.build_record(key), rows.list_held_series(are_outputs=True))

    async def _read_series_rows(
        self, key: NetworkKey, version_id: VersionId | None, selection: SeriesSelection | None
    ) -> _SeriesRows:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            record = await _get_record_row(connection, key, network, version_id)
            narrowed = _build_value_selection(selection, build_network_record(key, record))
            parameters = await connection.execute(
                build_parameter_values_query(found.lineage, narrowed)
            )
            return _SeriesRows(found, list(parameters), record)

    async def _read_version_without_series(
        self, key: NetworkKey, version_id: VersionId | None
    ) -> _VersionRows:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            components = await connection.execute(
                build_rows_in_version_query(COMPONENTS, found.lineage)
            )
            scalars, parameters = await _read_values(connection, found, ValueSelection())
            record = await _get_record_row(connection, key, network, version_id)
            return _VersionRows(found, list(components), scalars, parameters, record)

    async def _read_page_without_series(
        self, key: NetworkKey, version_id: VersionId | None, components: ComponentSelection
    ) -> _VersionRows:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            record = await _get_record_row(connection, key, network, version_id)
            stored_types = {
                component_type
                for component_type in build_network_record(key, record).component_counts
                if components.is_type_selected(component_type)
            }
            held = await connection.execute(
                build_components_of_types_query(found.lineage, stored_types)
            )
            by_key = {ComponentKey(row.name, row.component_type): row for row in held}
            page = components.build_page(by_key)
            # Every component of the types is on the page, so the types alone select them.
            is_whole = len(page.keys) == len(by_key)
            selection = ValueSelection(stored_types, None if is_whole else page.keys)
            scalars, parameters = await _read_values(connection, found, selection)
        return _VersionRows(
            found,
            [by_key[component] for component in page.keys],
            scalars,
            parameters,
            record,
            page.total,
        )

    async def _read_columns_without_series(
        self, key: NetworkKey, version_id: VersionId | None, components: ColumnSelection
    ) -> _VersionRows:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            record = await _get_record_row(connection, key, network, version_id)
            columns = {
                component_type: selected
                for component_type in build_network_record(key, record).component_counts
                if (selected := components.find_type_columns(component_type)) is not None
            }
            held = await connection.execute(
                build_components_of_types_query(found.lineage, columns.keys())
            )
            selection = ValueSelection(columns.keys(), None, columns)
            scalars, parameters = await _read_values(connection, found, selection)
        return _VersionRows(found, list(held), scalars, parameters, record)

    async def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument:
        if components is None:
            rows = await self._read_version_without_series(key, version_id)
        elif isinstance(components, ColumnSelection):
            rows = await self._read_columns_without_series(key, version_id, components)
        else:
            rows = await self._read_page_without_series(key, version_id, components)
        try:
            document = rows.build_document(key)
        except KeyError as unreadable:
            raise_logged(
                logger, CorruptRecordError(_build_record_identity(key, rows.found)), unreadable
            )
        total = rows.component_total
        if isinstance(components, ColumnSelection):
            document, total = build_column_document(document, components)
        return NetworkDocument(
            rows.build_record(key), document, rows.list_held_series(are_outputs=False), total
        )

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            rows = await _read_rows_without_series(connection, found)
        try:
            model = await self._load_model(key, rows)
        except (KeyError, TypeError, ValueError) as unreadable:
            await self._validate_still_held(key, found)
            raise_logged(logger, CorruptRecordError(_build_record_identity(key, found)), unreadable)
        return NetworkVersion(network=model, version=build_version_info(found.row))

    async def _load_model(self, key: NetworkKey, rows: _RowsWithoutSeries) -> NetworkModel:
        """Reads the series outside the network lock, as a handover's copy does: a version's
        rows never change while it exists, so only a delete meanwhile can leave one out. Each
        part goes into the model before the next is read. Raises KeyError, TypeError or
        ValueError for rows no model can be built from."""
        held = [
            build_series_in_version(row)
            for row in rows.values
            if row.value_kind == SERIES and row.length
        ]
        awaiting = await asyncio.to_thread(_parse_rows_awaiting_series, key, rows)
        async with self._engine.connect() as connection:
            for part in list_parts(held):
                found = await read_series_part(connection, part)
                await asyncio.to_thread(_add_series_part, awaiting, found)
        return await asyncio.to_thread(awaiting.build_network)

    async def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        stored = await self.get_version(network.network_key, version_id=version_id)
        return build_network_diff(stored.network, network, log=logger)

    async def get_record(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkRecord:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            row = await _get_record_row(connection, key, network, version_id)
        return build_network_record(key, row)

    async def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        wanted = {
            ComponentKey(component_type=normalise_type_name(held.component_type), name=held.name)
            for held in keys
        }
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            if not wanted:
                return []
            await connection.execute(text(_references.FORCE_CUSTOM_PLAN))
            await connection.execute(text(_references.HASH_THE_ANTI_JOIN))
            rows = (
                await connection.execute(
                    _references.build_held_component_keys_query(found.lineage, sorted(wanted))
                )
            ).all()
        return [ComponentKey(component_type=row.component_type, name=row.name) for row in rows]

    async def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            rules = build_component_reference_rules(found.row.framework_name)
            if rules.is_empty:
                return []
            await connection.execute(text(_references.FORCE_CUSTOM_PLAN))
            await connection.execute(text(_references.HASH_THE_ANTI_JOIN))
            held = [
                *await self._read_unresolved(
                    connection, found.lineage, rules, rules.named, strength, _NAMED
                ),
                *await self._read_unresolved(
                    connection, found.lineage, rules, rules.grown, strength, _GROWN
                ),
                *await self._read_unresolved_with_a_chosen_type(
                    connection, found.lineage, rules, strength
                ),
            ]
        logger.debug(
            "read %d unresolved reference(s) of network %r (project %r)",
            len(held),
            key.name,
            key.project,
        )
        return sorted(held)

    async def _read_unresolved(
        self,
        connection: AsyncConnection,
        lineage: Lineage,
        rules: ComponentReferenceRules,
        held: Sequence[ComponentReferenceRule],
        strength: ReferenceStrength | None,
        build_query: _UnresolvedQueryBuilder,
    ) -> list[UnresolvedReference]:
        if not any(rule.target_keys for rule in held):
            # Every rule of this group takes its target type from another field, and a rule
            # table of no rows is a `VALUES ()` that PostgreSQL refuses.
            return []
        answered = await connection.execute(build_query(lineage, rules, strength))
        return [
            UnresolvedReference(
                held[row.rule_index].referrer_type,
                row.component_name,
                row.attribute,
                row.text_value,
                held[row.rule_index].target_types,
                held[row.rule_index].strength,
            )
            for row in answered
        ]

    async def _read_unresolved_with_a_chosen_type(
        self,
        connection: AsyncConnection,
        lineage: Lineage,
        rules: ComponentReferenceRules,
        strength: ReferenceStrength | None,
    ) -> list[UnresolvedReference]:
        found: list[UnresolvedReference] = []
        for rule in _references.list_rules_with_a_chosen_type(rules):
            if strength is not None and rule.strength is not strength:
                continue
            answered = await connection.execute(
                _references.build_chosen_type_unresolved_query(lineage, rule, rules.catalogue)
            )
            found.extend(self._build_chosen_type_answers(rule, answered))
        for rule_index, rule in _references.list_grown_rules_with_a_chosen_type(rules):
            if strength is not None and rule.strength is not strength:
                continue
            answered = await connection.execute(
                _references.build_grown_chosen_type_unresolved_query(
                    lineage, rules, rule_index, rules.catalogue
                )
            )
            found.extend(self._build_chosen_type_answers(rule, answered))
        return found

    @staticmethod
    def _build_chosen_type_answers(
        rule: ComponentReferenceRule, answered: Iterable[Any]
    ) -> Iterator[UnresolvedReference]:
        """The target type comes from the row, because the companion field chose it."""
        return (
            UnresolvedReference(
                rule.referrer_type,
                row.component_name,
                row.attribute,
                row.text_value,
                (row.chosen_type,),
                rule.strength,
            )
            for row in answered
        )

    async def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        raise_logged(logger, RunValuesNotKeptError(key))

    async def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        raise_logged(logger, RunValuesNotKeptError(key))

    async def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None:
        raise_logged(logger, RunValuesNotKeptError(key))

    async def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None:
        if not figures:
            return
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            # The merge is the statement's own, not a Python one over a row this read: the
            # column keeps every key no caller named.
            await connection.execute(
                update(VERSION)
                .where(
                    VERSION.c.network_id == found.row.network_id,
                    VERSION.c.version_number == found.row.version_number,
                )
                .values(metadata=VERSION.c.metadata.concat(cast(dict(figures), JSONB)))
            )
        logger.info(
            "stored %d figure(s) on version %s of network %r (project %r)",
            len(figures),
            version_id,
            key.name,
            key.project,
        )

    async def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
        return normalise_snapshot_weightings(found.row.snapshot_weightings)

    async def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        """This backend keeps no run values, so none can move under a read. It still reads
        the version, because the port answers for a version that is there."""
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            await _get_version_at(connection, key, network, version_id)
        return ""

    async def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            # Resolved before the mapping is read, because an unknown network or version is
            # an error whatever the mapping holds.
            found = await _get_version_at(connection, key, network, version_id)
            if not answers:
                return
            await _write_query_answer_rows(connection, found, answers)
        logger.info(
            "stored %d query answer(s) on version %s of network %r (project %r)",
            len(answers),
            version_id,
            key.name,
            key.project,
        )

    async def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            statement = select(VERSION_QUERY_ANSWER.c.answer).where(
                VERSION_QUERY_ANSWER.c.network_id == found.row.network_id,
                VERSION_QUERY_ANSWER.c.version_number == found.row.version_number,
                VERSION_QUERY_ANSWER.c.digest == digest,
            )
            answer: str | None = (await connection.execute(statement)).scalar_one_or_none()
        return answer

    async def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None:
        raise_logged(logger, RunValuesNotKeptError(key))

    async def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]:
        raise_logged(logger, RunValuesNotKeptError(key))

    async def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        statement = select(VERSION).order_by(VERSION.c.version_number)
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            where = VERSION.c.network_id == network.network_id
            rows = (await connection.execute(statement.where(where))).all()
        return list_selected_versions(
            [build_version_info(row) for row in rows],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    async def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        if not await self.exists(key):
            raise_logged(logger, NetworkNotFoundError(key))
        raise_logged(logger, NetworkRenameNotSupportedError(key))

    async def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            await _validate_current_import(connection, key, expected_import_id, network)
            _validate_expected_version(key, expected_version_id, network)
            count = await connection.scalar(
                select(func.count())
                .select_from(VERSION)
                .where(VERSION.c.network_id == network.network_id)
            )
            hide = build_hide_statement().where(NETWORK.c.network_id == network.network_id)
            await connection.execute(hide)
        logger.info("deleted network %r (project %r)", key.name, key.project)
        return int(count or 0)

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            found = await _find_version_by_id(connection, key, network, version_id)
            refusal = await build_delete_refusal(connection, key, network, found.row)
            if refusal is not None:
                raise_logged(logger, refusal)
            await delete_version(connection, found.row)
        logger.info(
            "deleted version %s of network %r (project %r)", version_id, key.name, key.project
        )

    async def exists(self, key: NetworkKey) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_select_network_id(key))
            return found.first() is not None

    async def list_aliases(self) -> list[NetworkAlias]:
        return []

    async def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        page_query = build_summary_page_query(
            order, project=project, search=search, limit=limit, offset=offset
        )
        async with self._engine.connect() as connection:
            # The page and the total are two statements, so they agree only in one snapshot.
            await connection.execution_options(isolation_level="REPEATABLE READ")
            if search and (connection.dialect.server_version_info or ()) < (18,):
                return await read_casefolded_summary_page(
                    connection, order, project, search, limit, offset
                )
            rows = (await connection.execute(page_query)).all()
            total = (
                await connection.execute(build_summary_total_query(project, search))
            ).scalar_one()
        return NetworkSummaryPage(items=tuple(map(build_network_summary, rows)), total=total)

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        statement = _select_keys()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [NetworkKey(project=row._mapping[PROJECT_NAME], name=row.name) for row in rows]


def _is_an_unknown_run(refusal: IntegrityError) -> bool:
    driver_error = getattr(refusal.orig, "driver_exception", None)
    return getattr(driver_error, "constraint_name", None) == AUTHORING_RUN_FOREIGN_KEY


def _as_version_number(version_id: str) -> int | None:
    """None for an id this backend never mints, such as ``"01"`` or ``"v1"``."""
    try:
        number = int(version_id)
    except ValueError:
        return None
    if str(number) != version_id or not FIRST_VERSION <= number <= LAST_VERSION:
        return None
    return number


def _build_record_identity(key: NetworkKey, found: VersionAt) -> str:
    return f"{key.project}/{key.name} version {found.row.version_number}"


def _build_series_identity(row: Row[Any]) -> SeriesIdentity:
    return SeriesIdentity(row.component_type, row.component_name, row.attribute)


_UNCOUNTED_COMPONENT_TYPE = ""
"""``build_component_count_query`` counts no component of the empty type, so a record's
counts name every stored type but that one."""


def _build_value_selection(
    selection: SeriesSelection | None, record: NetworkRecord
) -> ValueSelection:
    """The value rows a ``SeriesSelection``'s own series can be among, as the rows to read.
    It narrows to no fewer rows than the selection keeps, and the caller's own
    ``is_selected`` still decides what the read answers.
    """
    if selection is None or _holds_text_no_stored_row_holds(selection):
        return ValueSelection()
    stored = _list_selected_types(selection, record)
    return ValueSelection(
        frozenset(stored) if selection.component_types else None,
        _list_selected_components(selection, stored) if selection.component_names else None,
        _build_selected_columns(selection, stored) if selection.attributes else None,
    )


def _holds_text_no_stored_row_holds(selection: SeriesSelection) -> bool:
    """Whether a name or an attribute holds text no stored row can hold, which PostgreSQL
    refuses as a bound value. Such a read asks for every row instead, and the caller's own
    filter leaves out the series that text names."""
    return not all(
        _is_storable_text(text) for text in (*selection.component_names, *selection.attributes)
    )


def _is_storable_text(text: str) -> bool:
    if NUL_CHARACTER in text:
        return False
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _list_selected_types(selection: SeriesSelection, record: NetworkRecord) -> list[str]:
    counted = [
        component_type
        for component_type in record.component_counts
        if selection.is_type_selected(component_type)
    ]
    if not selection.is_type_selected(_UNCOUNTED_COMPONENT_TYPE):
        return counted
    return [*counted, _UNCOUNTED_COMPONENT_TYPE]


def _list_selected_components(
    selection: SeriesSelection, stored_types: list[str]
) -> list[ComponentKey]:
    return [
        ComponentKey(component_name, component_type)
        for component_type in stored_types
        for component_name in selection.component_names
    ]


def _build_selected_columns(
    selection: SeriesSelection, stored_types: list[str]
) -> dict[str, TypeColumns]:
    return {
        component_type: TypeColumns(component_type, selection.attributes)
        for component_type in stored_types
    }


async def _read_values(
    connection: AsyncConnection, found: VersionAt, selection: ValueSelection
) -> tuple[list[Row[Any]], list[Row[Any]]]:
    scalars = await connection.execute(build_scalars_by_component_query(found.lineage, selection))
    parameters = await connection.execute(build_parameter_values_query(found.lineage, selection))
    return list(scalars), list(parameters)


def _build_metadata_with_figures(
    network: NetworkModel, document: Mapping[str, Any], limits: DuckdbLimits
) -> dict[str, Any]:
    """A first version's metadata with each figure the model answers (#2801). The model
    holds its own series here, and no run values, so a measure reads none."""
    kept = build_metadata_without_figures(document.get("metadata", {}))
    document = {**document, "metadata": kept}
    series = WrittenSeries(document, series_values=dict(network.iterate_series_values()))
    return {
        **kept,
        **build_figure_metadata(
            document,
            read_series=series.read,
            read_run_values=None,
            fills_results=network.status is NetworkStatus.SUCCEEDED,
            limits=limits,
        ),
    }


async def _read_rows_without_series(
    connection: AsyncConnection, found: VersionAt
) -> _RowsWithoutSeries:
    components = await connection.execute(build_rows_in_version_query(COMPONENTS, found.lineage))
    values = await connection.execute(build_values_in_version_without_series_query(found.lineage))
    return _RowsWithoutSeries(found, list(components), list(values))


def _parse_rows_awaiting_series(key: NetworkKey, rows: _RowsWithoutSeries) -> NetworkAwaitingSeries:
    document = build_document_without_series(key, rows.found.row, rows.components, rows.values)
    return parse_stored_network_awaiting_series(document)


def _add_series_part(awaiting: NetworkAwaitingSeries, found: SeriesBytes) -> None:
    awaiting.add_series_values(parse_series_part(found))


async def _write_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged | None,
    prepared: _PreparedChange | None,
    *,
    limits: DuckdbLimits,
) -> _Written:
    if isinstance(request.content, SolveResult | InputsChange):
        return await _write_run_version(connection, network, parent, request, staged, limits=limits)
    if isinstance(request.content, StepSave):
        return await _write_step_version(connection, network, parent, request, limits=limits)
    change, fields = await _build_person_change(connection, parent, request, staged, prepared)
    fields = replace(fields, restored_from=request.restored_from)
    written = await create_version(connection, request.key, parent, fields, change, limits=limits)
    expected = _build_expected_number(request.expected_version_id, network)
    if not await update_current_version(connection, network, written, expected):
        _raise_version_conflict(request.key, request.expected_version_id, network)
    return _Written(written, is_new=True)


def _validate_expected_version(
    key: NetworkKey, expected_version_id: VersionId | None, network: HeldNetwork
) -> None:
    """A version number is never given twice, so a current version that is not the expected
    one never becomes it."""
    expected = _build_expected_number(expected_version_id, network)
    if expected != network.current_version_number:
        _raise_version_conflict(key, expected_version_id, network)


async def _validate_current_import(
    connection: AsyncConnection,
    key: NetworkKey,
    expected_import_id: str | None,
    network: HeldNetwork,
) -> None:
    if expected_import_id is None:
        return
    found = await connection.execute(
        select(VERSION.c.authoring_import_id).where(
            VERSION.c.network_id == network.network_id,
            VERSION.c.version_number == network.current_version_number,
        )
    )
    if found.scalar_one() != expected_import_id:
        current = VersionId(str(network.current_version_number))
        raise_logged(
            logger,
            VersionConflictError(key, current, current, expected_import_id=expected_import_id),
        )


def _raise_version_conflict(
    key: NetworkKey, expected_version_id: VersionId | None, network: HeldNetwork
) -> NoReturn:
    current = VersionId(str(network.current_version_number))
    raise_logged(logger, VersionConflictError(key, expected_version_id or current, current))


async def _build_person_change(
    connection: AsyncConnection,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged | None,
    prepared: _PreparedChange | None,
) -> tuple[Change, VersionFields]:
    content = request.content
    if isinstance(content, NetworkModel):
        if _is_built_on(prepared, parent):
            assert prepared is not None
            # A version takes the time of its save, not of the read its change was built from.
            return prepared.change, replace(prepared.fields, created_at=datetime.now(UTC))
        return await build_model_change(connection, parent, request, content)
    if isinstance(content, TimestepsChange):
        return await build_sliced_change(connection, parent, request, content)
    if isinstance(content, ConstraintsChange):
        return await build_constraints_change(connection, parent, request, content)
    if isinstance(content, SnapshotWeightingsChange):
        return await build_snapshot_weightings_change(connection, parent, request, content)
    if isinstance(content, DerivedValuesChange):
        return build_derived_values_change(parent, request, content)
    if isinstance(content, ComponentsChange):
        return await build_components_change(connection, parent, request, content)
    return await build_change_without_outputs(connection, parent, request)


def _is_built_on(prepared: _PreparedChange | None, parent: VersionAt) -> bool:
    """False when another save moved the latest version, or replaced the network, since the
    change was built."""
    return (
        prepared is not None
        and prepared.network_id == parent.row.network_id
        and prepared.parent_version_number == parent.row.version_number
    )


def _build_expected_number(expected_version_id: VersionId | None, network: HeldNetwork) -> int:
    """A guard naming no version this backend mints expects a number no version holds."""
    if expected_version_id is None:
        return network.current_version_number
    return _as_version_number(expected_version_id) or 0


async def _write_run_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged | None,
    *,
    limits: DuckdbLimits,
) -> _Written:
    """A run's save never conflicts: it takes the current version only while its parent
    still holds it, and otherwise stays in the history."""
    assert isinstance(request.content, SolveResult | InputsChange)
    attempt = request.content.authored_by
    replayed = await _find_attempt_version(connection, network.network_id, attempt.attempt_id)
    if replayed is not None:
        return _Written(replayed, is_new=False)
    change, fields = await _build_run_change(connection, parent, request, staged)
    authored = replace(
        fields,
        authoring_run_id=attempt.run_id,
        authoring_attempt_id=attempt.attempt_id,
        restored_from=request.restored_from,
    )
    written = await create_version(connection, request.key, parent, authored, change, limits=limits)
    await update_current_version(connection, network, written, parent.row.version_number)
    return _Written(written, is_new=True)


async def _write_step_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    request: UpdateRequest,
    *,
    limits: DuckdbLimits,
) -> _Written:
    """Follows the rule of a run's save, with the step in place of the attempt."""
    assert isinstance(request.content, StepSave)
    step = request.content.authored_by
    replayed = await _find_step_version(connection, network.network_id, step)
    if replayed is not None:
        return _Written(replayed, is_new=False)
    change, fields = await build_model_change(connection, parent, request, request.content.network)
    authored = replace(fields, authoring_step=step, restored_from=request.restored_from)
    written = await create_version(connection, request.key, parent, authored, change, limits=limits)
    await update_current_version(connection, network, written, parent.row.version_number)
    return _Written(written, is_new=True)


async def _find_step_version(
    connection: AsyncConnection, network_id: int, step: AuthoringStep
) -> Row[Any] | None:
    # The first version names the step that created the network, but no step save wrote it.
    statement = select(VERSION).where(
        VERSION.c.network_id == network_id,
        VERSION.c.authoring_workflow_run_id == step.workflow_run_id,
        VERSION.c.authoring_step_key == step.step_key,
        VERSION.c.version_number != FIRST_VERSION,
    )
    return (await connection.execute(statement)).first()


async def _build_run_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, staged: Staged | None
) -> tuple[Change, VersionFields]:
    if staged is None:
        return await build_change_without_outputs(connection, parent, request)
    if isinstance(request.content, InputsChange):
        return await build_inputs_change(connection, parent, request, staged)
    return await build_solved_change(connection, parent, request, staged)


async def _find_attempt_version(
    connection: AsyncConnection, network_id: int, attempt_id: str
) -> Row[Any] | None:
    statement = select(VERSION).where(
        VERSION.c.network_id == network_id, VERSION.c.authoring_attempt_id == attempt_id
    )
    return (await connection.execute(statement)).first()


async def _write_query_answer_rows(
    connection: AsyncConnection, found: VersionAt, answers: Mapping[str, str]
) -> None:
    rows = [
        {
            "network_id": found.row.network_id,
            "version_number": found.row.version_number,
            "digest": digest,
            "answer": answer,
        }
        for digest, answer in answers.items()
    ]
    statement = insert_or_update(VERSION_QUERY_ANSWER).values(rows)
    await connection.execute(
        statement.on_conflict_do_update(
            index_elements=[
                VERSION_QUERY_ANSWER.c.network_id,
                VERSION_QUERY_ANSWER.c.version_number,
                VERSION_QUERY_ANSWER.c.digest,
            ],
            # The write order as well, so a digest written again counts as the newest.
            set_={
                "answer": statement.excluded.answer,
                "write_order": statement.excluded.write_order,
            },
        )
    )
    await _delete_the_answers_over_the_cap(connection, found)


async def _delete_the_answers_over_the_cap(connection: AsyncConnection, found: VersionAt) -> None:
    of_this_version = (
        VERSION_QUERY_ANSWER.c.network_id == found.row.network_id,
        VERSION_QUERY_ANSWER.c.version_number == found.row.version_number,
    )
    kept = (
        select(VERSION_QUERY_ANSWER.c.digest)
        .where(*of_this_version)
        .order_by(VERSION_QUERY_ANSWER.c.write_order.desc())
        .limit(MAX_STORED_ANSWERS_FOR_A_VERSION)
        .scalar_subquery()
    )
    await connection.execute(
        delete(VERSION_QUERY_ANSWER).where(
            *of_this_version, VERSION_QUERY_ANSWER.c.digest.not_in(kept)
        )
    )


async def _get_version_at(
    connection: AsyncConnection,
    key: NetworkKey,
    network: HeldNetwork,
    version_id: VersionId | None,
) -> VersionAt:
    number = _resolve_version_number(key, network, version_id)
    found = await find_version(connection, network.network_id, number)
    if found is None:
        _raise_version_not_found(key, version_id)
    return found


async def _find_version_by_id(
    connection: AsyncConnection, key: NetworkKey, network: HeldNetwork, version_id: VersionId
) -> VersionAt:
    """Unlike a read, ``latest`` names no version here."""
    number = _as_version_number(version_id)
    found = None if number is None else await find_version(connection, network.network_id, number)
    if found is None:
        raise_logged(logger, VersionNotFoundError(key, version_id))
    return found


async def _get_record_row(
    connection: AsyncConnection,
    key: NetworkKey,
    network: HeldNetwork,
    version_id: VersionId | None,
) -> Row[Any]:
    number = _resolve_version_number(key, network, version_id)
    statement = build_network_record_query(network.network_id, number)
    row: Row[Any] | None = (await connection.execute(statement)).first()
    if row is None:
        _raise_version_not_found(key, version_id)
    return row


def _resolve_version_number(
    key: NetworkKey, network: HeldNetwork, version_id: VersionId | None
) -> int:
    if version_id is None or version_id == VersionId.LATEST:
        return network.current_version_number
    number = _as_version_number(version_id)
    if number is None:
        _raise_version_not_found(key, version_id)
    return number


def _raise_version_not_found(key: NetworkKey, version_id: VersionId | None) -> NoReturn:
    raise_logged(logger, VersionNotFoundError(key, version_id or VersionId.LATEST))


def _select_keys() -> Select[Any]:
    return (
        select(PROJECT.c.name.label(PROJECT_NAME), NETWORK.c.name)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .order_by(PROJECT.c.name.collate(BYTE_ORDER), NETWORK.c.name.collate(BYTE_ORDER))
    )


def _select_network_id(key: NetworkKey) -> Select[Any]:
    return (
        select(NETWORK.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .where(PROJECT.c.name == key.project, NETWORK.c.name == key.name)
    )


async def _lock_network(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
    """For a write: two writes to one network take their version numbers in turn."""
    return await _get_locked_network(connection, key, _build_network_row_query().with_for_update())


async def _lock_network_for_read(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
    """For a read: no write changes the network, and no rename moves its project, until
    the read's transaction ends."""
    held = _build_network_row_query().with_for_update(read=True)
    return await _get_locked_network(connection, key, held)


def _build_network_row_query() -> Select[Any]:
    return select(NETWORK.c.network_id, NETWORK.c.current_version_number)


async def _get_locked_network(
    connection: AsyncConnection, key: NetworkKey, statement: Select[Any]
) -> HeldNetwork:
    project_id = await share_project_row(connection, key.project)
    row = None
    if project_id is not None:
        where = (NETWORK.c.project_id == project_id, NETWORK.c.name == key.name)
        row = (await connection.execute(statement.where(*where))).first()
    if row is None:
        raise_logged(logger, NetworkNotFoundError(key))
    return HeldNetwork(row.network_id, row.current_version_number)


async def _create_network(
    connection: AsyncConnection, project_id: int, network: NetworkModel, created_at: datetime
) -> int:
    statement = (
        insert_or_ignore(NETWORK)
        .values(project_id=project_id, name=network.name, created_at=created_at)
        .values(current_version_number=FIRST_VERSION, last_version_number=FIRST_VERSION)
        .values(current_created_at=created_at)
        .on_conflict_do_nothing(index_elements=[NETWORK.c.project_id, NETWORK.c.name])
        .returning(NETWORK.c.network_id)
    )
    network_id: int | None = (await connection.execute(statement)).scalar()
    if network_id is None:
        raise_logged(logger, NetworkAlreadyExistsError(network.network_key))
    return network_id


async def _create_first_version(
    connection: AsyncConnection, network_id: int, fields: VersionFields
) -> Row[Any]:
    """The first version is its own keyframe."""
    keyframe_id = await create_keyframe(connection, network_id, FIRST_VERSION)
    statement = (
        insert(VERSION)
        .values(network_id=network_id, version_number=FIRST_VERSION, ancestors=[FIRST_VERSION])
        .values(keyframe_id=keyframe_id, changes_since_keyframe=0)
        .values(serialize_version_fields(fields))
        .returning(*VERSION.c)
    )
    return (await connection.execute(statement)).one()


def _is_read_by(wanted: Mapping[tuple[str, str], frozenset[str]], identity: SeriesIdentity) -> bool:
    """Whether a leaf of the plan reads this series, by its component as well as its type
    and attribute. The component matters here: a formula over one generator of thousands
    would otherwise send the database every generator's array to answer over one."""
    names = wanted.get((identity.component_type.strip().lower(), identity.attribute))
    return names is not None and identity.component_name in names
