"""Git-backed NetworkWarehouse adapter: one git repository per warehouse
root, one pair of ref namespaces per network
(refs/tz-ps-warehouse/networks/<project>/<name>/{current,versions/<id>},
where each segment is _paths' one-way encoding of the name).

Git is the sole source of truth for content - every Protocol method reads
via git plumbing. Every write that moves current also publishes it through
``_json_mirror.NetworkMirror`` into the same layout JsonNetworkWarehouse reads, so a
network is readable there with no separate step; a write that does not move current -
a run's version a person's save overtook - publishes nothing. Version metadata (title,
description, parent) still lives only in the commit message and commit graph - the
mirror carries none of it but the ``authoring_import_id`` and the ``authoring_step`` of
the version that created the network, which a replayed import or workflow step reads
under NON_VERSIONED to find the network it saved.

Construction reconciles the mirror in both directions:
``_git.create_repository_if_absent`` imports a record written under NON_VERSIONED, and
``_reconcile_a_missing_mirror`` below settles one git holds that has no mirror record at
all.

A new version can derive from any existing version, not just the current
one (see update()'s parent_version_id) - the old, bypassed tip stays
alive and enumerable via its own versions/<id> ref, so branching never
silently loses history.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, NamedTuple, TypeVar

from pydantic import ValidationError
from tz_ps_expression_sql import AggregatePlan
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentSelection,
    CopiedFrom,
    FloatArray,
    HeldSeries,
    MeasureFailure,
    NetworkAlias,
    NetworkDiff,
    NetworkDocument,
    NetworkKey,
    NetworkMetadata,
    NetworkModel,
    NetworkOrder,
    NetworkRecord,
    NetworkStatus,
    NetworkSummaryPage,
    NetworkVersion,
    ProjectModel,
    RunAttempt,
    RunValueName,
    RunValuesQuery,
    RunValueTable,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIdentity,
    SeriesIndex,
    SeriesSelection,
    TimestepWindow,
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
    AggregateAnswer,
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
    RUN_VALUES_FILE,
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
    build_version_copying_only,
    build_version_to_write,
    build_version_with_incoming_series,
    build_version_without_removed_series,
    build_window,
    parse_partition_pairs,
)
from tz_ps_datawarehouse.adapters.outbound._series_comparison import read_series_comparison
from tz_ps_datawarehouse.adapters.outbound._series_files import read_parquet_series_lengths
from tz_ps_datawarehouse.adapters.outbound._solved_document import (
    ChangedInputsReader,
    build_document_with_changed_inputs,
    build_solved_document,
    build_solved_document_with_changed_inputs,
)
from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_network_rename,
    _git_rename,
    _json_network_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    build_wanted_series_lengths,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import (
    NetworkMirror,
    ProjectMirror,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_network_rename import (
    NetworkRenameIntent,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirror_record_cache import (
    MirrorRecordCache,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirrored_series import (
    MirroredFiles,
    MirroredSeries,
    MirrorReads,
    find_mirrored_series,
    find_the_mirrors_answer,
    write_mirrored_handover,
    write_mirrored_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_document import (
    build_network_document,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    INDEX_FILE_NAME,
    NetworkIndex,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index_sync import (
    CurrentNetworkIndex,
    NetworkSegments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    PROJECTS_DIRECTORY,
    build_network_directory_from_segments,
    build_network_record_path,
    build_network_record_path_from_segments,
    discard_views,
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    build_project_current_ref,
    has_git_project,
    project_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._read_catalogs import (
    CatalogKey,
    CatalogSource,
    ReadCatalog,
    ReadCatalogs,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._record_cache import RecordCache
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    build_selected_inputs,
    build_selected_outputs,
    list_held_outputs,
    write_selected_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    AggregatesBySeries,
    StoredAggregates,
    read_selected_aggregates,
    write_stored_aggregates,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_carry import (
    SeriesCarryPlan,
    build_carry_plan,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    ParentSeriesLayout,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    PARSED_DOCUMENT_CACHE_BYTES,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import build_record
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH, STATE_DIRECTORY
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.figure_metadata import build_document_with_figures
from tz_ps_datawarehouse.warehouse import (
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    ExpressionAggregate,
    InputsChange,
    NetworkWarehouse,
    SeriesAggregatesWriter,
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

_WriteResult = TypeVar("_WriteResult")

_STATUS = "status"
"""The stored document's own status field, which every network document holds."""


class _PendingRenameError(Exception):
    """Raised under the network lock and caught above every lock, because finishing a
    rename takes the project locks first."""

    def __init__(self, project: str) -> None:
        super().__init__(project)
        self.project = project


@dataclass(frozen=True)
class _TipGuard:
    """The current ref this save moves, and what it must still hold to be allowed to."""

    ref: str
    expected: str
    """The sha the ref held when the save was prepared, or ``_git.UNBORN`` for a first
    version."""

    required: bool = True
    """Whether losing the race is a fault. True for a person's save, which raises
    VersionConflictError. False for a run's, where someone saving while the solve ran is
    ordinary: the version is still written, it simply does not advance."""


@dataclass(frozen=True)
class _Save:
    document: dict[str, Any]
    """The version's content as a stored network document. Never a ``NetworkModel``: a
    version authored from a handover never builds one, and both readers of this field
    wanted a document anyway."""

    title: str
    description: str
    parent_sha: str | None

    current: _TipGuard
    """The tip update this save asks for, and what the current ref must still hold to
    be given it. Every save asks; whether losing is a fault is ``_TipGuard.required``."""

    model: NetworkModel | None = None
    """The model ``document`` was serialized from, where this save had one, and None where
    it did not. It must serialize to ``document``: the figures this write stores read it
    rather than parsing the document again."""

    authoring_run_id: str | None = None
    """The run that produced this version, or None when a person saved it."""

    attempt_id: str | None = None

    replay_id: str | None = None
    """What the replay ref names: the attempt of a run's version, or the step of a workflow
    step's version."""

    authoring_step: AuthoringStep | None = None

    restored_from: str | None = None

    reader: SeriesReader | None = None
    """The parquet a solve or a person's change wrote, which this version copies into its
    own layout."""

    series_values: Mapping[SeriesIdentity, FloatArray] = field(default_factory=dict)
    """The values of each series ``document`` writes as its length, for a version saved
    from a ``NetworkModel``."""

    carried_from: StoredSeries | None = None
    """The parent version's parquet, unpacked from its commit. A document read back out
    of storage holds no values for a series it sent to parquet, so this version copies
    those numbers across or it names numbers that nothing holds."""

    removed_series: frozenset[SeriesIdentity] = frozenset()

    kept_timesteps: tuple[int, ...] | None = None

    series_sources: Mapping[SeriesIdentity, SeriesIdentity] = field(default_factory=dict)
    """The series whose rows a renamed component's series takes from ``carried_from``."""

    keeps_parent_partitions: bool = False
    """The document renames no series of the parent's partitions, and drops none from a
    partition it still names, so the version carries the parent's partition blobs and the
    mirror keeps its own files."""

    keeps_parent_run_values: bool = False
    """With ``keeps_parent_partitions``, the version carries the parent's run values file
    too, so it keeps the parent's results whole."""

    carried_files: Mapping[str, str] = field(default_factory=dict)
    """The parent's partition files this version keeps, each by its blob sha, under its
    path below the series directory. A series save carries every file that holds no
    changed series; every other save carries none and writes the lot."""

    parent_layout: ParentSeriesLayout | None = None
    """What the parent commit holds under its series directory. The mirror carries files
    by name, so it must first prove it holds the same layout."""

    series_to_write: frozenset[SeriesIdentity] | None = None
    """Of the series this version keeps from its parent, the ones it writes again. None
    writes every one of them. With ``carried_files`` these two cover the version: a file
    is carried, or the series in it are written."""

    copied_from: CopiedFrom | None = None

    authoring_import_id: str | None = None

    run_values: Path | None = None
    """The version's run values file, unpacked from the handover, or None when it holds
    none."""

    @property
    def status(self) -> str:
        return str(self.document[_STATUS])


class _Committed(NamedTuple):
    commit_sha: str
    document: dict[str, Any]
    """The document as the commit holds it, every series tagged with its form."""
    partitions: StoredSeries
    """The commit's partition files, which the mirror copies."""
    aggregates: Path | None = None
    """The aggregates of those partitions, which the mirror copies rather than working
    out a second time (#2801, decision 32)."""


class _Written(NamedTuple):
    info: VersionInfo
    advanced: bool
    """Whether the current ref now points at this version."""


class _CommitContent(NamedTuple):
    record: NetworkRecord
    document: dict[str, Any] | None
    """The commit's document, where building the record had to parse it, and None where
    the per-commit cache answered instead."""


@dataclass(frozen=True)
class _WriteRequest:
    """The parent version this write builds on is not here: each caller resolves it
    differently."""

    key: NetworkKey
    content: VersionContent | SeriesChange
    status: NetworkStatus | None
    title: str
    description: str
    restored_from: VersionId | None = None
    components_change: ComponentsChange | None = None
    """The components change a series change is written with."""

    @property
    def components(self) -> ComponentsChange | None:
        if isinstance(self.content, ComponentsChange):
            return self.content
        return self.components_change

    @property
    def authored_by(self) -> RunAttempt | None:
        return (
            self.content.authored_by
            if isinstance(self.content, SolveResult | InputsChange)
            else None
        )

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
    def series_values(self) -> dict[SeriesIdentity, FloatArray]:
        network = self.whole_network
        return {} if network is None else dict(network.iterate_series_values())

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
    def series_sources(self) -> dict[SeriesIdentity, SeriesIdentity]:
        components = self.components
        return {} if components is None else list_renamed_series(components)

    @property
    def run_id(self) -> str | None:
        return self.authored_by.run_id if self.authored_by is not None else None

    @property
    def attempt_id(self) -> str | None:
        return self.authored_by.attempt_id if self.authored_by is not None else None

    @property
    def authoring_step(self) -> AuthoringStep | None:
        return self.content.authored_by if isinstance(self.content, StepSave) else None

    @property
    def replay_id(self) -> str | None:
        return _find_replay_id(self.key, self.content)


# SHA-1 or SHA-256, lower case, as git prints it.
_COMMIT_ID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")


def _find_named_version(version_id: VersionId) -> VersionId | None:
    """``_get_commit_sha`` reads None as the current version, which is what LATEST names."""
    return None if version_id == VersionId.LATEST else version_id


def _find_the_mirrors_document(
    files: MirroredFiles, built: Sequence[MirroredSeries]
) -> dict[str, Any] | None:
    """The document this read found with ``files``, or else a read of it through the
    record cache, so a catalog never keeps a parse the cache's budget refuses."""
    for mirrored in built:
        if mirrored.files is files:
            return mirrored.document
    return files.read_document()


def _build_segments(key: NetworkKey) -> tuple[str, str]:
    return encode_project_segment(key.project), encode_segment(key.name)


def _build_attempt_ref(replay_id: str) -> str:
    """The ref naming the version one attempt or one workflow step authored. Written in the
    same transaction as the version ref, so a replayed publish finds it in one call instead
    of scanning every version.

    Keyed by the attempt rather than by the run: a retry is a second attempt at the same
    run, and it must be able to author the version its predecessor failed to.

    The id is encoded like every other name a ref carries, so no id can be illegal.
    """
    prefix = GitJsonNetworkWarehouse.build_attempt_refs_prefix()
    return f"{prefix}{encode_segment(replay_id)}"


def _find_replay_id(key: NetworkKey, content: VersionContent | SeriesChange) -> str | None:
    """What one write is replayed under: a run's attempt, or a workflow step's save of one
    network, because one step can save more than one network."""
    if isinstance(content, SolveResult | InputsChange):
        return content.authored_by.attempt_id
    if isinstance(content, StepSave):
        step = content.authored_by
        identity = (encode_segment(step.workflow_run_id), encode_segment(step.step_key))
        # A run id or a step key can hold a "/", and no attempt id holds one.
        return "/".join(("workflow-step", *identity, *_build_segments(key)))
    return None


def _find_step_the_mirror_keeps(
    step: AuthoringStep | None, parent_sha: str | None
) -> AuthoringStep | None:
    """JsonNetworkWarehouse keeps a step only on the version that created the network."""
    return step if parent_sha is None else None


def _holds_results(save: _Save) -> bool:
    """Whether this write brings the results a result figure reads. A save that keeps the
    parent's partitions brings none of its own: only a derived values change also keeps the
    parent's results, and every other such save cleared them."""
    return save.status == NetworkStatus.SUCCEEDED.value and not save.keeps_parent_partitions


def _find_run_values(write_request: _WriteRequest, scratch: Path) -> Path | None:
    content = write_request.content
    if not isinstance(content, SolveResult) or content.handover is None:
        return None
    unpacked = scratch / RUN_VALUES_FILE
    return unpacked if copy_run_values(content.handover.run_values, unpacked) else None


def _build_version_info_from_commit(commit_sha: str, metadata: _git.CommitMetadata) -> VersionInfo:
    return VersionInfo(
        version_id=VersionId(commit_sha),
        version_number=metadata.version_number,
        title=metadata.title,
        description=metadata.description,
        created_at=metadata.created_at,
        parent_version_id=VersionId(metadata.parent_sha) if metadata.parent_sha else None,
        authoring_run_id=metadata.authoring_run_id if metadata.authoring_run_id else None,
        restored_from=VersionId(metadata.restored_from) if metadata.restored_from else None,
        status=NetworkStatus(metadata.status),
        copied_from=metadata.copied_from,
        authoring_import_id=metadata.authoring_import_id,
        authoring_step=metadata.authoring_step,
    )


class GitJsonNetworkWarehouse(NetworkWarehouse):
    @property
    def keeps_history(self) -> bool:
        return True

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
        index_path: Path | None = None,
        parsed_document_bytes: int = PARSED_DOCUMENT_CACHE_BYTES,
        hash_process_count: int | None = None,
        long_lived_reader: bool = True,
        in_process_writes: bool = True,
    ) -> None:
        _git.validate_git_installed()
        self._root = root
        self._reader = (
            _git.build_git_reader(root) if long_lived_reader and _git.can_run_git_reader() else None
        )
        self._reads = _git.CachedReads(root, parsed_document_bytes, self._reader)
        self._index = CurrentNetworkIndex(
            root, NetworkIndex(index_path or root / STATE_DIRECTORY / INDEX_FILE_NAME), self._reads
        )
        _git.create_repository_if_absent(
            root,
            before_the_scan=partial(_git_rename.finish_every_pending_rename, index=self._index),
            reads=self._reads,
        )
        if in_process_writes and _git.can_write_in_process(root):
            self._reads.writer = _git.build_git_writer(root)
        self._records = RecordCache()
        self._hash_process_count = hash_process_count or _git.calculate_default_hash_process_count()
        self._max_inline_length = max_inline_length
        self._limits = limits or DuckdbLimits.build_default(root)
        self._mirror = NetworkMirror(root, max_inline_length, self._limits)
        self._mirror_reads = MirrorReads(
            self._reads, self._limits, MirrorRecordCache(parsed_document_bytes)
        )
        self._catalogs = ReadCatalogs()
        self.write_packed_refs()
        self._reconcile_a_missing_mirror()
        if self._index.is_new:
            self._index.save_index()
        else:
            self.update_index()

    @property
    def reads(self) -> _git.CachedReads:
        return self._reads

    def stop(self) -> None:
        self._catalogs.stop()
        self._reads.stop()

    @property
    def index(self) -> CurrentNetworkIndex:
        return self._index

    def write_packed_refs(self) -> None:
        _git.write_packed_refs(self._root)

    def run_garbage_collection_when_due(self) -> None:
        # The reader holds the packs it read open: before, so Windows can delete the ones gc
        # replaces; after, so a read during gc does not keep a deleted pack's disk space.
        self._reads.stop()
        _git.run_garbage_collection_when_due(
            self._root, self._root / STATE_DIRECTORY / _git.GARBAGE_COLLECTION_MARKER
        )
        self._reads.stop()

    def update_index(self) -> None:
        """Puts in step each row whose ``current`` ref moved or went without this warehouse."""
        self._index.update_index()

    def write_missing_series_aggregates(self) -> None:
        """Only the mirror's records: a commit cannot change, so an earlier version keeps
        the file its save wrote."""
        self._mirror.write_missing_series_aggregates()

    def write_missing_commit_aggregates(
        self,
        key: NetworkKey,
        version_id: VersionId,
        writer: SeriesAggregatesWriter | None = None,
    ) -> bool:
        """Each aggregate of the version's series, worked out where its commit holds none
        and pointed at by its ref, as a version whose commit holds none needs. True where the
        version held none and this answered it: a version with nothing to group writes an
        empty blob, so no later call works that version out again."""
        commit_sha = self._get_commit_sha(key, version_id)
        if not self._holds_no_aggregates_file(commit_sha):
            return False
        blob_sha = self._build_the_aggregates_blob(
            key, commit_sha, writer or write_stored_aggregates
        )
        self._write_after_any_pending_rename(
            lambda: self._write_aggregates_ref(key, commit_sha, blob_sha)
        )
        return True

    def _holds_no_aggregates_file(self, commit_sha: str) -> bool:
        """A ref holding the empty blob says the version was tried, and reads as no file,
        so the two reads together are what says there is work to do."""
        return (
            _git.find_aggregates_sha(self._root, commit_sha, reader=self._reader) is None
            and _git.find_aggregates_ref_sha(self._root, commit_sha, reader=self._reader)
            == _git.UNBORN
        )

    def _build_the_aggregates_blob(
        self, key: NetworkKey, commit_sha: str, writer: SeriesAggregatesWriter
    ) -> str:
        _, name = _build_segments(key)
        lengths = read_parquet_series_lengths(self._read_document_at_commit(name, commit_sha))
        with TemporaryDirectory() as scratch:
            written = self._write_the_aggregates_file(commit_sha, Path(scratch), lengths, writer)
            return _git.write_objects_from_files(self._root, [written])[0]

    def _write_the_aggregates_file(
        self,
        commit_sha: str,
        scratch: Path,
        lengths: Mapping[SeriesIdentity, int],
        writer: SeriesAggregatesWriter,
    ) -> Path:
        """An empty file where the version keeps every series in its document, which the
        read aggregates from the numbers already there, and where the statement could not
        group the values."""
        written = scratch / _git.AGGREGATES_FILE
        if lengths and writer(
            _git.extract_series_holding(self._root, commit_sha, scratch, self._limits, lengths),
            written,
            self._limits,
        ):
            return written
        written.write_bytes(b"")
        return written

    def _write_aggregates_ref(self, key: NetworkKey, commit_sha: str, blob_sha: str) -> None:
        """Under the lock a delete holds, so no ref outlives its version."""
        with self._mirror.hold(key):
            self._validate_the_version_takes_a_ref(key, commit_sha)
            expected = _git.find_aggregates_ref_sha(self._root, commit_sha, reader=self._reader)
            _git.write_aggregates_ref(
                self._root, commit_sha, blob_sha, expected=expected, writer=self._reads.writer
            )

    def _reconcile_a_missing_mirror(self) -> None:
        """The other direction of ``_git.create_repository_if_absent``'s scan, which asks
        only whether the mirror has an edit to import: this asks whether the mirror holds
        what git holds at all, and repairs it when it does not.

        Three cases, and the publish marker is what separates them.

        No mirror record and **a marker**: it was deleted under NON_VERSIONED while
        git was not looking, so the delete is carried into git - the same
        newest-edit-wins rule an out-of-band edit gets. Without it the record is
        resurrected on the next construction.

        No mirror record and **no marker**: it was never mirrored, which is every
        record in a root written before the mirror existed, and also a fresh
        ``_create_the_first_version`` whose mirror write failed. Its current version is
        published now; without that it stays invisible to NON_VERSIONED until some later
        write happens to touch it.

        A mirror record whose **marker names a version that is no longer current**:
        a publish that never completed - git moved on and the mirror did not. The
        current version is published over it. The forward scan cannot see this at
        all, because the mirror file it would compare is untouched.

        Runs here rather than in ``create_repository_if_absent`` because publishing a mirror needs
        this adapter's own inline-length and DuckDB limits, which the record would
        otherwise be split differently by than every later write to it.
        """
        held_refs = _git.read_network_refs(self._root)
        mirror_root = self._root / PROJECTS_DIRECTORY
        markers = _git.read_published_mirror_markers(
            self._root, list(held_refs.items()), reader=self._reader
        )
        # Logged for the whole pass, but nothing is decided from it - see the
        # per-record check below. Only a record with a marker was mirrored, so only
        # then is a missing root a lost volume rather than one never written.
        if markers and not mirror_root.is_dir():
            logger.error(
                "the NON_VERSIONED mirror root %s is unavailable; keeping every git network "
                "record that was mirrored before rather than reading its absence as a deletion",
                mirror_root,
            )
        for (project, name), refs in held_refs.items():
            if refs.current is None:
                continue
            held = build_network_record_path_from_segments(self._root, project, name).exists()
            marker = markers.get((project, name))
            if held and (marker is None or marker.commit_sha == refs.current):
                continue
            if (
                not held
                and marker is not None
                and not build_network_directory_from_segments(self._root, project, name).is_dir()
            ):
                # This record's own directory, not the shared mirror root: a JSON
                # delete unlinks the document and leaves that directory (it only
                # discards the series beside it), so its absence means the tree went
                # rather than the record. Per-record because the root is not a stable
                # signal - publishing any *other* record recreates it, so the project
                # pass would then read a tree the network pass had just rebuilt as
                # proof that a project it was protecting had been deleted.
                #
                # Decided before the lock, not inside it, for that same reason:
                # `record_lock` creates the record's parent directory.
                continue
            key = self._read_metadata_at_commit(name, refs.current).network_key
            with self._mirror.hold(key):
                # Rechecked under the lock, as everything acting on this decision is:
                # the listing above is older than the lock, so a live write may have
                # published the mirror, or a delete removed the record, in between.
                if not self.exists(key):
                    continue
                if (
                    build_network_record_path_from_segments(self._root, project, name).exists()
                    != held
                ):
                    continue
                if held or marker is None:
                    self._publish_version(key, project, name, self._get_commit_sha(key, None))
                else:
                    logger.info(
                        "network %r (project %r) was deleted where NON_VERSIONED reads it; "
                        "carrying that deletion into git",
                        key.name,
                        key.project,
                    )
                    self.delete(key)

    def _publish_version(self, key: NetworkKey, project: str, name: str, commit_sha: str) -> None:
        """Call under ``self._mirror.hold(key)``. The commit's own document and its own
        parquet, copied across. Reading the version instead would put every stored number
        into Python to write a document the commit already holds.

        The files are copied, never written again: a second write splits a group into a
        different number of files, and a later save could then carry none of them.
        """
        metadata = self._reads.read_commit_metadata(commit_sha)
        with TemporaryDirectory() as scratch:
            mtime_ns = self._mirror.save_network_over_partitions(
                key,
                self._read_document_at_commit(name, commit_sha),
                _git.extract_series(self._root, commit_sha, Path(scratch), self._limits),
                created_at=self._reads.read_root_commit_date(commit_sha),
                authoring_import_id=metadata.authoring_import_id,
                run_values=_git.find_run_values(self._root, commit_sha, Path(scratch)),
                authoring_step=_find_step_the_mirror_keeps(
                    metadata.authoring_step, metadata.parent_sha
                ),
            )
        _git.record_mirror_publish(
            self._root,
            _git.build_network_mirror_ref(project, name),
            mtime_ns,
            commit_sha,
            writer=self._reads.writer,
        )
        logger.info(
            "published network %r (project %r) where NON_VERSIONED reads it", key.name, key.project
        )

    @classmethod
    def build_networks_ref(cls) -> str:
        return f"{_git.REF_ROOT}/networks/"

    @classmethod
    def build_network_project_ref(cls, project_segment: str, name_segment: str) -> str:
        return f"{cls.build_networks_ref()}{project_segment}/{name_segment}"

    @classmethod
    def build_network_current_ref(cls, project_segment: str, name_segment: str) -> str:
        return cls.build_network_project_ref(project_segment, name_segment) + "/current"

    @classmethod
    def build_network_versions_prefix(cls, project_segment: str, name_segment: str) -> str:
        return cls.build_network_project_ref(project_segment, name_segment) + "/versions/"

    @classmethod
    def build_network_version_ref(
        cls, project_segment: str, name_segment: str, version_id: str
    ) -> str:
        return (
            cls.build_network_project_ref(project_segment, name_segment) + f"/versions/{version_id}"
        )

    @classmethod
    def build_attempt_refs_prefix(cls) -> str:
        return _git.ATTEMPT_REFS_PREFIX

    def _write_version(self, key: NetworkKey, save: _Save) -> _Written:
        project, name = _build_segments(key)
        with TemporaryDirectory() as scratch:
            save = self._build_save_with_figures(save)
            committed = self._commit_network(
                name, save, StoredSeries(Path(scratch) / _git.SERIES_DIRECTORY, self._limits)
            )
            # Held across the ref transaction and the mirror write so the two move
            # together, and so a run's refs cannot land after a delete removed every ref
            # it found.
            with self._mirror.hold(key):
                refs = self._read_refs_of(key, save.parent_sha)
                # A rename that stopped before its ref transaction has moved the mirror
                # but not the refs, so a save here would recreate the old mirror record.
                if self._is_a_rename_pending(key, refs):
                    raise _PendingRenameError(key.project)
                self._validate_what_this_builds_on(key, save, refs)
                advanced = self._point_refs_at(key, committed.commit_sha, save)
                if advanced:
                    self._index.save_network(
                        NetworkSegments(project, name), committed.commit_sha, committed.document
                    )
                if advanced and save.keeps_parent_partitions:
                    self._publish_onto_held_partitions(key, save, committed.commit_sha)
                elif advanced and save.carried_files:
                    self._publish_over_carried_partitions(key, save, committed)
                elif advanced:
                    self._publish_committed(key, save, committed)
        info = _build_version_info_from_commit(
            committed.commit_sha, self._reads.read_commit_metadata(committed.commit_sha)
        )
        self._set_committed_record(name, committed, info)
        return _Written(info, advanced)

    def _build_save_with_figures(self, save: _Save) -> _Save:
        """The save with each headline figure this write can fill in its document's
        metadata (#2801). The mirror writes this document too, so both hold the figures."""
        series = WrittenSeries(
            save.document,
            series_values=save.series_values,
            incoming=save.reader,
            carried_from=save.carried_from,
            removed=save.removed_series,
            kept_timesteps=save.kept_timesteps,
            sources=save.series_sources,
        )
        run_values = save.run_values
        document = build_document_with_figures(
            save.document,
            # A save that keeps the parent's partitions carries no reader for them, and a
            # save that carries some of them extracted only the files its own series sit
            # in. Either way a figure over a series this write cannot read would sum the
            # cells it did read and store that as the whole number, so neither reads one:
            # the figure is stored as not worked out and the filling job answers it.
            read_series=None if save.keeps_parent_partitions or save.carried_files else series.read,
            read_run_values=None
            if run_values is None
            else lambda query: read_run_value_table(run_values, save.document, query, self._limits),
            fills_results=_holds_results(save),
            limits=self._limits,
            computed_measures=read_computed_measures(run_values, self._limits),
            network=save.model,
        )
        return replace(save, document=document)

    def _set_committed_record(
        self, name_segment: str, committed: _Committed, info: VersionInfo
    ) -> None:
        created_at = self._reads.read_root_commit_date(committed.commit_sha)
        try:
            record = build_record(committed.document, created_at=created_at, version=info)
        except (KeyError, TypeError, ValueError):
            # The refs already name this version, so the next read reports it, not the save.
            return
        self._records.set_record(committed.commit_sha, name_segment, record)

    def _publish_committed(self, key: NetworkKey, save: _Save, committed: _Committed) -> None:
        """Call under ``self._mirror.hold(key)``."""
        project, name = _build_segments(key)
        mtime_ns = self._mirror.save_network_over_partitions(
            key,
            committed.document,
            committed.partitions,
            aggregates=committed.aggregates,
            created_at=self._reads.read_root_commit_date(committed.commit_sha),
            authoring_import_id=save.authoring_import_id,
            run_values=save.run_values,
            authoring_step=_find_step_the_mirror_keeps(save.authoring_step, save.parent_sha),
        )
        _git.record_mirror_publish(
            self._root,
            _git.build_network_mirror_ref(project, name),
            mtime_ns,
            committed.commit_sha,
            writer=self._reads.writer,
        )

    def _publish_onto_held_partitions(self, key: NetworkKey, save: _Save, commit_sha: str) -> None:
        """Call under ``self._mirror.hold(key)``. The mirror keeps its own partitions only
        while it holds the parent: one a failed publish left behind holds other numbers, and
        one written under another inline limit holds inline what this document sends to
        parquet, so either way it takes the whole commit instead."""
        project, name = _build_segments(key)
        if not self._holds_the_parent_of(key, save):
            self._publish_version(key, project, name, commit_sha)
            return
        mtime_ns = self._mirror.save_network_onto_held_partitions(
            key, save.document, keeps_run_values=save.keeps_parent_run_values
        )
        if mtime_ns is None:
            self._publish_version(key, project, name, commit_sha)
            return
        _git.record_mirror_publish(
            self._root,
            _git.build_network_mirror_ref(project, name),
            mtime_ns,
            commit_sha,
            writer=self._reads.writer,
        )

    def _publish_over_carried_partitions(
        self, key: NetworkKey, save: _Save, committed: _Committed
    ) -> None:
        """Call under ``self._mirror.hold(key)``. The mirror takes the files the commit
        wrote and keeps its own copy of each carried file, so it copies only what the
        save changed. It can do that only while it holds the parent, as
        ``_publish_onto_held_partitions`` can."""
        project, name = _build_segments(key)
        mtime_ns = (
            self._mirror.save_network_over_carried_partitions(
                key,
                committed.document,
                committed.partitions,
                save.carried_files,
                save.parent_layout,
            )
            if save.parent_layout is not None and self._holds_the_parent_of(key, save)
            else None
        )
        if mtime_ns is None:
            self._publish_version(key, project, name, committed.commit_sha)
            return
        _git.record_mirror_publish(
            self._root,
            _git.build_network_mirror_ref(project, name),
            mtime_ns,
            committed.commit_sha,
            writer=self._reads.writer,
        )

    def _holds_the_parent_of(self, key: NetworkKey, save: _Save) -> bool:
        """Whether the mirror record is the version this save builds on, untouched since
        its own publish."""
        project, name = _build_segments(key)
        published = _git.find_mirror_publish(
            self._root, _git.build_network_mirror_ref(project, name), reader=self._reader
        )
        path = build_network_record_path_from_segments(self._root, project, name)
        return (
            published is not None
            and published.commit_sha == save.parent_sha
            and path.exists()
            and path.stat().st_mtime_ns == published.mtime_ns
        )

    def _read_refs_of(
        self, key: NetworkKey, *versions: VersionId | str | None, also: Sequence[str] = ()
    ) -> _git.RefSnapshot:
        """The network's ``current`` ref, its project's rename intent and the named
        versions' refs, in one read. A version the snapshot was not asked for reads as
        absent. Read again under any lock taken after it."""
        project, name = _build_segments(key)
        return _git.read_refs(
            self._root,
            GitJsonNetworkWarehouse.build_network_current_ref(project, name),
            _git_rename.build_intent_ref(key.project),
            _git_network_rename.build_intent_ref(key),
            *(
                GitJsonNetworkWarehouse.build_network_version_ref(project, name, str(version))
                for version in versions
                if version is not None and _COMMIT_ID.fullmatch(str(version))
            ),
            *also,
            reader=self._reader,
        )

    def _read_whole_namespace_of(self, key: NetworkKey, *also: str) -> _git.RefSnapshot:
        """Every ref of the network, which grows with its history: for a listing or a
        delete, which need every version."""
        project, name = _build_segments(key)
        return _git.read_refs(
            self._root,
            f"{GitJsonNetworkWarehouse.build_network_project_ref(project, name)}/",
            _git_rename.build_intent_ref(key.project),
            _git_network_rename.build_intent_ref(key),
            *also,
        )

    @staticmethod
    def _find_current_sha(key: NetworkKey, refs: _git.RefSnapshot) -> str | None:
        return refs.find(GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(key)))

    @staticmethod
    def _is_a_rename_pending(key: NetworkKey, refs: _git.RefSnapshot) -> bool:
        """``refs`` must hold the rename intents ``_read_refs_of`` reads."""
        return (
            refs.find(_git_rename.build_intent_ref(key.project)) is not None
            or refs.find(_git_network_rename.build_intent_ref(key)) is not None
        )

    def _validate_what_this_builds_on(
        self, key: NetworkKey, save: _Save, refs: _git.RefSnapshot
    ) -> None:
        """The record and parent this save derives from, rechecked under the lock: a delete
        or rename landing after they were resolved would publish a version whose parent no
        ref names. A first version is the one save whose record is absent by design.
        """
        if self._find_current_sha(key, refs) is None:
            if save.current.expected != _git.UNBORN:
                raise_logged(logger, NetworkNotFoundError(key))
            return
        if save.parent_sha is not None:
            self._get_version_sha(key, VersionId(save.parent_sha), refs)

    def _point_refs_at(self, key: NetworkKey, commit_sha: str, save: _Save) -> bool:
        """Whether the current ref now points at this version."""
        try:
            _git.update_refs(
                self._root,
                self._build_ref_updates(key, commit_sha, save),
                writer=self._reads.writer,
            )
        except GitCommandError:
            guard = save.current
            if not guard.required and self._has_tip_moved(guard):
                # Someone saved while the solve ran. The results are still a version;
                # they just do not become the current one.
                _git.update_refs(
                    self._root,
                    self._build_ref_updates(key, commit_sha, save, advance=False),
                    writer=self._reads.writer,
                )
                return False
            self._validate_unmoved_tip(key, guard)
            raise
        return True

    def _build_ref_updates(
        self, key: NetworkKey, commit_sha: str, save: _Save, *, advance: bool = True
    ) -> list[_git.RefUpdate]:
        project, name = _build_segments(key)
        updates = [
            _git.RefUpdate(
                GitJsonNetworkWarehouse.build_network_version_ref(project, name, commit_sha),
                commit_sha,
                _git.UNBORN,
            )
        ]
        if save.replay_id is not None:
            updates.append(
                _git.RefUpdate(_build_attempt_ref(save.replay_id), commit_sha, _git.UNBORN)
            )
        if save.parent_sha is not None:
            # A no-op update, for the effect of its expected value: the parent's sha is
            # read before the record lock is taken, so without this the parent's ref can
            # go in between and the child would record a parent no read can resolve.
            parent_ref = GitJsonNetworkWarehouse.build_network_version_ref(
                project, name, save.parent_sha
            )
            updates.append(_git.RefUpdate(parent_ref, save.parent_sha, save.parent_sha))
        if advance:
            updates.append(_git.RefUpdate(save.current.ref, commit_sha, save.current.expected))
        return updates

    def _has_tip_moved(self, guard: _TipGuard) -> bool:
        return (
            _git.find_ref_sha(self._root, guard.ref, reader=self._reader) or _git.UNBORN
        ) != guard.expected

    def _validate_unmoved_tip(self, key: NetworkKey, guard: _TipGuard) -> None:
        """Read the ref back rather than parse git's message: what it holds now says
        which failure this was. Returning means git failed for its own reasons, and
        the caller rethrows.
        """
        found = _git.find_ref_sha(self._root, guard.ref, reader=self._reader) or _git.UNBORN
        expected = guard.expected
        if found == expected:
            return
        if expected == _git.UNBORN:
            # The caller asserted the network was absent and it is now present, so
            # another writer created it: a duplicate, not a lost update.
            raise_logged(logger, NetworkAlreadyExistsError(key))
        raise_logged(logger, VersionConflictError(key, VersionId(expected), VersionId(found)))

    def _commit_network(
        self, name_segment: str, save: _Save, partitions: StoredSeries
    ) -> _Committed:
        """``partitions`` is where the commit's partition files are written, and stay."""
        aggregates = partitions.location.parent / _git.AGGREGATES_FILE
        tree_sha, document = self._write_tree(name_segment, save, partitions, aggregates)
        commit_sha = _git.commit_tree(
            self._root,
            tree_sha,
            save.parent_sha,
            save.title,
            save.description,
            self._read_version_number_after(save.parent_sha),
            authoring_run_id=save.authoring_run_id,
            status=save.status,
            authoring_attempt_id=save.attempt_id,
            copied_from=save.copied_from,
            restored_from=save.restored_from,
            identity=self._reads.read_commit_identity(),
            authoring_import_id=save.authoring_import_id,
            authoring_step=save.authoring_step,
            writer=self._reads.writer,
        )
        self._reads.set_commit_root(commit_sha, save.parent_sha)
        return _Committed(
            commit_sha, document, partitions, aggregates if aggregates.is_file() else None
        )

    def _write_tree(
        self, name_segment: str, save: _Save, partitions: StoredSeries, aggregates: Path
    ) -> tuple[str, dict[str, Any]]:
        """The tree, and the document it holds."""
        if save.keeps_parent_partitions and save.parent_sha is not None:
            tree_sha = _git.write_network_tree_over_partitions(
                self._root,
                name_segment,
                save.document,
                save.parent_sha,
                keeps_run_values=save.keeps_parent_run_values,
                reader=self._reader,
                writer=self._reads.writer,
            )
            return tree_sha, save.document
        version_to_write = build_version_without_removed_series(
            build_version_with_incoming_series(
                build_version_to_write(save.document, self._max_inline_length, save.series_values),
                save.reader,
            ),
            save.removed_series,
        )
        tree_sha = _git.write_network_tree(
            self._root,
            name_segment,
            build_version_copying_only(version_to_write, save.series_to_write),
            partitions,
            save.carried_from,
            save.kept_timesteps,
            save.series_sources,
            save.run_values,
            aggregates,
            save.carried_files,
            self._hash_process_count,
            writer=self._reads.writer,
        )
        return tree_sha, version_to_write.document

    def _read_version_number_after(self, parent_sha: str | None) -> int:
        if parent_sha is None:
            return 1
        return self._reads.read_commit_metadata(parent_sha).version_number + 1

    def _write_after_any_pending_rename(self, write: Callable[[], _WriteResult]) -> _WriteResult:
        while True:
            try:
                return write()
            except _PendingRenameError as pending:
                self.rename_every_pending_project(pending.project)

    def is_a_rename_pending(self, key: NetworkKey) -> bool:
        """Whether a stopped rename of the network's project, or of any network in it,
        still holds its intent ref."""
        networks = _git.list_refs(self._root, _git_network_rename.build_intents_prefix(key.project))
        return bool(networks) or _git_rename.is_a_rename_pending_naming(self._root, key.project)

    def rename_every_pending(self, project: str) -> None:
        self.rename_every_pending_project(project)

    def publish_missing_record(self, key: NetworkKey) -> None:
        """The mirror record of a network git holds, written again where it is missing.

        A view save creates the network's mirror directory, and the next start reads
        a directory with a publish marker and no record as a delete made where
        NON_VERSIONED reads, and deletes the network from git. The marker goes first, and
        before any lock creates the directory: a stop part way then leaves a network that
        was never mirrored, which the next start publishes.
        """
        project, name = _build_segments(key)
        record = build_network_record_path_from_segments(self._root, project, name)
        if record.exists() or self.is_a_rename_pending(key) or not self.exists(key):
            return
        marker = _git.build_network_mirror_ref(project, name)
        stale = _git.find_ref_sha(self._root, marker, reader=self._reader)
        # A publish that lands after this check moves the marker, and keeps it.
        if record.exists():
            return
        if stale is not None:
            _git.delete_ref_unless_moved(self._root, marker, stale, writer=self._reads.writer)
        with self._mirror.hold(key):
            if not record.exists() and self.exists(key):
                self._publish_version(key, project, name, self._get_commit_sha(key, None))

    def rename_every_pending_project(self, project: str) -> None:
        """Call with no lock held: finishing a rename takes the project locks first."""
        _git_rename.finish_the_pending_renames_naming(
            self._root, ProjectMirror(self._root), project, index=self._index
        )
        _git_network_rename.rename_every_pending_network(self._root, project, index=self._index)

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
        return self._write_after_any_pending_rename(
            lambda: self._add_to_an_existing_project(
                network, title, description, copied_from, authoring_import_id, authoring_step
            )
        )

    def _add_to_an_existing_project(
        self,
        network: NetworkModel,
        title: str,
        description: str,
        copied_from: CopiedFrom | None,
        authoring_import_id: str | None,
        authoring_step: AuthoringStep | None,
    ) -> VersionInfo:
        with project_lock(self._root, network.project_name):
            refs = self._read_refs_of(
                network.network_key,
                also=[
                    build_project_current_ref(encode_project_segment(network.project_name)),
                    _git_network_rename.build_intents_prefix(network.project_name),
                ],
            )
            if self._is_a_rename_pending(network.network_key, refs) or refs.list_under(
                _git_network_rename.build_intents_prefix(network.project_name)
            ):
                raise _PendingRenameError(network.project_name)
            if not has_git_project(refs, network.project_name):
                raise_logged(logger, ProjectNotFoundError(network.project_name))
            return self._create_the_first_version(
                network,
                title=title,
                description=description,
                copied_from=copied_from,
                authoring_import_id=authoring_import_id,
                authoring_step=authoring_step,
                refs=refs,
            )

    def _create_the_first_version(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        copied_from: CopiedFrom | None = None,
        refs: _git.RefSnapshot | None = None,
        authoring_import_id: str | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: `add()` validates the
        project exists before delegating here - mirrors
        JsonNetworkWarehouse._create_the_first_version.
        """
        network = build_network_without_figures(network)
        key = network.network_key
        project, name = _build_segments(key)
        current_ref = GitJsonNetworkWarehouse.build_network_current_ref(project, name)
        held = refs if refs is not None else self._read_refs_of(key)
        if self._find_current_sha(key, held) is not None:
            raise_logged(logger, NetworkAlreadyExistsError(key))
        record = build_network_record_path(self._root, key.project, key.name)
        with self._mirror.hold(key):
            # An add that overtook this one has published its record under this lock, and
            # its views are not left over.
            if not record.exists():
                discard_views(record)
        info = self._write_version(
            key,
            _Save(
                network.serialize_with_series_lengths(),
                model=network,
                title=title,
                description=description,
                parent_sha=None,
                current=_TipGuard(current_ref, _git.UNBORN),
                series_values=dict(network.iterate_series_values()),
                copied_from=copied_from,
                authoring_import_id=authoring_import_id,
                authoring_step=authoring_step,
            ),
        ).info
        logger.info(
            "created network %r (project %r) version %d", key.name, key.project, info.version_number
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
        write_request = _WriteRequest(key, content, status, title, description, restored_from)
        replay_id = _find_replay_id(key, content)
        if replay_id is None:
            return self._write_after_any_pending_rename(
                lambda: self._write_version_appended_by_a_person(
                    write_request, parent_version_id, expected_version_id
                )
            )
        return self._write_after_any_pending_rename(
            lambda: self._write_version_appended_by_a_run(
                write_request, parent_version_id, replay_id
            )
        )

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
        write_request = _WriteRequest(
            key, change, None, title, description, components_change=applied
        )
        return self._write_after_any_pending_rename(
            lambda: self._write_series_appended_by_a_person(
                write_request, change, expected_version_id
            )
        )

    def _write_series_appended_by_a_person(
        self,
        write_request: _WriteRequest,
        change: SeriesChange,
        expected_version_id: VersionId | None,
    ) -> SeriesWriteResult:
        key = write_request.key
        refs = self._read_refs_of(key, VersionId.LATEST)
        guard = self._build_tip_guard(key, None, refs)
        _, name = _build_segments(key)
        document = self._build_document_for_write(write_request, name, guard.expected)
        reader = ValidatedSeriesReader.build_for_document(
            key,
            document,
            ParquetSeriesReader(change.series_to_write, self._limits, self._max_inline_length),
            change.removed_series,
        )
        plan = self._build_carry_plan(write_request, name, guard.expected, document, reader)
        with TemporaryDirectory() as scratch:
            carried = self._build_carried_series(
                write_request,
                document,
                guard.expected,
                Path(scratch),
                files=plan.build_files_to_extract(set(reader.lengths) | change.removed_series),
            )
            comparison = read_series_comparison(
                document, reader, carried, change.removed_series, write_request.series_sources
            )
            if not comparison.changed and write_request.components is None:
                logger.info(
                    "a series change to network %r (project %r) changed nothing",
                    key.name,
                    key.project,
                )
                current = _build_version_info_from_commit(
                    guard.expected, self._reads.read_commit_metadata(guard.expected)
                )
                return SeriesWriteResult(current, False, comparison.changed, comparison.unchanged)
            self._build_tip_guard(key, expected_version_id, refs)
            save = _Save(
                document,
                write_request.title,
                write_request.description,
                guard.expected,
                current=guard,
                reader=reader.build_narrowed(comparison.changed),
                carried_from=carried,
                removed_series=(change.removed_series & comparison.changed)
                - build_replaced_series(write_request.components),
                series_sources=write_request.series_sources,
                carried_files=plan.build_carried_files(comparison.changed),
                parent_layout=ParentSeriesLayout(
                    frozenset(plan.blobs_by_file), plan.parent_lengths
                ),
                series_to_write=None
                if plan.has_no_carried_file
                else plan.build_series_to_write(comparison.changed),
            )
            written = self._write_version(key, save)
        _log_the_person_write(key, written)
        return SeriesWriteResult(written.info, True, comparison.changed, comparison.unchanged)

    def _write_version_appended_by_a_person(
        self,
        write_request: _WriteRequest,
        parent_version_id: VersionId,
        expected_version_id: VersionId | None,
    ) -> VersionInfo:
        refs = self._read_refs_of(write_request.key, parent_version_id)
        guard = self._build_tip_guard(write_request.key, expected_version_id, refs)
        parent_sha = self._find_parent_sha(write_request.key, guard, parent_version_id, refs)
        written = self._write_version_and_publish(write_request, parent_sha, guard)
        self._log_the_write(write_request, written)
        return written.info

    def _write_version_appended_by_a_run(
        self, write_request: _WriteRequest, parent_version_id: VersionId, replay_id: str
    ) -> VersionInfo:
        """A workflow step's save goes this way too, replayed under its step."""
        refs = self._read_refs_of(write_request.key, parent_version_id)
        if self._find_current_sha(write_request.key, refs) is None:
            raise_logged(logger, NetworkNotFoundError(write_request.key))
        already = self._find_version_this_attempt_wrote(replay_id)
        if already is not None:
            logger.info("%s already authored a version; writing nothing", replay_id)
            return already
        parent_sha = self._get_version_sha(write_request.key, parent_version_id, refs)
        guard = self._build_tip_guard_advancing_from(write_request.key, parent_sha)
        written = self._write_version_once(write_request, parent_sha, guard, replay_id)
        self._log_the_write(write_request, written)
        return written.info

    def _write_version_once(
        self, write_request: _WriteRequest, parent_sha: str, guard: _TipGuard, replay_id: str
    ) -> _Written:
        """The lookup above runs before the per-network lock, so two replays of one
        attempt both read no version and both try to create the attempt ref unborn. The
        second loses the ref update; read the ref again rather than report a failure.
        """
        try:
            return self._write_version_and_publish(write_request, parent_sha, guard)
        except GitCommandError:
            written = self._find_version_this_attempt_wrote(replay_id)
            if written is None:
                raise
            logger.info("%s authored a version while this call waited; writing nothing", replay_id)
            return _Written(written, advanced=False)

    def _build_tip_guard_advancing_from(self, key: NetworkKey, parent_sha: str) -> _TipGuard:
        """What a run's save asks of the current ref: move from the version the run read.

        ``required=False``, because a person saving while the solve ran is ordinary. The
        version is written either way, and only the current one is at stake.
        """
        project, name = _build_segments(key)
        return _TipGuard(
            GitJsonNetworkWarehouse.build_network_current_ref(project, name),
            parent_sha,
            required=False,
        )

    def _write_version_and_publish(
        self, write_request: _WriteRequest, parent_sha: str, current: _TipGuard
    ) -> _Written:
        """The new version, as a commit.

        The parent's parquet stays unpacked for the whole write, for the commit tree to
        copy from. The mirror copies the commit's own partition files, and is written
        last.
        """
        _, name = _build_segments(write_request.key)
        document = self._build_document_for_write(write_request, name, parent_sha)
        keeps_parent_partitions = self._can_keep_parent_partitions(
            write_request, name, parent_sha, document
        )
        with TemporaryDirectory() as scratch:
            save = _Save(
                document,
                model=write_request.find_network_as_written(),
                title=write_request.title,
                description=write_request.description,
                parent_sha=parent_sha,
                current=current,
                authoring_run_id=write_request.run_id,
                attempt_id=write_request.attempt_id,
                replay_id=write_request.replay_id,
                authoring_step=write_request.authoring_step,
                restored_from=write_request.restored_from,
                reader=self._build_incoming_series_reader(write_request, document),
                series_values=write_request.series_values,
                carried_from=None
                if keeps_parent_partitions
                else self._build_carried_series(write_request, document, parent_sha, Path(scratch)),
                removed_series=write_request.removed_series,
                kept_timesteps=write_request.kept_timesteps,
                series_sources=write_request.series_sources,
                keeps_parent_partitions=keeps_parent_partitions,
                keeps_parent_run_values=isinstance(write_request.content, DerivedValuesChange),
                run_values=_find_run_values(write_request, Path(scratch)),
            )
            return self._write_version(write_request.key, save)

    def _can_keep_parent_partitions(
        self,
        write_request: _WriteRequest,
        name_segment: str,
        parent_sha: str,
        document: dict[str, Any],
    ) -> bool:
        content = write_request.content
        if isinstance(content, ConstraintsChange | SnapshotWeightingsChange | DerivedValuesChange):
            return True
        if not isinstance(content, ComponentsChange):
            return False
        parent = self._read_document_at_commit(name_segment, parent_sha)
        return is_kept_in_place(list_parameters_without_results(parent), document, content)

    def _build_document_for_write(
        self, write_request: _WriteRequest, name_segment: str, parent_sha: str
    ) -> dict[str, Any]:
        """What the new version holds, as a stored network document. Only a whole model
        builds a NetworkModel; the other forms read the parent's own document."""
        document = self._build_content_document(write_request, name_segment, parent_sha)
        if write_request.status is not None:
            document[_STATUS] = write_request.status.value
        return document

    def _build_content_document(
        self, write_request: _WriteRequest, name_segment: str, parent_sha: str
    ) -> dict[str, Any]:
        content = write_request.content
        written = write_request.find_network_as_written()
        if written is not None:
            return written.serialize_with_series_lengths()
        parent = self._read_document_at_commit(name_segment, parent_sha)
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
        components = write_request.components
        if components is not None:
            validate_components_change(write_request.key, components, build_parent_holdings(parent))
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
        self, write_request: _WriteRequest, document: dict[str, Any]
    ) -> SeriesReader | None:
        """The parquet of a solve's output, whose series this version takes."""
        content = write_request.content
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

    def _build_carried_series(
        self,
        write_request: _WriteRequest,
        document: dict[str, Any],
        parent_sha: str,
        scratch: Path,
        files: Collection[str] | None = None,
    ) -> StoredSeries | None:
        """The parent version's parquet, unpacked from its commit, narrowed to the
        partitions the new document still names and, when ``files`` is given, to those
        files. A whole model holds every number it names, so it carries nothing forward."""
        if isinstance(write_request.content, NetworkModel | StepSave):
            return None
        return _git.extract_series(
            self._root,
            parent_sha,
            scratch,
            self._limits,
            wanted=parse_partition_pairs(document),
            files=files,
        )

    def _build_carry_plan(
        self,
        write_request: _WriteRequest,
        name_segment: str,
        parent_sha: str,
        document: dict[str, Any],
        reader: ValidatedSeriesReader,
    ) -> SeriesCarryPlan:
        """What this series save may carry from the parent commit rather than write again.

        A save that also changes components carries nothing: a rename moves a series
        between files without changing the series itself, so the files that hold no
        changed series would still hold the wrong rows.
        """
        blobs_by_file = {
            path[len(_git.SERIES_DIRECTORY) + 1 :]: blob_sha
            for path, blob_sha in _git.list_blobs_under(
                self._root, parent_sha, _git.SERIES_DIRECTORY, reader=self._reader
            )
        }
        if write_request.components is not None:
            return SeriesCarryPlan({}, {}, blobs_by_file)
        return build_carry_plan(
            self._read_document_at_commit(name_segment, parent_sha),
            document,
            blobs_by_file,
            reader.lengths,
            write_request.removed_series,
            self._max_inline_length
            if self._max_inline_length is not None
            else DEFAULT_MAX_INLINE_SERIES_LENGTH,
        )

    def _log_the_write(self, write_request: _WriteRequest, written: _Written) -> None:
        key, authored_by = write_request.key, write_request.authored_by
        if write_request.authoring_step is not None:
            _log_the_step_save(key, write_request.authoring_step, written)
            return
        if authored_by is None:
            _log_the_person_write(key, written)
            return
        logger.info(
            "run %s authored version %d of network %r (project %r); current version %s",
            authored_by.run_id,
            written.info.version_number,
            key.name,
            key.project,
            "advanced" if written.advanced else "unchanged",
        )

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        """The current version's parquet sits in the mirror, where the copy reads it as it
        stands. An older version's is a blob, so it is extracted out of git first."""
        commit_sha = self._get_commit_sha(key, _find_named_version(version_id))
        if not self._write_the_mirrored_handover(key, commit_sha, handover):
            self._write_the_committed_handover(key, commit_sha, handover)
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
        """A commit's partitions are blobs, so the query reads them out of git first, and
        only those the selection keeps. The current version's sit in the mirror, where the
        query reads them as they are."""
        _, name = _build_segments(key)
        commit_sha = self._get_commit_sha(key, version_id)
        content = self._read_commit_content(name, commit_sha)
        select = partial(build_selected_inputs, selection=selection)
        found = self._read_the_mirrored_aggregates(key, commit_sha, select, aggregates)
        if found is None:
            selected = select(self._read_commit_document(content, name, commit_sha))
            found = self._read_the_committed_aggregates(commit_sha, selected, aggregates)
        record = content.record
        logger.debug("read the series aggregates of network %r (project %r)", key.name, key.project)
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return SeriesAggregates(at_key, found)

    def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        """A commit holds the partitions and the run values as blobs. Where the plan reads
        a series held apart, the query reads the mirror's partitions where they sit when the
        mirror holds this commit, and otherwise an extraction of the files that hold those
        series. The run values are extracted only where the plan reads a measure. Each
        version's files stay open in a read catalog between reads (`_read_catalogs`)."""
        _, name = _build_segments(key)
        commit_sha = self._get_commit_sha(key, version_id)
        document = self._read_document_at_commit(name, commit_sha)
        record = self._build_record_at_commit(name, commit_sha, document)
        run_values_sha = _git.find_run_values_sha(self._root, commit_sha, reader=self._reader)
        answer: AggregateAnswer | None = None
        if build_wanted_series_lengths(plan, document):
            mirror_key = CatalogKey(commit_sha, run_values_sha, CatalogSource.MIRROR)
            answer = self._read_the_mirrored_expression(key, mirror_key, plan)
        if answer is None:
            commit_key = CatalogKey(commit_sha, run_values_sha, CatalogSource.COMMIT)
            answer = self._read_the_committed_expression(commit_key, plan, document)
        validate_no_zero_divisor(plan, answer)
        logger.debug("aggregated a formula over network %r (project %r)", key.name, key.project)
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return ExpressionAggregate(at_key, answer.cells)

    def _read_the_mirrored_expression(
        self, key: NetworkKey, catalog_key: CatalogKey, plan: AggregatePlan
    ) -> AggregateAnswer | None:
        """The mirror's own document names the inline series, never the commit's."""
        project, name = _build_segments(key)
        built: list[MirroredSeries] = []

        def _build() -> ReadCatalog | None:
            mirrored = find_mirrored_series(
                self._mirror_reads, project, name, catalog_key.commit_sha
            )
            if mirrored is None:
                return None
            built.append(mirrored)
            return ReadCatalog(self._reads, catalog_key, self._limits, mirrored.files)

        with self._catalogs.open_catalog(catalog_key, _build) as catalog:
            files = None if catalog is None else catalog.mirrored
            document = None if files is None else _find_the_mirrors_document(files, built)
            if catalog is None or files is None or document is None:
                return None
            return find_the_mirrors_answer(
                files, lambda _: catalog.read_expression_aggregate(plan, document)
            )

    def _read_the_committed_expression(
        self, catalog_key: CatalogKey, plan: AggregatePlan, document: Mapping[str, Any]
    ) -> AggregateAnswer:
        def _build() -> ReadCatalog:
            return ReadCatalog(self._reads, catalog_key, self._limits, None)

        with self._catalogs.open_catalog(catalog_key, _build) as catalog:
            assert catalog is not None, "a commit's catalog is always built"
            return catalog.read_expression_aggregate(plan, document)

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
        _, name = _build_segments(key)
        window = build_window(selection)
        commit_sha = self._get_commit_sha(key, version_id)
        content = self._read_commit_content(name, commit_sha)
        written = self._write_the_mirrored_series(key, commit_sha, target, select, window)
        if written is None:
            selected = select(self._read_commit_document(content, name, commit_sha))
            written = self._write_the_committed_series(commit_sha, target, selected, window)
        record = content.record
        at_key = record if record.key == key else record.model_copy(update={"key": key})
        return SeriesIndex(at_key, written)

    def _read_the_mirrored_aggregates(
        self,
        key: NetworkKey,
        commit_sha: str,
        select: Callable[[dict[str, Any]], dict[str, Any]],
        aggregates: Sequence[SeriesAggregate],
    ) -> AggregatesBySeries | None:
        """``select`` runs on the mirror's own document, never on the commit's."""
        project, name = _build_segments(key)
        mirrored = find_mirrored_series(self._mirror_reads, project, name, commit_sha)
        if mirrored is None:
            return None
        selected = select(mirrored.document)
        stored_aggregates = self._read_the_stored_aggregates(
            mirrored, commit_sha, selected, aggregates
        )
        return find_the_mirrors_answer(
            mirrored.files,
            lambda stored: read_selected_aggregates(
                selected, stored, aggregates, self._limits, stored_aggregates
            ),
        )

    def _read_the_stored_aggregates(
        self,
        mirrored: MirroredSeries,
        commit_sha: str,
        selected: dict[str, Any],
        aggregates: Sequence[SeriesAggregate],
    ) -> StoredAggregates:
        # The mirror gains no aggregates file after a publish, so the job's file reaches a
        # current version's read only from git.
        if mirrored.files.aggregates.is_file():
            return StoredAggregates.read(
                selected, mirrored.files.aggregates, aggregates, self._limits
            )
        with TemporaryDirectory() as scratch:
            return StoredAggregates.read(
                selected,
                _git.find_aggregates(self._root, commit_sha, Path(scratch), reader=self._reader),
                aggregates,
                self._limits,
            )

    def _read_the_committed_aggregates(
        self,
        commit_sha: str,
        selected: dict[str, Any],
        aggregates: Sequence[SeriesAggregate],
    ) -> AggregatesBySeries:
        with TemporaryDirectory() as scratch:
            stored_aggregates = StoredAggregates.read(
                selected,
                _git.find_aggregates(self._root, commit_sha, Path(scratch), reader=self._reader),
                aggregates,
                self._limits,
            )
            # Only the series the stored aggregates do not answer for, which is none for a
            # version the write stored them for.
            stored = _git.extract_series_holding(
                self._root,
                commit_sha,
                Path(scratch),
                self._limits,
                stored_aggregates.build_lengths_still_to_read(),
            )
            return read_selected_aggregates(
                selected, stored, aggregates, self._limits, stored_aggregates
            )

    def _write_the_mirrored_series(
        self,
        key: NetworkKey,
        commit_sha: str,
        target: StoredObject,
        select: Callable[[dict[str, Any]], dict[str, Any]],
        window: TimestepWindow,
    ) -> tuple[HeldSeries, ...] | None:
        """``select`` runs on the mirror's own document, never on the commit's."""
        project, name = _build_segments(key)
        mirrored = find_mirrored_series(self._mirror_reads, project, name, commit_sha)
        if mirrored is None:
            return None
        return write_mirrored_series(mirrored, target, select, self._limits, window)

    def _write_the_committed_series(
        self,
        commit_sha: str,
        target: StoredObject,
        selected: dict[str, Any],
        window: TimestepWindow,
    ) -> tuple[HeldSeries, ...]:
        with TemporaryDirectory() as scratch:
            stored = self._extract_the_selected_series(commit_sha, Path(scratch), selected)
            return write_selected_series(target, selected, stored, self._limits, window)

    def _extract_the_selected_series(
        self, commit_sha: str, scratch: Path, selected: dict[str, Any]
    ) -> StoredSeries:
        return _git.extract_series_holding(
            self._root, commit_sha, scratch, self._limits, read_parquet_series_lengths(selected)
        )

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
        _, name = _build_segments(key)
        named = None if version_id is None else _find_named_version(version_id)
        return self._read_document_at_commit(name, self._get_commit_sha(key, named))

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
        _, name = _build_segments(key)
        commit_sha = self._get_commit_sha(key, version_id)
        document = self._read_document_at_commit(name, commit_sha)
        record = self._build_record_at_commit(name, commit_sha, document)
        return build_network_document(
            record if record.key == key else record.model_copy(update={"key": key}),
            document,
            components,
        )

    def _write_the_mirrored_handover(
        self, key: NetworkKey, commit_sha: str, handover: NetworkHandover
    ) -> bool:
        """The handover takes the mirror's own document with its parquet, never the
        commit's. A figure is written onto a version after its commit, so the mirror's
        record holds one only from the publish that follows that write: the figures the
        refs hold are added here, as they are to every other read of a version's
        document."""
        project, name = _build_segments(key)
        mirrored = find_mirrored_series(self._mirror_reads, project, name, commit_sha)
        if mirrored is None:
            return False
        document = _git.read_document_with_added_figures(self._root, commit_sha, mirrored.document)
        return write_mirrored_handover(mirrored, document, handover, self._limits)

    def _write_the_committed_handover(
        self, key: NetworkKey, commit_sha: str, handover: NetworkHandover
    ) -> None:
        _, name = _build_segments(key)
        try:
            with TemporaryDirectory() as scratch:
                stored = _git.extract_series(self._root, commit_sha, Path(scratch), self._limits)
                document = self._read_document_at_commit(name, commit_sha)
                write_both_objects(handover, document, stored, self._limits)
        except Exception:
            # The write commits when its stream closes, so what it left behind
            # reads as a whole object.
            handover.discard()
            raise

    def _find_parent_sha(
        self,
        key: NetworkKey,
        guard: _TipGuard,
        parent_version_id: VersionId,
        refs: _git.RefSnapshot,
    ) -> str:
        if parent_version_id == VersionId.LATEST:
            return guard.expected
        return self._get_version_sha(key, parent_version_id, refs)

    def _find_version_this_attempt_wrote(self, replay_id: str) -> VersionInfo | None:
        commit_sha = _git.find_ref_sha(
            self._root, _build_attempt_ref(replay_id), reader=self._reader
        )
        if commit_sha is None:
            return None
        return _build_version_info_from_commit(
            commit_sha, self._reads.read_commit_metadata(commit_sha)
        )

    def _build_tip_guard(
        self, key: NetworkKey, expected_version_id: VersionId | None, refs: _git.RefSnapshot
    ) -> _TipGuard:
        """The ref transaction is what guards the tip. A stale ``expected_version_id`` is
        refused here as well, so an id naming no commit is never read as the parent."""
        project, name = _build_segments(key)
        ref = GitJsonNetworkWarehouse.build_network_current_ref(project, name)
        current_sha = refs.find(ref)
        if current_sha is None:
            raise_logged(logger, NetworkNotFoundError(key))
        if expected_version_id is not None and expected_version_id != current_sha:
            raise_logged(
                logger, VersionConflictError(key, expected_version_id, VersionId(current_sha))
            )
        return _TipGuard(ref, current_sha)

    def _get_version_sha(
        self, key: NetworkKey, version_id: VersionId, refs: _git.RefSnapshot
    ) -> str:
        if not self._has_version(key, version_id, refs):
            raise_logged(logger, VersionNotFoundError(key, version_id))
        return str(version_id)

    @staticmethod
    def _has_version(key: NetworkKey, version_id: VersionId, refs: _git.RefSnapshot) -> bool:
        # Git finds a ref whatever its case on macOS and Windows, and reads a revision
        # suffix such as `^0`, so any other spelling of a version would get past the
        # exact-string checks on the current and derived versions.
        if not _COMMIT_ID.fullmatch(str(version_id)):
            return False
        project, name = _build_segments(key)
        version_ref = GitJsonNetworkWarehouse.build_network_version_ref(
            project, name, str(version_id)
        )
        return refs.find(version_ref) is not None

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        _, name = _build_segments(key)
        commit_sha = self._get_commit_sha(key, version_id)
        logger.debug("read network %r (project %r) version %s", key.name, key.project, commit_sha)
        return NetworkVersion(
            network=build_network_as_written(
                key, self._load_network_at_commit(name, commit_sha), None
            ),
            version=_build_version_info_from_commit(
                commit_sha, self._reads.read_commit_metadata(commit_sha)
            ),
        )

    def _get_commit_sha(self, key: NetworkKey, version_id: VersionId | None) -> str:
        refs = self._read_refs_of(key, version_id)
        current_sha = self._find_current_sha(key, refs)
        if current_sha is None:
            raise_logged(logger, NetworkNotFoundError(key))
        if version_id is None:
            return current_sha
        if not self._has_version(key, version_id, refs):
            raise_logged(logger, VersionNotFoundError(key, version_id))
        return str(version_id)

    def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        stored = self._load_network(network.network_key, version_id=version_id)
        return build_network_diff(stored, network, log=logger)

    def _load_network(self, key: NetworkKey, *, version_id: VersionId | None) -> NetworkModel:
        """The stored model alone, so a diff pays nothing for commit metadata it drops."""
        _, name = _build_segments(key)
        return self._load_network_at_commit(name, self._get_commit_sha(key, version_id))

    def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord:
        _, name = _build_segments(key)
        record = self._read_record_at_commit(name, self._get_commit_sha(key, version_id))
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record if record.key == key else record.model_copy(update={"key": key})

    def _load_network_at_commit(self, name_segment: str, commit_sha: str) -> NetworkModel:
        try:
            return _git.load_network_from_commit(
                self._reads, name_segment, commit_sha, self._limits
            )
        except ValidationError as unreadable:
            # Named from the metadata, which is readable when only the components or
            # parameters were refused. When an identity field is what failed, this
            # call raises the corrupt-record error itself, already logged.
            metadata = self._read_metadata_at_commit(name_segment, commit_sha)
            key = f"{metadata.project_name}/{metadata.name}"
            raise_logged(logger, CorruptRecordError(key), unreadable)

    def _read_metadata_at_commit(self, name_segment: str, commit_sha: str) -> NetworkMetadata:
        """The record-level fields, without validating components or parameters.

        Raises CorruptRecordError when even these are unreadable, naming the blob:
        there is no identity left to name it by, and the ref segments are one-way.
        """
        try:
            return NetworkMetadata.model_validate(
                self._read_document_at_commit(name_segment, commit_sha)
            )
        except ValidationError as unreadable:
            raise_logged(
                logger,
                CorruptRecordError(f"{self._root}@{commit_sha}:{name_segment}.json"),
                unreadable,
            )

    def _read_commit_content(self, name_segment: str, commit_sha: str) -> _CommitContent:
        """The commit's record, from the per-commit cache where it holds one. A miss parses
        the document to build the record, and the caller keeps that document so a read that
        falls back to the commit parses it once."""
        held = self._records.find_record(commit_sha, name_segment)
        if held is not None:
            return _CommitContent(held, None)
        document = self._read_document_at_commit(name_segment, commit_sha)
        return _CommitContent(
            self._build_record_at_commit(name_segment, commit_sha, document), document
        )

    def _read_commit_document(
        self, content: _CommitContent, name_segment: str, commit_sha: str
    ) -> dict[str, Any]:
        if content.document is not None:
            return content.document
        return self._read_document_at_commit(name_segment, commit_sha)

    def _read_record_at_commit(self, name_segment: str, commit_sha: str) -> NetworkRecord:
        record = self._records.find_record(commit_sha, name_segment)
        if record is not None:
            return record
        return self._build_record_at_commit(
            name_segment, commit_sha, self._read_document_at_commit(name_segment, commit_sha)
        )

    def _build_record_at_commit(
        self, name_segment: str, commit_sha: str, document: dict[str, Any]
    ) -> NetworkRecord:
        record = self._records.find_record(commit_sha, name_segment)
        if record is None:
            record = self._build_record_from_document(name_segment, commit_sha, document)
            self._records.set_record(commit_sha, name_segment, record)
        return record

    def _build_record_from_document(
        self, name_segment: str, commit_sha: str, document: dict[str, Any]
    ) -> NetworkRecord:
        created_at = self._reads.read_root_commit_date(commit_sha)
        version = _build_version_info_from_commit(
            commit_sha, self._reads.read_commit_metadata(commit_sha)
        )
        try:
            return build_record(document, created_at=created_at, version=version)
        except (KeyError, TypeError, ValueError) as unreadable:
            raise_logged(
                logger,
                CorruptRecordError(f"{self._root}@{commit_sha}:{name_segment}.json"),
                unreadable,
            )

    def _read_document_at_commit(self, name_segment: str, commit_sha: str) -> dict[str, Any]:
        """The commit's stored network document, with no partition extracted, and the
        figures added to the version after it (#2801). The parse is shared, so each caller
        gets ``_git.build_unshared_document``'s copy of it."""
        try:
            held = self._reads.read_document_at_path(commit_sha, f"{name_segment}.json")
        except json.JSONDecodeError as unreadable:
            raise_logged(
                logger,
                CorruptRecordError(f"{self._root}@{commit_sha}:{name_segment}.json"),
                unreadable,
            )
        return _git.read_document_with_added_figures(
            self._root, commit_sha, _git.build_unshared_document(held), reader=self._reader
        )

    def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        commit_sha = self._get_commit_sha(key, version_id)
        with TemporaryDirectory() as scratch:
            names = read_run_value_names(
                _git.find_run_values(self._root, commit_sha, Path(scratch)), self._limits
            )
        logger.debug("listed the run values of network %r (project %r)", key.name, key.project)
        return names

    def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        _, name = _build_segments(key)
        commit_sha = self._get_commit_sha(key, version_id)
        with TemporaryDirectory() as scratch:
            table = read_run_value_table(
                _git.find_run_values(self._root, commit_sha, Path(scratch)),
                self._read_document_at_commit(name, commit_sha),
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
        commit_sha = self._get_commit_sha(key, version_id)
        expected = _git.find_figures_ref_sha(self._root, commit_sha, reader=self._reader)
        held = {
            **_git.read_added_figures(self._root, commit_sha, reader=self._reader),
            **figures,
        }
        self._write_after_any_pending_rename(
            lambda: self._write_figures_ref(key, commit_sha, held, expected)
        )
        logger.info(
            "stored %d figure(s) on version %s of network %r (project %r)",
            len(figures),
            version_id,
            key.name,
            key.project,
        )

    def _write_figures_ref(
        self, key: NetworkKey, commit_sha: str, figures: Mapping[str, str], expected: str
    ) -> None:
        """Under the lock a delete holds, so no ref outlives its version, and a write that
        read figures another has since replaced raises."""
        with self._mirror.hold(key):
            refs = self._read_refs_of(key, commit_sha)
            if self._is_a_rename_pending(key, refs):
                raise _PendingRenameError(key.project)
            current_sha = self._find_current_sha(key, refs)
            if current_sha is None:
                raise_logged(logger, NetworkNotFoundError(key))
            if not self._has_version(key, VersionId(commit_sha), refs):
                raise_logged(logger, VersionNotFoundError(key, VersionId(commit_sha)))
            _git.write_figures_ref(
                self._root,
                commit_sha,
                json.dumps(dict(figures)).encode("utf-8"),
                expected=expected,
                writer=self._reads.writer,
            )
            self._records.discard_record(commit_sha)
            if current_sha == commit_sha:
                self._publish_version(key, *_build_segments(key), commit_sha)

    def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        commit_sha = self._get_commit_sha(key, version_id)
        _, name = _build_segments(key)
        document = self._read_document_at_commit(name, commit_sha)
        return normalise_snapshot_weightings(document.get("snapshot_weightings"))

    def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        commit_sha = self._get_commit_sha(key, version_id)
        return _git.find_run_values_sha(self._root, commit_sha, reader=self._reader) or ""

    def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        # Read before the mapping, because an unknown network or version is an error
        # whatever the mapping holds.
        commit_sha = self._get_commit_sha(key, version_id)
        if not answers:
            return
        self._write_after_any_pending_rename(
            lambda: self._write_query_answers_ref(key, commit_sha, answers, expected_run_values)
        )
        logger.info(
            "stored %d query answer(s) on version %s of network %r (project %r)",
            len(answers),
            version_id,
            key.name,
            key.project,
        )

    def _validate_the_version_takes_a_ref(self, key: NetworkKey, commit_sha: str) -> None:
        """Call under the lock a delete holds, so no ref outlives its version."""
        refs = self._read_refs_of(key, commit_sha)
        if self._is_a_rename_pending(key, refs):
            raise _PendingRenameError(key.project)
        if self._find_current_sha(key, refs) is None:
            raise_logged(logger, NetworkNotFoundError(key))
        if not self._has_version(key, VersionId(commit_sha), refs):
            raise_logged(logger, VersionNotFoundError(key, VersionId(commit_sha)))

    def _write_query_answers_ref(
        self,
        key: NetworkKey,
        commit_sha: str,
        answers: Mapping[str, str],
        expected_run_values: str | None,
    ) -> None:
        with self._mirror.hold(key):
            self._validate_the_version_takes_a_ref(key, commit_sha)
            if self._has_the_run_values_moved(commit_sha, expected_run_values):
                return
            expected = _git.find_query_answers_ref_sha(self._root, commit_sha, reader=self._reader)
            held = build_kept_answers(
                _git.read_added_query_answers(self._root, commit_sha, reader=self._reader), answers
            )
            _git.write_query_answers_ref(
                self._root,
                commit_sha,
                json.dumps(held).encode("utf-8"),
                expected=expected,
                writer=self._reads.writer,
            )

    def _has_the_run_values_moved(self, commit_sha: str, expected: str | None) -> bool:
        if expected is None:
            return False
        held = _git.find_run_values_sha(self._root, commit_sha, reader=self._reader) or ""
        return held != expected

    def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        commit_sha = self._get_commit_sha(key, version_id)
        held = _git.read_added_query_answers(self._root, commit_sha, reader=self._reader)
        return held.get(digest)

    def _discard_the_query_answers_of(self, key: NetworkKey, version_id: VersionId) -> None:
        commit_sha = self._get_commit_sha(key, version_id)
        if (
            _git.find_query_answers_ref_sha(self._root, commit_sha, reader=self._reader)
            == _git.UNBORN
        ):
            return
        self._write_after_any_pending_rename(
            lambda: self._discard_query_answers_ref(key, commit_sha)
        )

    def _discard_query_answers_ref(self, key: NetworkKey, commit_sha: str) -> None:
        with self._mirror.hold(key):
            self._validate_the_version_takes_a_ref(key, commit_sha)
            _git.discard_query_answers_ref(self._root, commit_sha, writer=self._reads.writer)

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
        commit_sha = self._get_commit_sha(key, version_id)
        with TemporaryDirectory() as scratch:
            return read_measure_failures(
                _git.find_run_values(self._root, commit_sha, Path(scratch)), self._limits
            )

    def _write_run_values_successor(
        self, key: NetworkKey, version_id: VersionId, write: Callable[[Path | None, Path], None]
    ) -> None:
        """``write`` takes the version's run values file and writes its successor."""
        commit_sha = self._get_commit_sha(key, version_id)
        holds_a_dimension = bool(self.get_record(key, version_id=VersionId(commit_sha)).dimensions)
        expected = _git.find_run_values_ref_sha(
            self._root, commit_sha, holds_a_dimension=holds_a_dimension, reader=self._reader
        )
        with TemporaryDirectory() as scratch:
            fresh = Path(scratch) / "fresh.parquet"
            write(_git.find_run_values(self._root, commit_sha, Path(scratch)), fresh)
            self._write_after_any_pending_rename(
                lambda: self._write_run_values_ref(
                    key, commit_sha, fresh, expected, holds_a_dimension=holds_a_dimension
                )
            )

    def _write_run_values_ref(
        self,
        key: NetworkKey,
        commit_sha: str,
        run_values: Path,
        expected: str,
        *,
        holds_a_dimension: bool,
    ) -> None:
        """Under the lock a delete holds, so no ref outlives its version, and a merge
        that read the run values another write has since replaced raises."""
        with self._mirror.hold(key):
            refs = self._read_refs_of(key, commit_sha)
            if self._is_a_rename_pending(key, refs):
                raise _PendingRenameError(key.project)
            current_sha = self._find_current_sha(key, refs)
            if current_sha is None:
                raise_logged(logger, NetworkNotFoundError(key))
            if not self._has_version(key, VersionId(commit_sha), refs):
                raise_logged(logger, VersionNotFoundError(key, VersionId(commit_sha)))
            _git.write_run_values_ref(
                self._root,
                commit_sha,
                run_values,
                expected=expected,
                holds_a_dimension=holds_a_dimension,
                writer=self._reads.writer,
            )
            if current_sha == commit_sha:
                self._publish_version(key, *_build_segments(key), commit_sha)

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        refs = self._read_whole_namespace_of(key)
        if self._find_current_sha(key, refs) is None:
            raise_logged(logger, NetworkNotFoundError(key))

        versions_prefix = GitJsonNetworkWarehouse.build_network_versions_prefix(
            *_build_segments(key)
        )
        read = [
            (sha, self._reads.read_commit_metadata(sha))
            for _, sha in refs.list_under(versions_prefix)
        ]
        read.sort(key=lambda pair: (pair[1].written_at, pair[1].version_number, pair[0]))
        infos = list_selected_versions(
            [_build_version_info_from_commit(sha, metadata) for sha, metadata in read],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )
        logger.debug(
            "read history for network %r (project %r): %d version(s)",
            key.name,
            key.project,
            len(infos),
        )
        return infos

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        self._write_after_any_pending_rename(
            lambda: self._delete_version_unless_a_rename_is_pending(key, version_id)
        )
        logger.info(
            "deleted version %s of network %r (project %r)", version_id, key.name, key.project
        )

    def _delete_version_unless_a_rename_is_pending(
        self, key: NetworkKey, version_id: VersionId
    ) -> None:
        # Refuses to delete the current version below, so the mirror - which only
        # ever holds current - has nothing to update here.
        #
        # Held across the checks and the ref removal all the same, the same lock a
        # write holds: the derived-version count reads the version refs already
        # published, so a write mid-transaction is a child this cannot see, and
        # without the lock it would remove the parent that child was committed
        # against. Under it, one of the two goes second and sees the other.
        project, name = _build_segments(key)
        with self._mirror.hold(key):
            held = self._read_whole_namespace_of(
                key,
                GitJsonNetworkWarehouse.build_attempt_refs_prefix(),
                _git.RUN_VALUES_REFS_PREFIX,
                _git.RUN_VALUES_BY_LABEL_REFS_PREFIX,
                _git.FIGURES_REFS_PREFIX,
                _git.QUERY_ANSWERS_REFS_PREFIX,
                _git.AGGREGATES_REFS_PREFIX,
            )
            if self._is_a_rename_pending(key, held):
                raise _PendingRenameError(key.project)
            current_sha = self._find_current_sha(key, held)
            if current_sha is None:
                raise_logged(logger, NetworkNotFoundError(key))
            if not self._has_version(key, version_id, held):
                raise_logged(logger, VersionNotFoundError(key, version_id))
            target_sha = str(version_id)
            version_ref = GitJsonNetworkWarehouse.build_network_version_ref(
                project, name, target_sha
            )

            refs = held.list_under(
                GitJsonNetworkWarehouse.build_network_versions_prefix(project, name)
            )
            if len(refs) == 1:
                raise_logged(logger, LastVersionError(key, version_id))
            if current_sha == target_sha:
                raise_logged(logger, CurrentVersionCannotBeDeletedError(key, version_id))
            derived_count = sum(
                1
                for _, sha in refs
                if sha != target_sha
                and self._reads.read_commit_metadata(sha).parent_sha == target_sha
            )
            if derived_count:
                raise_logged(logger, VersionHasDerivedVersionsError(key, version_id, derived_count))

            _git.delete_refs(
                self._root,
                [version_ref, *self._list_refs_going_with({target_sha}, held)],
                writer=self._reads.writer,
            )

    def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        count = self._write_after_any_pending_rename(
            lambda: self._delete_unless_a_rename_is_pending(
                key, expected_version_id, expected_import_id
            )
        )
        logger.info("deleted network %r (project %r)", key.name, key.project)
        return count

    def _delete_unless_a_rename_is_pending(
        self,
        key: NetworkKey,
        expected_version_id: VersionId | None,
        expected_import_id: str | None,
    ) -> int:
        # Held across the whole of this, the same lock a write holds across its own
        # ref move and mirror publish: without it, a write racing an in-flight
        # delete could move current between this reading which refs to remove and
        # this removing them, so the delete would remove whatever current now
        # points to - the write's own new version - taking a reported-successful
        # write down with it.
        project, name = _build_segments(key)
        with self._mirror.hold(key):
            held = self._read_whole_namespace_of(
                key,
                GitJsonNetworkWarehouse.build_attempt_refs_prefix(),
                _git.RUN_VALUES_REFS_PREFIX,
                _git.RUN_VALUES_BY_LABEL_REFS_PREFIX,
                _git.FIGURES_REFS_PREFIX,
                _git.QUERY_ANSWERS_REFS_PREFIX,
                _git.AGGREGATES_REFS_PREFIX,
            )
            # Before any ref is acted on: a rename stopped before its ref transaction still
            # holds them under the old name, and its roll-forward expects every one.
            if self._is_a_rename_pending(key, held):
                raise _PendingRenameError(key.project)
            current_ref = GitJsonNetworkWarehouse.build_network_current_ref(project, name)
            current_sha = held.find(current_ref)
            if current_sha is None:
                raise_logged(logger, NetworkNotFoundError(key))
            self._validate_current_import(key, expected_import_id, current_sha)
            self._validate_expected_version(key, expected_version_id, VersionId(current_sha))
            version_refs = held.list_under(
                GitJsonNetworkWarehouse.build_network_versions_prefix(project, name)
            )
            # Removed before git's refs, not after: if this raises, current stays
            # exactly where it was, so a retry is an ordinary delete rather than
            # leaving git with no ref for a file the mirror never actually lost -
            # which the migration scan would otherwise read as a brand new record.
            self._mirror.discard_network(key)
            _git.delete_refs(
                self._root,
                [
                    *(ref for ref, _ in version_refs),
                    current_ref,
                    _git.build_network_mirror_ref(project, name),
                    *self._list_refs_going_with({sha for _, sha in version_refs}, held),
                ],
                writer=self._reads.writer,
            )
            self._index.delete_network(NetworkSegments(project, name))
            # After the refs, which are the network: a delete that failed above leaves a
            # network that still shows them.
            discard_views(build_network_record_path_from_segments(self._root, project, name))
            return len(version_refs)

    def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        self.rename_every_pending_project(key.project)
        if not self.exists(key):
            raise_logged(logger, NetworkNotFoundError(key))
        validate_network_name(new_name)
        if new_name == key.name:
            record = self.get_record(key)
            self._validate_expected_version(key, expected_version_id, record.version.version_id)
            return record
        new_key = NetworkKey(project=key.project, name=new_name)
        with (
            project_lock(self._root, key.project),
            _json_network_rename.build_rename_lock(self._root, key.project, key.name, new_name),
        ):
            refs = self._read_refs_of(
                key,
                also=[GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(new_key))],
            )
            current_sha = self._find_current_sha(key, refs)
            if current_sha is None:
                raise_logged(logger, NetworkNotFoundError(key))
            if self._find_current_sha(new_key, refs) is not None:
                raise_logged(logger, NetworkAlreadyExistsError(new_key))
            self._validate_expected_version(key, expected_version_id, VersionId(current_sha))
            intent = NetworkRenameIntent(
                project=key.project, old=key.name, new=new_name, renamed_at=datetime.now(UTC)
            )
            new_record = build_network_record_path_from_segments(
                self._root, *_build_segments(new_key)
            )
            if not new_record.exists():
                # A stopped delete can leave some under the new name, and the move keeps
                # what it finds there.
                discard_views(new_record)
            commit_sha = _git_network_rename.rename(self._root, intent, index=self._index)
            record = self._read_record_at_commit(_build_segments(new_key)[1], commit_sha)
        logger.info("renamed network %r to %r (project %r)", key.name, new_name, key.project)
        return record

    @staticmethod
    def _validate_expected_version(
        key: NetworkKey, expected_version_id: VersionId | None, current: VersionId
    ) -> None:
        if expected_version_id is not None and expected_version_id != current:
            raise_logged(logger, VersionConflictError(key, expected_version_id, current))

    def _validate_current_import(
        self, key: NetworkKey, expected_import_id: str | None, current_sha: str
    ) -> None:
        if expected_import_id is None:
            return
        if self._reads.read_commit_metadata(current_sha).authoring_import_id != expected_import_id:
            current = VersionId(current_sha)
            raise_logged(
                logger,
                VersionConflictError(key, current, current, expected_import_id=expected_import_id),
            )

    def list_aliases(self) -> list[NetworkAlias]:
        return _git_network_rename.read_aliases(self._root)

    @staticmethod
    def _list_refs_going_with(shas: set[str], refs: _git.RefSnapshot) -> list[str]:
        """An attempt ref outliving the version it names would answer a replayed publish
        with a version id no read can resolve, so the two go together."""
        attempts = [
            ref
            for ref, sha in refs.list_under(GitJsonNetworkWarehouse.build_attempt_refs_prefix())
            if sha in shas
        ]
        added = _git.list_run_values_refs_naming(
            [
                *refs.list_under(_git.RUN_VALUES_REFS_PREFIX),
                *refs.list_under(_git.RUN_VALUES_BY_LABEL_REFS_PREFIX),
            ],
            shas,
        )
        figures = _git.list_figures_refs_naming(refs.list_under(_git.FIGURES_REFS_PREFIX), shas)
        answers = _git.list_query_answers_refs_naming(
            refs.list_under(_git.QUERY_ANSWERS_REFS_PREFIX), shas
        )
        aggregates = _git.list_aggregates_refs_naming(
            refs.list_under(_git.AGGREGATES_REFS_PREFIX), shas
        )
        return [*attempts, *(ref for ref, _ in [*added, *figures, *answers, *aggregates])]

    def exists(self, key: NetworkKey) -> bool:
        project, name = _build_segments(key)
        current_ref = GitJsonNetworkWarehouse.build_network_current_ref(project, name)
        found = _git.find_ref_sha(self._root, current_ref, reader=self._reader) is not None
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def _read_current_tips(self, name: str | None) -> list[tuple[str, str]]:
        prefix = (
            GitJsonNetworkWarehouse.build_networks_ref()
            if name is None
            else f"{GitJsonNetworkWarehouse.build_networks_ref()}{encode_project_segment(name)}/"
        )
        refs = _git.list_refs(self._root, prefix)
        return [(ref.split("/")[-2], sha) for ref, sha in refs if ref.endswith("/current")]

    def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        return self._index.list_summaries(order, search=search, limit=limit, offset=offset)

    def read_records_in_project(self, project: str) -> list[NetworkRecord]:
        tips = self._read_current_tips(project)
        records = sorted(self._iterate_readable_records(tips), key=lambda record: record.key)
        logger.debug("listed network records for project %r: %d found", project, len(records))
        return records

    def read_project_tallies(self, project: str | None = None) -> dict[str, ProjectTally]:
        """Read as the index stands: a ``current`` ref moved outside this warehouse counts
        once ``update_index`` has run."""
        return self._index.read_tallies(project)

    def _iterate_readable_records(self, tips: list[tuple[str, str]]) -> Iterator[NetworkRecord]:
        for name_segment, commit_sha in tips:
            try:
                yield self._read_record_at_commit(name_segment, commit_sha)
            except CorruptRecordError as unreadable:
                logger.warning("left network %s out of the listing: %s", unreadable.at, unreadable)

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """One blob read per network: a record's creation time and version metadata cost
        three more git calls each, and none of them survive into a key."""
        name = None if project is None else get_project_name(project)
        tips = self._read_current_tips(name)
        keys = sorted(
            self._read_metadata_at_commit(segment, sha).network_key for segment, sha in tips
        )
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys


def _log_the_person_write(key: NetworkKey, written: _Written) -> None:
    logger.info(
        "updated network %r (project %r) to version %d",
        key.name,
        key.project,
        written.info.version_number,
    )


def _log_the_step_save(key: NetworkKey, step: AuthoringStep, written: _Written) -> None:
    logger.info(
        "workflow run %s step %r saved version %d of network %r (project %r); current version %s",
        step.workflow_run_id,
        step.step_key,
        written.info.version_number,
        key.name,
        key.project,
        "advanced" if written.advanced else "unchanged",
    )
