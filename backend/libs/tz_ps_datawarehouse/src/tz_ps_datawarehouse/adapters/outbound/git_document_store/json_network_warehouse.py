"""JSON-file NetworkWarehouse adapter: one directory per network, at
``<root>/projects/<project-segment>/networks/<name-slug>/``, holding a
``network.json`` document and the parquet partitions that document names.

No version history, and no version genealogy at all: ``update()`` overwrites
the stored network in place, last-write-wins, with no optimistic-concurrency
check on ``parent_version_id``. An ``expected_version_id`` is checked, against the
record's version id, under the record lock. A later, git-backed adapter is where real
history and conflict detection land; this one lets a project be persisted
today without waiting for that. The Protocol's version-history surface
(``parent_version_id``, ``list_versions``, ``delete_version``) is honoured
literally under that constraint: there is always at most one version, so
``list_versions`` returns at most one - none at all when a filter excludes it,
which ``solved=True``, ``run_id=`` and ``parent_version_id=`` always do here,
the stored version carrying no authoring run and no parent - and
``delete_version`` always raises: either the version given doesn't exist, or it
does and it's the only one (``LastVersionError``). ``title``, ``description``,
``parent_version_id`` and the ``authored_by`` of a ``SolveResult`` or a ``StepSave`` are
accepted (the Protocol requires them) but never stored or echoed back - ``version_number``
is always 1, ``parent_version_id`` is always ``None``, and ``title``/``description`` are
always ``""``. An ``authoring_import_id`` or an ``authoring_step`` that ``add`` is given is
kept until the next write, so an import or a workflow step replayed after its save finds
the network it saved.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from collections.abc import Set as AbstractSet
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import partial
from os import link
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from typing import Any
from uuid import uuid4

from tz_ps_expression_sql import AggregatePlan
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentSelection,
    CopiedFrom,
    FloatArray,
    MeasureFailure,
    NetworkAlias,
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
    UnresolvedReference,
    VersionId,
    VersionInfo,
    build_document_with_constraints,
    build_document_with_derived_values,
    document_without_results,
    list_parameters_without_results,
)
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.snapshot_weightings import (
    SnapshotWeightings,
    build_document_with_snapshot_weightings,
    normalise_snapshot_weightings,
)
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound import _document_references
from tz_ps_datawarehouse.adapters.outbound._components_change import (
    build_document_of_a_components_change,
    build_parent_holdings,
    build_replaced_series,
    holds_changes,
    is_kept_in_place,
    list_renamed_series,
    validate_components_change,
)
from tz_ps_datawarehouse.adapters.outbound._diffing import build_network_diff
from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
    validate_no_zero_divisor,
)
from tz_ps_datawarehouse.adapters.outbound._figures import WrittenSeries
from tz_ps_datawarehouse.adapters.outbound._handover_codec import (
    read_topology,
    write_both_objects,
)
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.adapters.outbound._query_answers import build_kept_answers
from tz_ps_datawarehouse.adapters.outbound._run_values import (
    copy_run_values,
    read_computed_measures,
    read_measure_failures,
    read_run_value_names,
    read_run_value_table,
    write_measure_failures,
    write_merged_run_values,
)
from tz_ps_datawarehouse.adapters.outbound._series_change_validation import ValidatedSeriesReader
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    SeriesReader,
    StoredSeries,
    build_document_with_kept_timesteps,
    build_window,
    parse_partition_pairs,
)
from tz_ps_datawarehouse.adapters.outbound._series_comparison import read_series_comparison
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    build_document_group_plan,
    read_parquet_series_lengths,
)
from tz_ps_datawarehouse.adapters.outbound._solved_document import (
    ChangedInputsReader,
    build_document_with_changed_inputs,
    build_solved_document,
    build_solved_document_with_changed_inputs,
)
from tz_ps_datawarehouse.adapters.outbound._stored_project import (
    ProjectTally,
    build_project_tallies,
)
from tz_ps_datawarehouse.adapters.outbound._summaries import (
    build_network_summary,
    build_summary_page,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _json_network_rename,
    _json_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    VersionFiles,
    read_expression_aggregate,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_network_rename import (
    NetworkRenameIntent,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_document import (
    build_network_document,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_aggregates_path,
    build_fresh_run_values_name,
    build_fresh_series_name,
    build_network_record_path,
    build_run_values_path,
    build_series_directory,
    discard_aggregates_except,
    discard_run_values_except,
    discard_series_except,
    discard_views,
    list_network_record_paths,
    list_series_directories,
    record_lock,
    record_lock_if_present,
    write_atomically,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    has_json_project,
    project_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    build_selected_inputs,
    build_selected_outputs,
    list_held_outputs,
    write_selected_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    StoredAggregates,
    holds_distinct_counts,
    read_selected_aggregates,
    write_proven_aggregates,
    write_stored_aggregates,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    AUTHORING_IMPORT_KEY,
    AUTHORING_STEP_KEY,
    QUERY_ANSWERS_KEY,
    RUN_VALUES_BY_LABEL_KEY,
    RUN_VALUES_KEY,
    SERIES_KEY,
    VERSION_KEY,
    SplitRecord,
    StoredNetwork,
    build_query_answers_entry,
    build_record,
    build_split_record,
    build_unsplit_record,
    find_run_values_key,
    find_run_values_name,
    parse_authoring_step,
    read_network_document,
    read_query_answers,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.figure_metadata import build_document_with_figures, build_figure_metadata
from tz_ps_datawarehouse.warehouse import (
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    ExpressionAggregate,
    InputsChange,
    NetworkWarehouse,
    SeriesChange,
    SeriesWriteResult,
    SnapshotWeightingsChange,
    SolveResult,
    StepSave,
    TimestepsChange,
    VersionContent,
    build_network_as_written,
    build_network_without_figures,
    build_whole_network_to_write,
    list_selected_versions,
    validate_network_name,
    validate_update_arguments,
    validate_version_text,
)

logger = logging.getLogger(__name__)

_SCRATCH_RUN_VALUES = "run-values.parquet"
"""Where the run values are copied to be read, outside the record's own directory."""


@dataclass(frozen=True)
class _NewVersion:
    """What one call to update makes the stored version hold."""

    key: NetworkKey
    content: VersionContent | SeriesChange
    status: NetworkStatus | None
    components_change: ComponentsChange | None = None
    """The components change a series change is written with."""

    @property
    def components(self) -> ComponentsChange | None:
        if isinstance(self.content, ComponentsChange):
            return self.content
        return self.components_change

    @property
    def removed_series(self) -> frozenset[SeriesIdentity]:
        if isinstance(self.content, SeriesChange):
            return self.content.removed_series
        return frozenset()

    @property
    def kept_timesteps(self) -> tuple[int, ...] | None:
        if isinstance(self.content, TimestepsChange):
            return self.content.keep_indices
        return None

    @property
    def whole_network(self) -> NetworkModel | None:
        if isinstance(self.content, StepSave):
            return self.content.network
        if isinstance(self.content, NetworkModel):
            return self.content
        return None

    def find_network_as_written(self) -> NetworkModel | None:
        """The model this write stores, for a write that holds a whole network, and None
        for every other form. The document of such a write is this model serialized."""
        network = self.whole_network
        if network is None:
            return None
        return build_whole_network_to_write(self.key, network, self.status)

    @property
    def series_values(self) -> dict[SeriesIdentity, FloatArray]:
        network = self.whole_network
        return {} if network is None else dict(network.iterate_series_values())

    @property
    def series_sources(self) -> dict[SeriesIdentity, SeriesIdentity]:
        components = self.components
        return {} if components is None else list_renamed_series(components)

    @property
    def run_values(self) -> StoredObject | None:
        if isinstance(self.content, SolveResult) and self.content.handover is not None:
            return self.content.handover.run_values
        return None


def _holds_results(document: Mapping[str, Any]) -> bool:
    """Whether this write brings the results a result figure reads."""
    return str(document.get("status")) == NetworkStatus.SUCCEEDED.value


def _write_carried_files(held: StoredSeries, destination: Path, carried: Collection[str]) -> None:
    """A hard link, so a partition file the save did not change is not copied. No write
    ever changes a stored file in place, so two records may share one inode; a filesystem
    that refuses the link gets a copy."""
    for name in carried:
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            link(held.build_path(name), target)
        except FileExistsError:
            raise
        except OSError:
            copyfile(held.build_path(name), target)


def _copy_run_values(path: Path, run_values: StoredObject | Path | None) -> str | None:
    """The fresh name the record's run values were copied to, or None when it has none."""
    name = build_fresh_run_values_name()
    if not copy_run_values(run_values, build_run_values_path(path, name)):
        return None
    return name


@dataclass(frozen=True)
class ParentSeriesLayout:
    """What a commit holds under its series directory: every file name, and every parquet
    series by the number of values it holds."""

    files: frozenset[str]
    series_lengths: Mapping[SeriesIdentity, int]

    def is_held_by(self, document: Mapping[str, Any], file_names: AbstractSet[str]) -> bool:
        """Whether a record holds this layout, so each file of a name holds the rows the
        commit's file of that name holds. The series are compared as well as the names: a
        record written under another inline limit holds a series in its document instead,
        and its file of that name then has no row for it."""
        return file_names == self.files and read_parquet_series_lengths(document) == (
            self.series_lengths
        )


class JsonNetworkWarehouse(NetworkWarehouse):
    @property
    def keeps_history(self) -> bool:
        return False

    @property
    def keeps_run_values(self) -> bool:
        return True

    @property
    def has_unique_version_ids(self) -> bool:
        return True

    def __init__(
        self,
        root: Path,
        max_inline_length: int | None = None,
        limits: DuckdbLimits | None = None,
    ) -> None:
        self._root = root
        self._max_inline_length = max_inline_length
        self._limits = limits or DuckdbLimits.build_default(root)
        self.rename_every_pending_network()

    def rename_every_pending_network(self, project: str | None = None) -> None:
        """Only those in ``project``, when given. Call with no lock held."""
        for listed in _json_network_rename.list_intents(self._root, project):
            with (
                project_lock(self._root, listed.project),
                _json_network_rename.build_rename_lock(
                    self._root, listed.project, listed.old, listed.new
                ),
            ):
                intent = _json_network_rename.find_intent(self._root, listed.project, listed.old)
                if intent is None:
                    continue
                _json_network_rename.rename_network(self._root, intent)
            logger.warning(
                "finished the rename of network %r to %r (project %r)",
                listed.old,
                listed.new,
                listed.project,
            )

    def write_missing_series_aggregates(self) -> None:
        """Gives each record the aggregates file a save writes today, where an earlier
        release wrote none or one without the distinct timestep count. Call with no lock
        held."""
        for path in list_network_record_paths(self._root):
            try:
                self._write_missing_series_aggregates_of(path)
            except Exception:
                # A start-up must not fail for a file no read needs.
                logger.warning("the series aggregates of %s are not written", path, exc_info=True)

    def _write_missing_series_aggregates_of(self, path: Path) -> None:
        if all(
            holds_distinct_counts(build_aggregates_path(path, directory.name), self._limits)
            for directory in list_series_directories(path)
            if StoredSeries(directory, self._limits).list_files()
        ):
            return
        with record_lock_if_present(path) as found:
            if not found:
                return
            payload = StoredNetwork.payload_in(path)
            name = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
            write_proven_aggregates(
                self._build_stored_series(payload, path),
                build_aggregates_path(path, name),
                self._limits,
            )

    def is_a_rename_pending(self, key: NetworkKey) -> bool:
        """Whether a stopped rename of the network or of its project names it, on either
        side."""
        return any(
            key.project in (intent.old, intent.new)
            for intent in _json_rename.list_intents(self._root)
        ) or any(
            key.name in (intent.old, intent.new)
            for intent in _json_network_rename.list_intents(self._root, key.project)
        )

    def rename_every_pending(self, project: str) -> None:
        """The project's own pending rename, then its networks'. Call with no lock held."""
        self.rename_every_pending_project(project)
        self.rename_every_pending_network(project)

    def publish_missing_record(self, key: NetworkKey) -> None:
        """Nothing: here the record is the network."""

    def _build_record_path(self, key: NetworkKey) -> Path:
        return build_network_record_path(self._root, key.project, key.name)

    @contextmanager
    def _hold_existing_record(self, key: NetworkKey) -> Iterator[Path]:
        """The record's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.
        """
        path = self._build_record_path(key)
        with record_lock_if_present(path) as found:
            if not found:
                raise_logged(logger, NetworkNotFoundError(key))
            yield path

    def _read(self, path: Path) -> StoredNetwork:
        return StoredNetwork.load(path, self._limits)

    def _parse_key_from_path(self, path: Path) -> NetworkKey:
        try:
            network = StoredNetwork.payload_in(path)["network"]
            return NetworkKey(project=network["project_name"], name=network["name"])
        except (KeyError, TypeError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    def _build_version_info(
        self, path: Path, created_at: datetime, status: NetworkStatus
    ) -> VersionInfo:
        return _build_version_info_in(StoredNetwork.payload_in(path), path, created_at, status)

    def _read_version_id(self, path: Path) -> VersionId:
        return _read_version_id_in(StoredNetwork.payload_in(path), path)

    def _read_record(self, path: Path) -> NetworkRecord:
        # The lock also covers the mtime that stands in for an old record's version id.
        with record_lock(path):
            payload = StoredNetwork.payload_in(path)
            try:
                document = read_network_document(payload)
                created_at = datetime.fromisoformat(payload["created_at"])
                status = NetworkStatus(document.get("status", NetworkStatus.NOT_RUN))
                version = _build_version_info_in(payload, path, created_at, status)
                return build_record(document, created_at=created_at, version=version)
            except (KeyError, TypeError, ValueError) as unreadable:
                raise CorruptRecordError(path) from unreadable

    def _write(
        self,
        path: Path,
        network: NetworkModel,
        created_at: datetime,
        authors: _FirstVersionAuthors,
    ) -> None:
        record = StoredNetwork(network, created_at).serialize(self._max_inline_length)
        self._write_record(path, authors.build_record_with_authors(record))

    def _write_document(
        self,
        path: Path,
        document: dict[str, Any],
        created_at: datetime,
        reader: SeriesReader | None = None,
        carried_from: StoredSeries | None = None,
        removed_series: frozenset[SeriesIdentity] = frozenset(),
        kept_timesteps: tuple[int, ...] | None = None,
        authoring_import_id: str | None = None,
        series_values: Mapping[SeriesIdentity, FloatArray] | None = None,
        authoring_step: AuthoringStep | None = None,
        series_sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
        run_values: StoredObject | Path | None = None,
    ) -> None:
        """The same write, for a caller that holds a document and not a NetworkModel.
        ``run_values`` is where the version's run values are, when it has any."""
        record = build_split_record(
            document,
            created_at,
            self._max_inline_length,
            reader,
            carried_from,
            removed_series,
            kept_timesteps,
            series_values,
            series_sources,
        )
        authors = _FirstVersionAuthors(authoring_import_id, authoring_step)
        self._write_record(path, authors.build_record_with_authors(record), run_values)

    def _write_document_onto_held_partitions(
        self,
        path: Path,
        document: dict[str, Any],
        payload: dict[str, Any],
        *,
        keeps_run_values: bool = False,
    ) -> None:
        """``document`` over the partitions the record already holds, none of them read or
        written again. ``document`` must name no partition the record does not hold, so it
        is the record's own document with fields other than its series changed. A partition
        it no longer names, such as a dropped output's, is removed once it is written, and
        so are the run values unless ``keeps_run_values``.

        ``payload`` is the record as the caller read it, which carries the creation date
        this write keeps, so the write parses the record no second time.
        """
        created_at = StoredNetwork.parse_created_at(payload, path)
        held = self._build_stored_series(payload, path)
        run_values = find_run_values_name(payload) if keeps_run_values else None
        write_atomically(
            path,
            build_unsplit_record(document, created_at).serialize(
                held.location.name, uuid4().hex, run_values
            ),
        )
        held.discard_partitions_except(parse_partition_pairs(document))
        discard_series_except(path, keep=held.location.name)
        discard_run_values_except(path, keep=run_values)

    def _write_document_over_carried_partitions(
        self,
        path: Path,
        document: dict[str, Any],
        payload: dict[str, Any],
        partitions: StoredSeries,
        carried: Collection[str],
        parent_layout: ParentSeriesLayout | None,
    ) -> bool:
        """``document`` over ``partitions``, with ``carried`` taken from the files the
        record already holds. ``partitions`` holds every file the document names but
        those, so the two together are the whole version.

        Answers False, having written nothing, when the record does not hold
        ``parent_layout``: the caller then publishes the whole version instead.
        """
        held = self._build_stored_series(payload, path)
        names = {held.build_relative_name(file) for file in held.list_files()}
        if parent_layout is None or not parent_layout.is_held_by(payload.get("network", {}), names):
            return False
        created_at = StoredNetwork.parse_created_at(payload, path)
        fresh = build_fresh_series_name()
        destination = build_series_directory(path, fresh)
        partitions.write_copy(destination)
        _write_carried_files(held, destination, carried)
        self._publish_series(path, build_unsplit_record(document, created_at), fresh)
        return True

    def _write_document_over_partitions(
        self,
        path: Path,
        document: dict[str, Any],
        created_at: datetime,
        partitions: StoredSeries,
        authoring_import_id: str | None = None,
        run_values: StoredObject | Path | None = None,
        authoring_step: AuthoringStep | None = None,
        aggregates: Path | None = None,
    ) -> None:
        """``document`` is already split, and ``partitions`` holds every partition it
        names. The record takes a copy of those files, so it holds the same bytes, and a
        copy of ``aggregates`` rather than working them out again (#2801, decision 32)."""
        fresh = build_fresh_series_name()
        partitions.write_copy(build_series_directory(path, fresh))
        self._copy_or_write_aggregates(path, fresh, aggregates)
        authors = _FirstVersionAuthors(authoring_import_id, authoring_step)
        record = authors.build_record_with_authors(build_unsplit_record(document, created_at))
        self._publish_series(path, record, fresh, _copy_run_values(path, run_values))

    def _write_record(
        self, path: Path, record: SplitRecord, run_values: StoredObject | Path | None = None
    ) -> None:
        fresh = build_fresh_series_name()
        written = StoredSeries(build_series_directory(path, fresh), self._limits)
        written.write(
            record.series_values,
            record.series_to_copy_from_update,
            record.series_to_copy_from_previous_version,
            build_document_group_plan(record.payload.get("network") or {}),
        )
        write_stored_aggregates(written, build_aggregates_path(path, fresh), self._limits)
        self._publish_series(path, record, fresh, _copy_run_values(path, run_values))

    def _copy_or_write_aggregates(self, path: Path, fresh: str, aggregates: Path | None) -> None:
        destination = build_aggregates_path(path, fresh)
        if aggregates is not None and aggregates.is_file():
            # The copy is best effort, as the write that made the file is: git has
            # committed this version already, and a record without the file reads its
            # partitions.
            try:
                copyfile(aggregates, destination)
            except OSError as uncopied:
                logger.warning("the series aggregates of this version are not copied: %s", uncopied)
                with suppress(OSError):
                    destination.unlink(missing_ok=True)
            return
        held = StoredSeries(build_series_directory(path, fresh), self._limits)
        write_stored_aggregates(held, destination, self._limits)

    @staticmethod
    def _publish_series(
        path: Path, record: SplitRecord, fresh: str, run_values_name: str | None = None
    ) -> None:
        # The document names its partitions, so writing it is the only step that can
        # publish them: until it lands, the previous document still names the previous
        # set and nothing has removed those.
        write_atomically(path, record.serialize(fresh, uuid4().hex, run_values_name))
        discard_series_except(path, keep=fresh)
        discard_run_values_except(path, keep=run_values_name)
        discard_aggregates_except(path, keep=fresh)

    def add(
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
        self.rename_every_pending_project(network.project_name)
        self.rename_every_pending_network(network.project_name)
        with project_lock(self._root, network.project_name):
            if not has_json_project(self._root, network.project_name):
                raise_logged(logger, ProjectNotFoundError(network.project_name))
            return self._create_the_first_version(
                network,
                title=title,
                description=description,
                authors=_FirstVersionAuthors(authoring_import_id, authoring_step),
            )

    def rename_every_pending_project(self, project: str) -> None:
        """Building the project warehouse finishes every pending rename. Call with no
        lock held: finishing takes the project locks first."""
        intents = _json_rename.list_intents(self._root)
        if any(project in (intent.old, intent.new) for intent in intents):
            JsonProjectWarehouse(
                self._root,
                self,
                # The finisher is a no-op: this is the roll-forward, so a write of its
                # own that finished the renames again would recurse.
                JsonWorkflowWarehouse(
                    self._root, partial(has_json_project, self._root), lambda project: None
                ),
            )

    def _create_the_first_version(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        created_at: datetime | None = None,
        authors: _FirstVersionAuthors | None = None,
    ) -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: `add()` validates the
        project exists before delegating here.
        """
        path = self._build_record_path(network.network_key)
        with record_lock(path):
            if path.exists():
                raise_logged(logger, NetworkAlreadyExistsError(network.network_key))
            discard_views(path)
            created_at = created_at or datetime.now(UTC)
            network = self._build_network_with_figures(network)
            self._write(path, network, created_at, authors or _FirstVersionAuthors())
            info = self._build_version_info(path, created_at, network.status)
        logger.info(
            "created network %r (project %r) version %d",
            network.network_key.name,
            network.network_key.project,
            info.version_number,
        )
        return info

    def update(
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
        # The lock _existing holds covers the write as well as the read: without that,
        # two writers read one version, both pass the check, and the second rename
        # discards the first's write.
        with self._hold_existing_record(key) as path:
            self._validate_current_version(path, key, expected_version_id)
            if isinstance(content, ComponentsChange):
                self._validate_built_on_the_stored_version(path, key, parent_version_id)
            info = self._write_the_replacement_version(path, _NewVersion(key, content, status))
        self._log_the_write(key, info, content)
        return info

    def write_series(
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
        applied = components_change if holds_changes(components_change) else None
        with self._hold_existing_record(key) as path:
            written = self._write_the_series_change(
                path, _NewVersion(key, change, None, applied), change, expected_version_id
            )
        if written.created:
            self._log_the_write(key, written.version, change)
        return written

    def _write_the_series_change(
        self,
        path: Path,
        new: _NewVersion,
        change: SeriesChange,
        expected_version_id: VersionId | None,
    ) -> SeriesWriteResult:
        payload = StoredNetwork.payload_in(path)
        created_at = StoredNetwork.parse_created_at(payload, path)
        document = self._build_document_for_write(payload, path, new)
        reader = ValidatedSeriesReader.build_for_document(
            new.key,
            document,
            ParquetSeriesReader(change.series_to_write, self._limits, self._max_inline_length),
            change.removed_series,
        )
        carried = self._build_stored_series(payload, path)
        comparison = read_series_comparison(
            document, reader, carried, change.removed_series, new.series_sources
        )
        if not comparison.changed and new.components is None:
            status = NetworkStatus(self._build_document(payload, path)["status"])
            current = self._build_version_info(path, created_at, status)
            return SeriesWriteResult(current, False, comparison.changed, comparison.unchanged)
        self._validate_current_version(path, new.key, expected_version_id)
        narrowed = reader.build_narrowed(comparison.changed)
        removed = (change.removed_series & comparison.changed) - build_replaced_series(
            new.components
        )
        document = self._build_document_with_figures(
            WrittenSeries(
                document,
                incoming=narrowed,
                carried_from=carried,
                removed=removed,
                sources=new.series_sources,
            ),
            run_values=None,
            fills_results=_holds_results(document),
        )
        self._write_document(
            path,
            document,
            created_at,
            narrowed,
            carried,
            removed,
            series_sources=new.series_sources,
        )
        version = self._build_version_info(path, created_at, NetworkStatus(document["status"]))
        return SeriesWriteResult(version, True, comparison.changed, comparison.unchanged)

    def _write_the_replacement_version(self, path: Path, new: _NewVersion) -> VersionInfo:
        # The record's creation time is carried forward, not restamped.
        payload = StoredNetwork.payload_in(path)
        created_at = StoredNetwork.parse_created_at(payload, path)
        document = self._build_document_for_write(payload, path, new)
        if self._can_keep_held_partitions(payload, path, new, document):
            document = self._build_document_with_figures(
                # The series this version keeps in place are the parent's, and no reader
                # here reaches them: a figure over one would take the framework default.
                WrittenSeries(document),
                run_values=None,
                fills_results=False,
                reads_series=False,
                network=new.find_network_as_written(),
            )
            self._write_document_onto_held_partitions(
                path,
                document,
                payload,
                keeps_run_values=isinstance(new.content, DerivedValuesChange),
            )
        else:
            reader = self._build_incoming_series_reader(new, document)
            carried = self._build_carried_series(payload, path, new)
            document = self._build_document_with_figures(
                WrittenSeries(
                    document,
                    series_values=new.series_values,
                    incoming=reader,
                    carried_from=carried,
                    removed=new.removed_series,
                    kept_timesteps=new.kept_timesteps,
                    sources=new.series_sources,
                ),
                run_values=new.run_values,
                fills_results=_holds_results(document),
                network=new.find_network_as_written(),
            )
            self._write_document(
                path,
                document,
                created_at,
                reader,
                carried,
                new.removed_series,
                new.kept_timesteps,
                series_values=new.series_values,
                series_sources=new.series_sources,
                run_values=new.run_values,
            )
        return self._build_version_info(path, created_at, NetworkStatus(document["status"]))

    def _can_keep_held_partitions(
        self, payload: dict[str, Any], path: Path, new: _NewVersion, document: dict[str, Any]
    ) -> bool:
        if isinstance(
            new.content, ConstraintsChange | SnapshotWeightingsChange | DerivedValuesChange
        ):
            return True
        if not isinstance(new.content, ComponentsChange):
            return False
        parent = self._build_document(payload, path)
        return is_kept_in_place(list_parameters_without_results(parent), document, new.content)

    def _build_carried_series(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> StoredSeries | None:
        """The parent's parquet, for a version authored onto it. Read before the write,
        which then discards the directory it names. A whole model holds every number it
        names, so it carries nothing forward."""
        if isinstance(new.content, NetworkModel | StepSave):
            return None
        return self._build_stored_series(payload, path)

    def _build_document_for_write(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> dict[str, Any]:
        document = self._build_content_document(payload, path, new)
        if new.status is not None:
            document["status"] = new.status.value
        return document

    def _build_content_document(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> dict[str, Any]:
        """What the new version holds. Only a whole model builds a NetworkModel; the
        other forms read the parent document and never make one."""
        written = new.find_network_as_written()
        if written is not None:
            return written.serialize_with_series_lengths()
        parent = self._build_document(payload, path)
        content = new.content
        if isinstance(content, SolveResult) and content.handover is not None:
            if content.takes_changed_inputs:
                return build_solved_document_with_changed_inputs(
                    parent, read_topology(content.handover)
                )
            return build_solved_document(parent, read_topology(content.handover))
        if isinstance(content, InputsChange):
            return build_document_with_changed_inputs(parent, read_topology(content.handover))
        if isinstance(content, DerivedValuesChange):
            return build_document_with_derived_values(parent, content.derived_values)
        # A components change builds from the parent itself, so it answers before `cleared`,
        # which walks every component of the network.
        components = new.components
        if components is not None:
            validate_components_change(new.key, components, build_parent_holdings(parent))
            return build_document_of_a_components_change(parent, components, content)
        # A series change is an edit, so it clears the last solve as every other edit does.
        cleared = document_without_results(parent)
        if isinstance(content, TimestepsChange):
            return build_document_with_kept_timesteps(cleared, content.keep_indices)
        if isinstance(content, ConstraintsChange):
            return build_document_with_constraints(cleared, content.constraints)
        if isinstance(content, SnapshotWeightingsChange):
            return build_document_with_snapshot_weightings(cleared, content.snapshot_weightings)
        return cleared

    def _build_incoming_series_reader(
        self, new: _NewVersion, document: dict[str, Any]
    ) -> SeriesReader | None:
        """The parquet of a solve's output, whose series this version takes."""
        content = new.content
        if isinstance(content, SolveResult) and content.handover is not None:
            return ParquetSeriesReader(
                content.handover.series, self._limits, self._max_inline_length
            )
        if isinstance(content, InputsChange):
            return ChangedInputsReader(
                ParquetSeriesReader(content.handover.series, self._limits, self._max_inline_length),
                str(document["framework_name"]),
            )
        return None

    def _log_the_write(
        self,
        key: NetworkKey,
        info: VersionInfo,
        content: VersionContent | SeriesChange,
    ) -> None:
        if isinstance(content, StepSave):
            logger.info(
                "workflow run %s step %r saved network %r (project %r), replacing the stored "
                "version",
                content.authored_by.workflow_run_id,
                content.authored_by.step_key,
                key.name,
                key.project,
            )
            return
        if not isinstance(content, SolveResult | InputsChange):
            logger.info(
                "updated network %r (project %r) to version %d",
                key.name,
                key.project,
                info.version_number,
            )
            return
        logger.info(
            "run %s authored network %r (project %r), replacing the stored version",
            content.authored_by.run_id,
            key.name,
            key.project,
        )

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            try:
                write_both_objects(
                    handover,
                    self._build_document(payload, path),
                    self._build_stored_series(payload, path),
                    self._limits,
                )
            except Exception:
                # The write commits when its stream closes, so what it left behind
                # reads as a whole object.
                handover.discard()
                raise
        logger.debug("wrote the input handover for network %r (project %r)", key.name, key.project)

    def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        index = self._write_selected_series(
            key, target, version_id, partial(build_selected_inputs, selection=selection), selection
        )
        logger.debug("wrote the input series of network %r (project %r)", key.name, key.project)
        return index

    def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        read = self._read_document(key, version_id, None)
        logger.debug("listed the input series of network %r (project %r)", key.name, key.project)
        return SeriesIndex(read.record, read.series)

    def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates:
        """The record lock covers the query, because a save of this one version replaces
        the partitions the query reads."""
        with self._hold_existing_record(key) as path:
            record = self._read_record(path)
            if version_id is not None and version_id != record.version.version_id:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            payload = StoredNetwork.payload_in(path)
            aggregates_file = build_aggregates_path(
                path, str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
            )
            selected = build_selected_inputs(self._build_document(payload, path), selection)
            found = read_selected_aggregates(
                selected,
                self._build_stored_series(payload, path),
                aggregates,
                self._limits,
                StoredAggregates.read(selected, aggregates_file, aggregates, self._limits),
            )
        logger.debug("read the series aggregates of network %r (project %r)", key.name, key.project)
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return SeriesAggregates(at_key, found)

    def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        """The record lock covers the query, because a save of this one version replaces
        the partitions and the run values the query reads."""
        with self._hold_existing_record(key) as path:
            record = self._read_record(path)
            if version_id is not None and version_id != record.version.version_id:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            payload = StoredNetwork.payload_in(path)
            name = find_run_values_name(payload)
            files = VersionFiles(
                self._build_stored_series(payload, path),
                None if name is None else build_run_values_path(path, name),
                build_aggregates_path(path, str(payload.get(SERIES_KEY, SERIES_DIRECTORY))),
            )
            answer = read_expression_aggregate(
                plan, self._build_document(payload, path), files, self._limits
            )
        validate_no_zero_divisor(plan, answer)
        logger.debug("aggregated a formula over network %r (project %r)", key.name, key.project)
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return ExpressionAggregate(at_key, answer.cells)

    def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        index = self._write_selected_series(
            key,
            target,
            version_id,
            partial(build_selected_outputs, selection=selection),
            selection,
        )
        logger.debug("wrote the output series of network %r (project %r)", key.name, key.project)
        return index

    def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        read = self._read_document(key, version_id, None)
        logger.debug("listed the output series of network %r (project %r)", key.name, key.project)
        return SeriesIndex(read.record, tuple(list_held_outputs(dict(read.document))))

    def _write_selected_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        version_id: VersionId | None,
        select: Callable[[dict[str, Any]], dict[str, Any]],
        selection: SeriesSelection | None,
    ) -> SeriesIndex:
        with self._hold_existing_record(key) as path:
            record = self._read_record(path)
            if version_id is not None and version_id != record.version.version_id:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            payload = StoredNetwork.payload_in(path)
            written = write_selected_series(
                target,
                select(self._build_document(payload, path)),
                self._build_stored_series(payload, path),
                self._limits,
                build_window(selection),
            )
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return SeriesIndex(at_key, written)

    def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument:
        read = self._read_document(key, version_id, components)
        logger.debug("read the document of network %r (project %r)", key.name, key.project)
        return read

    def _read_document(
        self,
        key: NetworkKey,
        version_id: VersionId | None,
        components: ComponentSelection | ColumnSelection | None,
    ) -> NetworkDocument:
        with self._hold_existing_record(key) as path:
            record = self._read_record(path)
            if version_id is not None and version_id != record.version.version_id:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            document = self._build_document(StoredNetwork.payload_in(path), path)
        return build_network_document(
            record if record.key == key else record.model_copy(update={"key": key}),
            document,
            components,
        )

    def _build_document(self, payload: dict[str, Any], path: Path) -> dict[str, Any]:
        try:
            document: dict[str, Any] = payload["network"]
        except (KeyError, TypeError) as unreadable:
            raise CorruptRecordError(path) from unreadable
        return document

    def _build_network_with_figures(self, network: NetworkModel) -> NetworkModel:
        """The model with each figure this write can fill in its metadata (#2801). A whole
        model holds its own series, and no run values, so a measure reads none."""
        network = build_network_without_figures(network)
        document = network.serialize_with_series_lengths()
        series = WrittenSeries(document, series_values=dict(network.iterate_series_values()))
        figures = build_figure_metadata(
            document,
            read_series=series.read,
            read_run_values=None,
            fills_results=network.status is NetworkStatus.SUCCEEDED,
            limits=self._limits,
            network=network,
        )
        if not figures:
            return network
        with_figures: NetworkModel = network.model_copy(
            update={"metadata": {**network.metadata, **figures}}
        )
        return with_figures

    def _build_document_with_figures(
        self,
        series: WrittenSeries,
        *,
        run_values: StoredObject | Path | None,
        fills_results: bool,
        reads_series: bool = True,
        network: NetworkModel | None = None,
    ) -> dict[str, Any]:
        """``series.document`` with each figure this write can fill in its metadata. The
        run values are copied out first, because a measure is read from a file.

        ``network`` is the model ``series.document`` was serialized from, where this write
        had one."""
        with ExitStack() as stack:
            copied = self._find_staged_run_values(stack, run_values)
            return build_document_with_figures(
                series.document,
                read_series=series.read if reads_series else None,
                read_run_values=None
                if copied is None
                else lambda query: read_run_value_table(
                    copied, series.document, query, self._limits
                ),
                fills_results=fills_results,
                limits=self._limits,
                computed_measures=read_computed_measures(copied, self._limits),
                network=network,
            )

    @staticmethod
    def _find_staged_run_values(
        stack: ExitStack, run_values: StoredObject | Path | None
    ) -> Path | None:
        """The run values on local disk, and None where the system's temporary storage
        cannot take them. A figure over a measure is then stored as not worked out, rather
        than refusing a save that warehouse storage could hold."""
        if run_values is None:
            return None
        try:
            held = Path(stack.enter_context(TemporaryDirectory())) / _SCRATCH_RUN_VALUES
            return held if copy_run_values(run_values, held) else None
        except OSError as unavailable:
            logger.warning("the run values of this write are not staged: %s", unavailable)
            return None

    def _build_stored_series(self, payload: dict[str, Any], path: Path) -> StoredSeries:
        name = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
        return StoredSeries(build_series_directory(path, name), self._limits)

    def _validate_built_on_the_stored_version(
        self, path: Path, key: NetworkKey, parent_version_id: VersionId
    ) -> None:
        """A change names its own parent, and this backend holds one version to apply it
        to."""
        if parent_version_id == VersionId.LATEST:
            return
        found = self._read_version_id(path)
        if parent_version_id != found:
            raise_logged(logger, VersionConflictError(key, parent_version_id, found))

    def _validate_current_version(
        self, path: Path, key: NetworkKey, expected_version_id: VersionId | None
    ) -> None:
        if expected_version_id is None:
            return
        found = self._read_version_id(path)
        if expected_version_id != found:
            raise_logged(logger, VersionConflictError(key, expected_version_id, found))

    def _validate_current_import(
        self, path: Path, key: NetworkKey, expected_import_id: str | None
    ) -> None:
        if expected_import_id is None:
            return
        if StoredNetwork.payload_in(path).get(AUTHORING_IMPORT_KEY) != expected_import_id:
            found = self._read_version_id(path)
            raise_logged(
                logger,
                VersionConflictError(key, found, found, expected_import_id=expected_import_id),
            )

    def _validate_version(self, path: Path, key: NetworkKey, version_id: VersionId) -> None:
        if version_id == VersionId.LATEST:
            return
        if version_id != self._read_version_id(path):
            raise_logged(logger, VersionNotFoundError(key, version_id))

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        with self._hold_existing_record(key) as path:
            stored = self._read(path)
            info = self._build_version_info(path, stored.created_at, stored.network.status)
        if version_id is not None and version_id != info.version_id:
            raise_logged(logger, VersionNotFoundError(key, version_id))
        logger.debug(
            "read network %r (project %r) version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return NetworkVersion(
            network=build_network_as_written(key, stored.network, None), version=info
        )

    def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        stored = self.get_version(network.network_key, version_id=version_id).network
        return build_network_diff(stored, network, log=logger)

    def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        self.rename_every_pending_project(key.project)
        self.rename_every_pending_network(key.project)
        if not self.exists(key):
            raise_logged(logger, NetworkNotFoundError(key))
        validate_network_name(new_name)
        if new_name == key.name:
            with self._hold_existing_record(key) as path:
                self._validate_current_version(path, key, expected_version_id)
                return self._read_record(path)
        with (
            project_lock(self._root, key.project),
            _json_network_rename.build_rename_lock(self._root, key.project, key.name, new_name),
        ):
            record = self._rename_held(key, new_name, expected_version_id)
        logger.info("renamed network %r to %r (project %r)", key.name, new_name, key.project)
        return record

    def _rename_held(
        self, key: NetworkKey, new_name: str, expected_version_id: VersionId | None
    ) -> NetworkRecord:
        """Call under ``build_rename_lock``. ``renamed_at`` is taken under
        the old record's lock, which every read takes, so no run reads the old name after
        it."""
        old_path = self._build_record_path(key)
        if not old_path.exists():
            raise_logged(logger, NetworkNotFoundError(key))
        intent = NetworkRenameIntent(
            project=key.project, old=key.name, new=new_name, renamed_at=datetime.now(UTC)
        )
        if self._build_record_path(intent.new_key).exists():
            raise_logged(logger, NetworkAlreadyExistsError(intent.new_key))
        self._validate_current_version(old_path, key, expected_version_id)
        _json_network_rename.validate_readable(old_path)
        # A stopped delete can leave some under the new name, and the move keeps what it
        # finds there.
        discard_views(self._build_record_path(intent.new_key))
        _json_network_rename.write_intent(self._root, intent)
        _json_network_rename.rename_network(self._root, intent)
        return self._read_record(self._build_record_path(intent.new_key))

    def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        with self._hold_existing_record(key) as path:
            self._delete_held_record(path, key, expected_version_id, expected_import_id)
            discard_views(path)
        logger.info("deleted network %r (project %r)", key.name, key.project)
        return 1

    def _delete_held_record(
        self,
        path: Path,
        key: NetworkKey,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> None:
        """Call holding the record's lock. Leaves the views, which go only once the
        network has: a delete that fails here leaves a network that still shows them."""
        self._validate_current_import(path, key, expected_import_id)
        self._validate_current_version(path, key, expected_version_id)
        path.unlink()
        discard_series_except(path, keep=None)
        discard_aggregates_except(path, keep=None)
        discard_run_values_except(path, keep=None)

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        with self._hold_existing_record(key) as path:
            stored = self._read(path)
            current = self._build_version_info(path, stored.created_at, stored.network.status)
            if version_id != current.version_id:
                raise_logged(logger, VersionNotFoundError(key, version_id))
        raise_logged(logger, LastVersionError(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        with record_lock_if_present(self._build_record_path(key)) as found:
            logger.debug(
                "exists check for network %r (project %r): %s", key.name, key.project, found
            )
            return found

    def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord:
        with self._hold_existing_record(key) as path:
            record = self._read_record(path)
        if version_id is not None and version_id != record.version.version_id:
            raise_logged(logger, VersionNotFoundError(key, version_id))
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record if record.key == key else record.model_copy(update={"key": key})

    def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        document = self._read_document_mapping(key, version_id)
        found = _document_references.list_held_component_keys(document, keys)
        logger.debug(
            "read %d of %d named component(s) of network %r (project %r)",
            len(found),
            len(keys),
            key.name,
            key.project,
        )
        return found

    def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        document = self._read_document_mapping(key, version_id)
        found = _document_references.list_unresolved_references(document, strength)
        logger.debug(
            "read %d unresolved reference(s) of network %r (project %r)",
            len(found),
            key.name,
            key.project,
        )
        return found

    def _read_document_mapping(
        self, key: NetworkKey, version_id: VersionId | None
    ) -> dict[str, Any]:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            return self._build_document(StoredNetwork.payload_in(path), path)

    def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            document = self._build_document(payload, path)
        return normalise_snapshot_weightings(document.get("snapshot_weightings"))

    def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            name = find_run_values_name(StoredNetwork.payload_in(path))
            held = None if name is None else build_run_values_path(path, name)
            names = read_run_value_names(held, self._limits)
        logger.debug("listed the run values of network %r (project %r)", key.name, key.project)
        return names

    def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            name = find_run_values_name(payload)
            table = read_run_value_table(
                None if name is None else build_run_values_path(path, name),
                self._build_document(payload, path),
                query,
                self._limits,
            )
        logger.debug("read the run values of network %r (project %r)", key.name, key.project)
        return table

    def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None:
        # The values first, then the answers: between the two the values already read as
        # moved, so a write that comes in there is refused rather than stored stale.
        self._write_run_values_successor(
            key,
            version_id,
            lambda held, fresh: write_merged_run_values(held, run_values, fresh, self._limits),
        )
        self._discard_the_query_answers_of(key, version_id)
        logger.info(
            "added run values to version %s of network %r (project %r)",
            version_id,
            key.name,
            key.project,
        )

    def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None:
        if not figures:
            return
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            document = self._build_document(payload, path)
            metadata = {**(document.get("metadata") or {}), **figures}
            _write_payload_keeping_version(
                path, payload, {"network": {**document, "metadata": metadata}}
            )
        logger.info(
            "stored %d figure(s) on network %r (project %r)", len(figures), key.name, key.project
        )

    def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            return find_run_values_name(StoredNetwork.payload_in(path)) or ""

    def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            if expected_run_values is not None and (
                (find_run_values_name(payload) or "") != expected_run_values
            ):
                return
            version = _read_version_id_in(payload, path)
            # Answers that carry an earlier version id are dropped here.
            held = read_query_answers(payload, version, path)
            entry = build_query_answers_entry(version, build_kept_answers(held, answers))
            _write_payload_keeping_version(path, payload, {QUERY_ANSWERS_KEY: entry})

    def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            return read_query_answers(payload, _read_version_id_in(payload, path), path).get(digest)

    def _discard_the_query_answers_of(self, key: NetworkKey, version_id: VersionId) -> None:
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            if payload.get(QUERY_ANSWERS_KEY) is None:
                return
            _write_payload_keeping_version(path, payload, {QUERY_ANSWERS_KEY: None})

    def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None:
        self._write_run_values_successor(
            key,
            version_id,
            lambda held, fresh: write_measure_failures(held, failures, fresh, self._limits),
        )
        logger.info(
            "recorded %d measure failure(s) on version %s of network %r (project %r)",
            len(failures),
            version_id,
            key.name,
            key.project,
        )

    def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]:
        with self._hold_existing_record(key) as path:
            if version_id is not None:
                self._validate_version(path, key, version_id)
            name = find_run_values_name(StoredNetwork.payload_in(path))
            held = None if name is None else build_run_values_path(path, name)
            return read_measure_failures(held, self._limits)

    def _write_run_values_successor(
        self, key: NetworkKey, version_id: VersionId, write: Callable[[Path | None, Path], None]
    ) -> None:
        """``write`` takes the version's run values file and writes its successor."""
        with self._hold_existing_record(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            held = find_run_values_name(payload)
            fresh = build_fresh_run_values_name()
            write(
                None if held is None else build_run_values_path(path, held),
                build_run_values_path(path, fresh),
            )
            # Without the key of the other name, whose file the discard below removes.
            kept = {
                name: value
                for name, value in payload.items()
                if name not in (RUN_VALUES_KEY, RUN_VALUES_BY_LABEL_KEY)
            }
            _write_payload_keeping_version(path, kept, {find_run_values_key(payload): fresh})
            discard_run_values_except(path, keep=fresh)

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        # Off the record, not the model: a version listing reports metadata, and
        # reading it must not decode the partitions of a network holding a year of
        # results.
        with self._hold_existing_record(key) as path:
            info = self._read_record(path).version
        found = list_selected_versions(
            [info],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )
        logger.debug(
            "read %d version(s) for network %r (project %r)", len(found), key.name, key.project
        )
        return found

    def _list_record_paths(self, name: str | None) -> list[Path]:
        return list_network_record_paths(self._root, name)

    def list_aliases(self) -> list[NetworkAlias]:
        return _json_network_rename.read_aliases(self._root)

    def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        records = self._iterate_readable_records(None)
        summaries = (build_network_summary(record) for record in records)
        return build_summary_page(summaries, order, search=search, limit=limit, offset=offset)

    def read_records_in_project(self, project: str) -> list[NetworkRecord]:
        records = sorted(self._iterate_readable_records(project), key=lambda record: record.key)
        logger.debug("listed network records for project %r: %d found", project, len(records))
        return records

    def read_project_tallies(self, project: str | None = None) -> dict[str, ProjectTally]:
        return build_project_tallies(self._iterate_readable_records(project))

    def _iterate_readable_records(self, project: str | None) -> Iterator[NetworkRecord]:
        """Leaves out a record deleted since the scan, and one that cannot be read."""
        for path in self._list_record_paths(project):
            try:
                yield self._read_record(path)
            except FileNotFoundError:
                continue
            except CorruptRecordError as unreadable:
                logger.warning("left network %s out of the listing: %s", unreadable.at, unreadable)

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        name = None if project is None else get_project_name(project)
        keys = sorted(self._iterate_keys_still_present(self._list_record_paths(name)))
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys

    def _iterate_keys_still_present(self, paths: Iterable[Path]) -> Iterator[NetworkKey]:
        """Leaves out a record deleted between the directory scan and its read, which waits
        for the delete's lock."""
        for path in paths:
            try:
                key = self._parse_key_from_path(path)
            except FileNotFoundError:
                continue
            yield key


def _build_version_info_in(
    payload: dict[str, Any], path: Path, created_at: datetime, status: NetworkStatus
) -> VersionInfo:
    """There is no version genealogy for this adapter: version_number, title,
    description and parent_version_id are always the same fixed values."""
    return VersionInfo(
        version_id=_read_version_id_in(payload, path),
        version_number=1,
        title="",
        description="",
        created_at=created_at,
        parent_version_id=None,
        status=status,
        authoring_import_id=payload.get(AUTHORING_IMPORT_KEY),
        authoring_step=parse_authoring_step(payload, path),
    )


def _write_payload_keeping_version(
    path: Path, payload: dict[str, Any], changes: Mapping[str, Any]
) -> None:
    # Written out: a record from before version tokens reads its id off the mtime this
    # write moves.
    version = _read_version_id_in(payload, path)
    updated = {**payload, VERSION_KEY: str(version), **changes}
    write_atomically(path, json.dumps(updated, indent=2) + "\n")


def _read_version_id_in(payload: dict[str, Any], path: Path) -> VersionId:
    """The token the last write stored. A record written before tokens has none, and its
    mtime stands in until its next write."""
    token = payload.get(VERSION_KEY)
    if isinstance(token, str):
        return VersionId(token)
    return VersionId(str(path.stat().st_mtime_ns))


@dataclass(frozen=True)
class _FirstVersionAuthors:
    """Kept in the record until its next write, so a replayed import or workflow step finds
    the network it saved."""

    authoring_import_id: str | None = None
    authoring_step: AuthoringStep | None = None

    def build_record_with_authors(self, record: SplitRecord) -> SplitRecord:
        payload = dict(record.payload)
        if self.authoring_import_id is not None:
            payload[AUTHORING_IMPORT_KEY] = self.authoring_import_id
        if self.authoring_step is not None:
            payload[AUTHORING_STEP_KEY] = self.authoring_step.model_dump(mode="json")
        return replace(record, payload=payload)
