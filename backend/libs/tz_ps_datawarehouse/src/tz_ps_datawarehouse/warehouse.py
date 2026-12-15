"""The NetworkWarehouse and ProjectWarehouse contracts: persistence for
NetworkModels, keyed by (project, name), where ``add`` creates the first version and
``update`` appends the rest, each recorded as a title + description; ``update`` also
carries a run's version when given a ``SolveResult``. ``NetworkWarehouse`` raises
ProjectNotFoundError because ``add`` checks the project exists before writing the
network; it takes the project-record lock so that check and the write stay atomic
against a concurrent project delete, even though a project is not otherwise its
concern. ProjectWarehouse persists the projects networks are filed under, kept as
plain metadata with no version history of its own.

Backends implement this, chosen by ``StorageConfig.warehouse_kind``: one keeps
every version, one keeps only the current one — build one with ``build_warehouse``.

Names: an adapter accepts every name a NamedModel can serialize, stores it
verbatim, and returns it unchanged — never normalised, case-folded, or
refused — so the same names are legal whichever adapter is in use. Both
adapters put a lossy, human-readable slug in the path they store under (a
filename for one, a ref for the other); the authoritative name lives in the
stored body, which is where listing reads it from.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final, Protocol, TypeAlias

import numpy as np
import numpy.typing as npt
from tz_ps_expression_sql import AggregatePlan
from tz_ps_expressions import is_a_figure_key
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentModel,
    ComponentSelection,
    CopiedFrom,
    CustomConstraint,
    DerivedValue,
    MeasureFailure,
    NamedModel,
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
    ProjectAlias,
    ProjectModel,
    ProjectRecord,
    RunAttempt,
    RunValueName,
    RunValuesQuery,
    RunValueTable,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIdentity,
    SeriesIndex,
    SeriesSelection,
    VersionId,
    VersionInfo,
    validate_addressable_name,
    validate_project_name,
    validate_storable_text,
)
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import UnresolvedReference
from tz_ps_models.snapshot_weightings import SnapshotWeightings
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.view_warehouse import AsyncViewWarehouse, ViewWarehouse
from tz_ps_datawarehouse.workflow_warehouse import AsyncWorkflowWarehouse, WorkflowWarehouse

RESERVED_PROJECT = ""

MAX_STORED_ANSWERS_FOR_A_VERSION: Final = 40
"""The most value-query answers one version keeps, which is the most panels one view holds
(``MAXIMUM_PANELS``), so a view the prefill answers settles. A backend holds a version's
answers together, so every read of one parses them all, and a lower cap would make the
panels of one view drop each other's answers for ever."""


def as_finite_aggregate(value: float | None) -> float | None:
    """What ``read_series_aggregates`` answers for one aggregate: None where it is not a
    finite number, as the mean of a series of every value NaN is not."""
    if value is None or not math.isfinite(value):
        return None
    return float(value)


@dataclass(frozen=True)
class AggregateCell:
    """One number a plan answered.

    ``group`` and ``timestep`` are both None for a plan that states its own reduction,
    which answers one number for the whole formula. A grouped plan names the group the
    number belongs to, and the timestep where the formula varies over time.

    ``value`` is None where the formula held no cell, which a ``max`` of nothing does and a
    ``sum`` of nothing does not: a sum holds its answer whatever it summed, so it answers
    ``0.0``. ``is_held`` says which of the two happened.
    """

    group: int | None
    timestep: int | None
    value: float | None
    is_held: bool
    cell_count: int = 0
    """How many held cells ``value`` combines, which a caller that folds several of these
    numbers into one divides a mean by. On the one number a plan with its own reduction
    answers, it is how many held cells that reduction read, which no caller folds."""
    negative: float | None = None
    """The part of ``value`` its cells below zero make, where the plan splits by sign, and
    None where it does not."""


@dataclass(frozen=True)
class AggregateCells:
    """What a plan answered, as one packed array for each column rather than one object for
    each row.

    Nothing here makes a Python object of an answered number, so a read of 25 million of
    them costs the arrays and no more. A caller scatters them into its own grid by index.

    ``group`` is None for a plan that states its own reduction, which answers one number for
    the whole formula, and ``timestep`` is None where the answer holds no time axis.
    ``values`` is 0.0 wherever ``is_held`` is False, as a cell that holds nothing reads.
    """

    group: npt.NDArray[np.int64] | None
    timestep: npt.NDArray[np.int64] | None
    values: npt.NDArray[np.float64]
    is_held: npt.NDArray[np.bool_]
    counts: npt.NDArray[np.int64]
    negative: npt.NDArray[np.float64] | None

    def __len__(self) -> int:
        return int(self.values.shape[0])

    def read_one(self) -> AggregateCell:
        """The one number a plan with its own reduction answered, as a cell. Raises
        AssertionError where the answer holds any other count of rows."""
        assert len(self) == 1, "a plan with its own reduction answers one number"
        return AggregateCell(
            None if self.group is None else int(self.group[0]),
            None if self.timestep is None else int(self.timestep[0]),
            float(self.values[0]) if bool(self.is_held[0]) else None,
            bool(self.is_held[0]),
            int(self.counts[0]),
            None if self.negative is None else float(self.negative[0]),
        )


@dataclass(frozen=True)
class ExpressionAggregate:
    """One formula worked out where the version keeps its values.

    A plan that states its own reduction answers exactly one cell. A grouped plan answers
    one cell for each group that holds a number, and for each timestep where the formula
    varies over time; a group that holds none is left out, and the caller reads it as a
    gap.
    """

    record: NetworkRecord
    cells: AggregateCells


SeriesAggregatesWriter: TypeAlias = Callable[..., bool]
"""The statement that groups one stored version's values, which a backend calls with its
own partitions, the file to write and its own limits. A caller holds one only to pass it
back, and it answers False where it could not group them."""

VersionAggregatesWriter: TypeAlias = Callable[
    [NetworkKey, VersionId, SeriesAggregatesWriter | None], bool
]


def _stop_nothing() -> None:
    return None


def _write_no_version_aggregates(
    key: NetworkKey, version_id: VersionId, writer: SeriesAggregatesWriter | None
) -> bool:
    return False


async def _stop_nothing_async() -> None:
    return None


@dataclass(frozen=True)
class Warehouse:
    networks: NetworkWarehouse
    projects: ProjectWarehouse
    workflows: WorkflowWarehouse
    views: ViewWarehouse
    stop: Callable[[], None] = _stop_nothing
    """Ends what the backend started for this warehouse, such as a connection pool. Never
    raises; no call to either half may follow it."""
    write_missing_version_aggregates: VersionAggregatesWriter = _write_no_version_aggregates
    """Works out each series aggregate of one stored version and stores it, where the
    version holds none, and answers True where it did. It records a version it has nothing
    to store for as tried, so a second call answers False for that version too: a version
    whose values it could not group, and one that keeps every series in its document.
    False where the backend keeps no aggregates of its own, which is every backend but
    git."""


@dataclass(frozen=True)
class AsyncWarehouse:
    networks: AsyncNetworkWarehouse
    projects: AsyncProjectWarehouse
    workflows: AsyncWorkflowWarehouse
    views: AsyncViewWarehouse
    stop: Callable[[], Awaitable[None]] = _stop_nothing_async
    """As ``Warehouse.stop``, on the event loop the warehouse was used on."""


@dataclass(frozen=True)
class SolveResult:
    """The content of a version a run authored."""

    authored_by: RunAttempt
    handover: NetworkHandover | None = None
    """The solve's output, or None for a solve that produced no results."""

    takes_changed_inputs: bool = False
    """The version also takes every input the handover holds, as an ``InputsChange`` does,
    beneath its outputs. A solve that fixed its own optima writes only the inputs it
    changed. Otherwise the version takes only the outputs."""


@dataclass(frozen=True)
class InputsChange:
    """The content of a version a run authored by changing inputs: the solve's output
    handover holds the changed inputs, and the version holds no results."""

    authored_by: RunAttempt
    handover: NetworkHandover


@dataclass(frozen=True)
class StepSave:
    """The content of a version a workflow step saved: a whole network, written under the
    rule of a run's save."""

    network: NetworkModel
    authored_by: AuthoringStep


@dataclass(frozen=True)
class SeriesChange:
    """The content of a version a person authored by writing series: one parquet object
    of series to write, and the series to remove."""

    series_to_write: StoredObject
    removed_series: frozenset[SeriesIdentity] = frozenset()
    """A removal carries no numbers, so it cannot travel in the parquet."""


@dataclass(frozen=True)
class SeriesWriteResult:
    """``version`` is the version the write made, or the current one when ``created`` is
    False. ``changed`` and ``unchanged`` split every series the change named."""

    version: VersionInfo
    created: bool
    changed: frozenset[SeriesIdentity]
    unchanged: frozenset[SeriesIdentity]


@dataclass(frozen=True)
class TimestepsChange:
    """The content of a version a person authored by slicing the time axis.

    ``keep_indices`` are the parent's timestep indexes the version keeps, strictly
    increasing; each series keeps the values at those indexes, renumbered from 0.
    """

    keep_indices: tuple[int, ...]


@dataclass(frozen=True)
class ConstraintsChange:
    """The content of a version a person authored by replacing the custom constraints."""

    constraints: tuple[CustomConstraint, ...]


@dataclass(frozen=True)
class SnapshotWeightingsChange:
    """The content of a version a person authored by replacing the snapshot weightings. A
    name left out is 1 at every snapshot."""

    snapshot_weightings: Mapping[str, Sequence[float]]


@dataclass(frozen=True)
class DerivedValuesChange:
    """The content of a version a person authored by replacing the derived values. It is
    no change to the inputs, so the version keeps its parent's results."""

    derived_values: tuple[DerivedValue, ...]


@dataclass(frozen=True)
class PutComponent:
    """A component a person's version holds under its key, in place of any component the
    parent holds there."""

    component: ComponentModel
    """Holds no series value."""

    kept_series: frozenset[SeriesIdentity] = frozenset()
    """Input series of the parent that the component holds under its own key, each with the
    same attribute: its own series, or those of a component it renames."""

    replaced_series: frozenset[str] = frozenset()
    """Attributes whose value the caller set in this change, to take the place of any
    series of that attribute under this component's name that the series change written
    with this put removes; one the series change does not remove changes nothing. An
    implementer refuses the change for an attribute the component holds no value for or
    keeps a series of; otherwise it keeps that value when it removes the series, and drops
    the component's value for every other removal, without comparing it with the
    parent's."""


@dataclass(frozen=True)
class ComponentsChange:
    """The content of a version a person authored by removing and putting components."""

    removed_components: frozenset[ComponentKey] = frozenset()
    put_components: tuple[PutComponent, ...] = ()
    network_description: str | None = None
    """None keeps the parent's."""
    constraints: tuple[CustomConstraint, ...] | None = None
    """None keeps the parent's."""


VersionContent: TypeAlias = (
    NetworkModel
    | SolveResult
    | InputsChange
    | StepSave
    | TimestepsChange
    | ConstraintsChange
    | SnapshotWeightingsChange
    | DerivedValuesChange
    | ComponentsChange
    | None
)


def validate_update_arguments(
    content: VersionContent,
    status: NetworkStatus | None,
    parent_version_id: VersionId,
    expected_version_id: VersionId | None = None,
) -> None:
    """The contract's own preconditions, so both adapters refuse the same calls.

    A ValueError, not a domain error: no HTTP request can provoke it, so it needs no
    Problem mapping.
    """
    carries_numbers = content is not None and not (
        isinstance(content, SolveResult) and content.handover is None
    )
    if not carries_numbers and status is None:
        raise ValueError("an update must carry content, a status, or both")
    is_authored = isinstance(content, SolveResult | InputsChange | StepSave)
    if is_authored and parent_version_id == VersionId.LATEST:
        raise ValueError("an authored version must name the parent_version_id its run read")
    if is_authored and expected_version_id is not None:
        raise ValueError("an authored version takes no expected_version_id: it never conflicts")
    if expected_version_id == VersionId.LATEST:
        raise ValueError("an expected_version_id names a stored version, never the latest")


def build_network_as_written(
    key: NetworkKey, network: NetworkModel, status: NetworkStatus | None
) -> NetworkModel:
    """``network`` as the version this write stores: under ``key``, reporting ``status``.

    ``key`` is the caller's and never the model's, because a model handed to a solve
    carries whatever names its caller held it under. ``status`` is the caller's too, so a
    write that names one overrides what the model says about itself.
    """
    changed: dict[str, Any] = {}
    if network.network_key != key:
        changed = {"project_name": key.project, "name": key.name}
    if status is not None and network.status is not status:
        changed["status"] = status
    return network.model_copy(update=changed) if changed else network


def build_metadata_without_figures(metadata: Mapping[str, Any]) -> dict[str, Any]:
    """``metadata`` less every figure a caller's copy of a model carries.

    A caller that read a version, changed a value on the model and wrote the model back
    would otherwise store the figure of the value it replaced. The digest covers the
    definition, not the values, so the write would keep that figure rather than work it
    out again. Every path that takes a whole model from a caller applies this.
    """
    return {name: value for name, value in metadata.items() if not is_a_figure_key(name)}


def build_network_without_figures(network: NetworkModel) -> NetworkModel:
    kept = build_metadata_without_figures(network.metadata)
    if len(kept) == len(network.metadata):
        return network
    without_figures: NetworkModel = network.model_copy(update={"metadata": kept})
    return without_figures


def build_whole_network_to_write(
    key: NetworkKey, network: NetworkModel, status: NetworkStatus | None
) -> NetworkModel:
    return build_network_without_figures(build_network_as_written(key, network, status))


def list_selected_versions(
    versions: list[VersionInfo],
    *,
    solved: bool | None = None,
    status: NetworkStatus | None = None,
    run_id: str | None = None,
    parent_version_id: VersionId | None = None,
) -> list[VersionInfo]:
    """The contract's own filter, so no two adapters narrow differently.

    ``solved`` is authorship and ``status`` is content: an unedited copy of a solved
    version keeps its status with no authoring run, and a failed attempt authors a
    version with no outputs, so neither answers the other's question.
    """
    chosen = versions
    if solved is not None:
        chosen = [version for version in chosen if (version.authoring_run_id is not None) is solved]
    if status is not None:
        chosen = [version for version in chosen if version.status is status]
    if run_id is not None:
        chosen = [version for version in chosen if version.authoring_run_id == run_id]
    if parent_version_id is not None:
        chosen = [version for version in chosen if version.parent_version_id == parent_version_id]
    return chosen


def find_renamed_project(
    aliases: Sequence[ProjectAlias], name: str, *, as_of: datetime
) -> str | None:
    """Each step continues from its rename's time, so a rename and its reverse cannot loop."""
    current, since, renamed = name, as_of, False
    while True:
        step = min(
            (each for each in aliases if each.old_name == current and each.renamed_at > since),
            key=lambda each: each.renamed_at,
            default=None,
        )
        if step is None:
            return current if renamed else None
        current, since, renamed = step.new_name, step.renamed_at, True


def validate_renameable(
    target_logger: logging.Logger, old: str, new_name: str, description: str | None
) -> None:
    if new_name == RESERVED_PROJECT and old != RESERVED_PROJECT:
        raise_logged(target_logger, ValueError("name must be non-empty"))
    validate_project_name(new_name)
    if description is not None:
        validate_storable_text(description)


def validate_network_name(name: str) -> None:
    NamedModel(name=name)
    validate_addressable_name(name)


def validate_version_text(title: str, description: str) -> None:
    for text in (title, description):
        validate_storable_text(text)


class ProjectWarehouse(Protocol):
    def create(self, project: ProjectModel) -> ProjectRecord:
        """Create a project record, answering with the record written.

        Raises ProjectAlreadyExistsError if ``project.name`` already exists.
        """
        ...

    def update(self, project: ProjectModel) -> ProjectRecord:
        """Update an existing project record's description in place, answering with
        the record written.

        Only ``description`` changes; ``name`` is the record's identity, which only
        ``rename`` moves. ``created_at`` does not move.

        Raises ProjectNotFoundError if ``project.name`` does not exist.
        """
        ...

    def rename(self, old: str, new_name: str, *, description: str | None = None) -> ProjectRecord:
        """Move the project, its networks and all their versions to ``new_name``.

        Keeps ``created_at`` and every version id, so a run's ``output_version_id`` still
        names its results; moves ``updated_at``. Records a ``ProjectAlias``.
        ``description=None`` keeps the description. ``old == new_name`` is ``update``, or
        writes nothing when the description is None or unchanged.

        Holds both project locks, ordered by record path, then every network lock of
        ``old``, sorted, then the alias lock, to the end; a save to one of the networks
        meanwhile waits, then finds it absent. ``renamed_at`` must fall after the last read
        that could reach ``old`` and before the locks are released, or a run that read
        ``old`` during the rename resolves to nothing.

        Raises ProjectNotFoundError for an absent ``old`` before checking ``new_name``;
        ValueError for a ``new_name`` ``ProjectModel`` refuses, and for the empty ``new_name``
        unless ``old`` is empty too; NulCharacterError for a ``description`` holding the NUL
        character; ProjectAlreadyExistsError when it is taken. A refused rename moves nothing.
        """
        ...

    def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        """The current name of the project called ``name`` at ``as_of``, or None if it has
        not been renamed since. Follows chained renames. A rename before ``as_of`` does
        not apply, so a run of a project that later took a freed name stays on it."""
        ...

    def get(self, name: str) -> ProjectRecord:
        """Load a project record by name.

        Raises ProjectNotFoundError if absent.
        """
        ...

    def delete(self, name: str, *, cascade: bool = False) -> None:
        """Delete a project record.

        Raises ProjectNotFoundError if absent. Without ``cascade``, raises
        ProjectHasNetworksError if any networks still exist under this project — a
        concrete adapter is responsible for making that check itself; this Protocol makes
        no assumption about how it accesses NetworkWarehouse state.

        With ``cascade``, deletes every network of the project and then the project,
        holding the project lock throughout, so a network added meanwhile waits and then
        finds the project gone. An implementer that cannot delete them in one transaction
        must leave a stopped cascade finishable by calling it again, so a network already
        gone is not an error inside it.
        """
        ...

    def exists(self, name: str) -> bool:
        """Whether a project record currently exists for this name."""
        ...

    def list_aliases(self) -> list[ProjectAlias]:
        """Every rename of a project, in the order they were recorded."""
        ...

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        """Every network filed under this project (by name or ProjectModel), each as its
        record at its current version.

        Raises ProjectNotFoundError if the project does not exist. A concrete
        adapter is responsible for accessing NetworkWarehouse state itself,
        as with the ``delete()`` precondition check above. Raises TypeError
        if ``project`` is not a str or ProjectModel.
        """
        ...

    def list(self) -> list[ProjectRecord]:
        """All known project records, sorted by name: the authoritative registry of
        projects, independent of whether each currently has any networks.
        """
        ...


class NetworkWarehouse(Protocol):
    """Network records and their version history. ``add`` creates a record and
    ``update`` appends to it.
    """

    @property
    def keeps_history(self) -> bool:
        """Whether a write keeps the version it replaces. False on a backend that keeps
        one version and no genealogy (``NON_VERSIONED``)."""
        ...

    @property
    def keeps_run_values(self) -> bool:
        """Whether a run's version keeps the run values its handover holds. Where False, a
        solve still succeeds and its run values are dropped."""
        ...

    @property
    def has_unique_version_ids(self) -> bool:
        """Whether a version id, once given, never names other content. False where a
        network deleted and added again under its name gives its earlier ids again
        (``POSTGRESQL`` numbers each network's versions)."""
        ...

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
        """Create the first version of a network filed under ``network.project``.

        ``copied_from``, ``authoring_import_id`` and ``authoring_step`` are answered on this
        version alone, on every read. A ``NON_VERSIONED`` backend keeps no genealogy, so it
        stores no ``copied_from``; it must keep ``authoring_import_id`` and
        ``authoring_step`` until the network's next write, which is long enough for a
        replayed import or workflow step to find the network it saved.

        The project-record lock is held across the project-existence check and the
        write. ``ProjectWarehouse.delete`` checks for remaining networks under that
        same lock, so without one shared hold a create that has passed its own check
        lands a network after the delete saw none.

        Raises ProjectNotFoundError if ``network.project`` does not exist.
        Raises NetworkAlreadyExistsError if ``network.network_key`` already exists.
        Raises NulCharacterError, writing nothing, when ``title`` or ``description`` holds
        the NUL character.
        """
        ...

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
        """Append a new version to an existing network record.

        ``content`` says where the new version's content comes from, in one of ten
        forms. A ``NetworkModel`` is stored as it stands, replacing the parent's
        document. A ``StepSave`` is stored as it stands too, under the rule of a run's
        save below. A ``SolveResult`` is a run's version: its handover names two objects in
        an object store, and the version is the parent carrying that handover's outputs
        with the parent's own outputs dropped, so a version can never report the previous
        solve's numbers as this one's; none of those numbers becomes a Python object,
        because an implementer copies parquet to parquet. A ``SolveResult`` that
        ``takes_changed_inputs`` also writes each input its handover holds, as an
        ``InputsChange`` below does, beneath those outputs. A ``SolveResult`` with no
        handover is the parent with its outputs dropped and nothing added, which is how a
        solve that produced no results reaches the network. An ``InputsChange`` is a run's
        version too, written under the same rules as a ``SolveResult``: the parent with
        its outputs dropped, and each input its handover holds for a component the parent
        holds written in place of the parent's value, a constant as a field of its
        component, as an edit writes one. It takes no output, no metadata and
        no run values from the handover, and reports ``NetworkStatus.NOT_RUN``, because the
        run wrote no results; its parquet is copied parquet to parquet. A
        ``TimestepsChange`` is the parent cut to the timesteps it keeps, every series with it,
        again with the outputs dropped; parquet is filtered and renumbered parquet to
        parquet, and indexes that are empty, not strictly increasing or past the parent's
        axis raise ValueError before anything is written. A ``DerivedValuesChange`` is the parent's
        document with its derived values replaced and everything else kept, its outputs,
        its run values, its metadata and its status included, so the parent's results stay
        the results of the new version; nothing a series holds is read or written, and a
        name held twice raises
        ValueError before anything is written. A ``ConstraintsChange`` is the parent's
        document with its constraints replaced and its outputs dropped; the parent's input
        partitions are carried as they are, neither read nor written again, and a name held
        twice raises ValueError before anything is written. A ``SnapshotWeightingsChange``
        is the parent's document with its snapshot weightings replaced and its outputs
        dropped, its input partitions carried as a ``ConstraintsChange`` carries them; a
        value that is not a number raises InvalidSnapshotWeightingsError before anything is
        written. A ``ComponentsChange`` is the
        parent's document with its outputs dropped, each component it removes taken out with
        its series, each component it puts written in place of any the parent holds under
        that key, and the network description and the custom constraints it names; a put
        component holds the input series ``kept_series`` names, renamed to its key, and no
        other. No series number is
        read or written: the kept series are copied inside storage. The change is built
        against ``parent_version_id``, so a backend that keeps one version raises
        VersionConflictError when the stored version is not that one. A change that does not
        fit its parent raises ComponentsChangeRefusedError, naming every reason, before
        anything is written. None is the parent with its outputs dropped. A call giving
        neither numbers nor ``status`` asks for nothing and raises ValueError.

        A solve's handover is filtered rather than refused, because a solve that
        reported one bad series still produced results.

        ``key`` is the caller's and never the content's. A model handed to a solve carries
        whatever names its caller held it under, so an implementer stamps ``key`` into the
        document it stores rather than reading the identity off the model.

        ``status`` is the status the new version reports, and it wins over a
        ``NetworkModel``'s own status field. Left None the status comes from the content:
        the model's own field, or the handover's topology document.

        ``parent_version_id`` selects which existing version this save branches from.
        Left at ``VersionId.LATEST`` it attaches to the current version, so the linear
        "append to the tip" behaviour holds unless a caller names a parent. A save that
        names an older parent still becomes the current version.

        ``expected_version_id`` guards the tip, not the lineage: given, the write lands
        only while that version is still the current one, and raises
        VersionConflictError otherwise, whatever ``parent_version_id`` names. Both
        adapters honour it, ``NON_VERSIONED`` included, and make the comparison and the
        write one step. A ``SolveResult``, an ``InputsChange`` or a ``StepSave`` takes none,
        because a run's save never conflicts, and ``VersionId.LATEST`` is refused, because
        no stored version has it.

        For a backend that keeps version genealogy, the write is guarded on what the
        record held when this call read it, so a caller never overwrites a version
        another writer committed in between. An implementer must make the guard and the
        write one step: checking the version and then writing it is last-write-wins
        however each half is locked.

        An adapter with no version genealogy (``NON_VERSIONED``) still accepts
        ``parent_version_id`` — the Protocol requires it — but does not validate it:
        there is nothing stored to compare it against, so the write proceeds regardless
        and is last-write-wins for that backend.

        ``restored_from`` names the version whose content a restore is writing, and the
        new version's ``VersionInfo.restored_from`` reports it on every read. It is
        stored as given, not checked. A backend with no genealogy stores none, as it
        stores no parent.

        A ``SolveResult`` marks a version a run produced, and a ``StepSave`` a version a
        workflow step saved. Each is written off ``parent_version_id``, which must name a
        real version rather than being left at ``VersionId.LATEST``.

        **A version becomes the current version when the current version is still the one
        its writer built on.** That is the whole rule, and the outcome of the solve does
        not enter into it. A person's save raises VersionConflictError when the current
        version moved first. A run's save does not raise: its version stays in history,
        and the current version stays where the other writer put it. A solve that finished
        while someone edited still produced results, and losing that race is not a fault.

        A run that nobody overtook therefore takes the current version whether it
        succeeded or not. After a failed run on a network nobody edited, a plain
        ``get_version`` answers that failed version: it reports the failure and holds no
        results, because a version written with no content drops the parent's outputs.
        Earlier results stay reachable, because a results read searches for the most
        recent version holding a successful solve rather than reading the current one.

        One version is written per ``SolveResult.authored_by.attempt_id``: a replayed publish
        answers with the version the first call wrote rather than appending a second,
        while a retry of the same run authors its own. Keyed on the attempt, not the
        run — a failed attempt authors a version too, carrying its status and no
        outputs, so a guard keyed on the run would answer a retry with that empty
        version and the run would name results it does not hold. One version is written
        per ``StepSave.authored_by`` on the same terms, and that version's
        ``VersionInfo.authoring_step`` reports it on every read.

        An adapter with no version genealogy (``NON_VERSIONED``) accepts a ``SolveResult``
        or a ``StepSave`` and stores no id of either — the same rule it follows for
        ``title``, ``description`` and ``parent_version_id``. Its answer names no run and no
        parent, and a replayed publish rewrites its one version rather than answering with
        an earlier one. Only the content survives, as the stored network.

        Raises NetworkNotFoundError if the network key does not exist, on every adapter.
        Raises NulCharacterError, writing nothing, when ``title`` or ``description`` holds
        the NUL character. A versioned adapter also raises VersionNotFoundError when
        ``parent_version_id`` names no version of this network. A write that is neither a
        ``SolveResult`` nor a ``StepSave`` raises VersionConflictError when the record moved
        on while it was being prepared; an authored write does not, for the reason above —
        it keeps its version and leaves the current one where the other writer put it. An
        adapter that keeps its runs in the database that holds its versions raises
        RunNotFoundError, and writes nothing, when a ``SolveResult`` names a run its run
        store does not hold.
        """
        ...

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
        """Append the version ``change`` makes of the current one, unless it changes nothing.

        Each series the change names is compared with what the current version holds,
        reading only those series and never through a full load. A write is unchanged
        when the held series has the same length and every value is equal as a float64,
        a NaN matching a NaN; a removal is unchanged when the component holds no value for
        that attribute. The new version carries only the changed series, with the
        parent's outputs dropped, as every edit drops them. A change where nothing changed
        writes no version and answers the current one, its outputs kept.

        The change is checked against the current document first, and refused as a whole
        with ``SeriesChangeRefusedError``, which names every refused series, when any
        series names a component the network has not got, names an attribute the
        framework does not let carry a series, is not as long as the network's timesteps,
        or does not index those timesteps 0 to n-1.

        ``components_change`` is applied to the current version first, as ``update``
        applies one, and the two make one version. The series are then checked against,
        and compared with, the document that change makes: a series names a component by
        its name after the change, may name one the change puts, and is refused for one it
        removes. A removal drops the component's own value for that attribute too, unless
        the change puts the component naming that attribute in ``replaced_series``: that
        value then stays in place of the series. A series the change carries under a
        renamed component's key is compared and replaced under that key. A components
        change that removes, puts or describes anything always writes a version; one that
        does none of these is no change. One that does not fit raises
        ComponentsChangeRefusedError, before anything is written.

        ``expected_version_id`` guards the tip as ``update``'s does when a version is
        written. A change that changes nothing against the current version writes
        nothing to guard, so it answers the current version whatever the guard names, as
        an unchanged component edit does. Raises what ``update`` raises for a person's
        save.
        """
        ...

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        """Put one stored version into ``handover``, as the input a solve reads.

        The handover holds the version's document with every series taken out, and one
        parquet object holding each of those series. None of the numbers becomes a Python
        object: an implementer copies parquet to parquet.

        The caller owns where the handover sits, so an implementer must never build a
        key. A write through a handover commits when its stream closes, so an
        implementer whose own work then raises discards both objects itself.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        """Put the input series of one stored version into ``target``, as one parquet
        object in ``SERIES_COLUMNS``, and answer that version's record beside the series
        it wrote.

        Every input series the selection keeps is written, whether the version holds it
        in its document or apart from it; an output a solve wrote is written only where
        the selection ``includes_results``. An implementer
        copies parquet to parquet, so none of a stored series' numbers becomes a Python
        object, and reads the record and the series in one step, so the record names the
        version the series came from. A version holding no such series writes an object
        with no rows.

        The selection's timestep window narrows what reaches ``target``: an implementer
        writes only the rows the window names. The answered series are the ones the
        selection keeps, sorted by identity whichever implementer answers them, each with
        its own length, so a series the window empties is named with no row in ``target``.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        """The input series one stored version holds, each with its length, and that
        version's record, read in one step.

        Every fact is read off the stored document, as ``get_record``'s are: an
        implementer must not build a ``NetworkModel``, extract a series or decode a
        partition. It lists the series ``write_input_series`` would copy, and no other:
        no output a solve wrote, no constant and no curve.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates:
        """Each of ``aggregates`` over every series one stored version holds and the
        selection keeps, and that version's record, read in one step.

        An implementer works each aggregate out where the version keeps its values, so none
        of a stored number becomes a Python object, and answers the aggregates alone, never
        a value. It aggregates the series ``get_series_index`` lists, and, where the
        selection includes results, those ``get_output_series_index`` lists as well; never a
        constant and never a curve. Each aggregate covers the series' whole length, so the
        selection's timestep window is ignored here.

        A series the version does not hold, or the selection does not keep, is absent from
        the answer. An aggregate that is not a finite number answers None, because a series
        of every value NaN has no mean, and the maximum of such a series is a NaN too. An
        empty ``aggregates`` answers no series.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        """``plan`` worked out over one stored version's values, and that version's record,
        read in one step.

        An implementer runs the plan where the values sit, so a series held apart makes no
        Python object of a stored number, and the cost grows far more slowly than the
        network. A series the document holds inline is already Python objects by the time
        this call sees it. The read covers every series the version holds, inline or apart,
        and the measures a run wrote.

        A plan that states its own reduction answers one cell. A grouped plan answers one
        cell for each group of its own and each timestep, less the groups and timesteps it
        holds no number at, which the caller reads as gaps. Its rows are bounded before the
        read: the caller counts the groups, and the horizon bounds the timesteps, so an
        implementer holds one row for each number the answer carries and none for each cell
        it read.

        The answer must equal what ``tz_ps_expressions`` would work out from the same values,
        gaps, weightings and refusals included. ``tz_ps_expression_sql``'s conformance suite
        is what holds the two together, to a relative tolerance and not bit for bit: the two
        add a sum up in a different order, so a formula whose terms cancel each other out can
        answer a different number here, and neither answer is the more correct one.

        Two shapes of stored rows are refused rather than answered, because a statement
        reads each as cells where a read of the values would keep one of two rows: a
        measure's rows that repeat a timestep of one component and bus, and a series whose
        rows hold one timestep twice. `read_staged_series` does not refuse the series, so
        it answers a number for such a file.

        Raises NetworkNotFoundError if the network key does not exist,
        VersionNotFoundError if ``version_id`` names no version of this network,
        DivisionByZeroError where a division met a zero divisor among the cells it covered,
        RunValuesNotKeptError where the plan names a measure and ``keeps_run_values`` is
        False, MisindexedMeasureError for the first of those shapes and
        MisindexedSeriesError for the second.
        """
        ...

    def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        """``write_input_series`` for the series a solve wrote: every output series the
        selection keeps, and no input. A series is an output exactly when
        ``write_input_series`` leaves it out as one, so the two reads never share a series.

        A non-finite number is copied as it is stored. An implementer that keeps a version's
        series in partitions reads only the partitions of the series the selection keeps,
        and none of an input. A version with no results writes an object with no rows.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        """``get_series_index`` for the output series a solve wrote: it lists the series
        ``write_output_series`` would copy, and no other. A version with no results lists
        none.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument:
        """One stored version's document as written, with that version's record and the
        input series it holds, read in one step.

        An implementer must not build a ``NetworkModel``, extract a series or decode a
        partition: a caller comparing two versions of a network holding a year of series
        must pay for neither's numbers. ``series`` lists what ``get_series_index`` would.

        With ``components``, the document holds only the components the selection selects, in
        its order, and only their parameter entries; ``series`` lists only their series,
        ``component_total`` counts what the selection matched, and the record is unchanged. A
        backend that stores components as rows must not read the other components' rows.
        A ``ColumnSelection`` also keeps, of each component and of its parameter entries,
        only the attributes it selects, and a backend that stores values as rows must not
        read the other attributes' rows.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        """Load a network with the VersionInfo it was read at: the latest version by
        default, or a specific version_id.

        One pass over the stored record: a caller that has to know which version it
        loaded must not have to follow up with ``list_versions``.

        Raises NetworkNotFoundError if key is absent, or VersionNotFoundError if
        version_id does not exist for a known key.
        """
        ...

    def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        """Diff ``network`` against a stored version of the same network_key:
        the latest by default, or a specific version_id.

        Raises NetworkNotFoundError if ``network.network_key`` does not exist,
        or VersionNotFoundError if version_id does not exist for a known key.
        """
        ...

    def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord:
        """A network's record, read at ``version_id``, or at the current version by
        default.

        ``created_at`` is when the record was first written and never moves, whichever
        version is read and whether or not the adapter keeps version history.

        Every fact is read off the stored document, so an implementer must not build a
        ``NetworkModel``, extract a series, or decode a partition to answer: a caller
        reporting a network's status and metadata must not pay for its numbers.

        Raises NetworkNotFoundError if key is absent, or VersionNotFoundError if
        version_id does not exist for a known key — the same two ``get_version`` raises.
        """
        ...

    def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        """Every reference of every component one stored version holds that names no
        component it holds, sorted. With ``strength``, only the references of that strength.

        An implementer reads which attributes can name a component from the version's own
        framework name (``build_component_reference_rules``), and must not build a
        ``NetworkModel``: a backend that stores components as rows answers with one query,
        and a backend that stores a document reads that document's component bodies.

        The answer is what ``NetworkModel.list_unresolved_references`` answers for the same
        version, so a caller holding one component can refuse what a caller holding the
        whole network refuses.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        """Which of ``keys`` one stored version holds, in no order a caller may rely on.

        A caller about to write a component asks this about the components its references
        name. An implementer must build no ``ComponentModel`` and no document of its own:
        a backend that stores components as rows answers with one query, and a backend that
        stores a document reads the names its component bodies carry. A key whose type is
        spelled in another case than the version stores it still matches, as
        ``list_components`` matches it.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        """The snapshot weightings one stored version holds, as ``normalise_snapshot_weightings``
        wrote them: a weighting that is 1 at every snapshot is not in the answer.

        An implementer must build no ``NetworkModel`` and read no component: a backend that
        stores a document reads one key of it, and a backend that stores the weightings in a
        column reads that column. A caller that wants every name the framework declares
        fills the rest in itself, as ``build_full_snapshot_weightings`` does.

        Raises NetworkNotFoundError if the network key does not exist, or
        VersionNotFoundError if ``version_id`` names no version of this network.
        """
        ...

    def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        """The run values one stored version holds, each kind and name once, sorted: read
        at ``version_id``, or at the current version by default.

        Only a run's version holds any, and only those its handover held; every other
        write keeps none, so an edit drops them as it drops the outputs. An implementer
        reads the names off the version's run values file and builds no ``NetworkModel``.

        Raises RunValuesNotKeptError where ``keeps_run_values`` is False; otherwise
        NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        """The run values one stored version holds, kept and grouped as ``query`` says,
        with the version's framework and time axis. A version holding none answers no
        groups.

        The groups are sorted by name and then by their group values, None first. An
        implementer sums parquet in place, and reads a component's grouping and filter
        values off the version's stored document; it builds no ``NetworkModel``.

        Raises as ``list_run_value_names`` does.
        """
        ...

    def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None:
        """Add the measures in ``run_values``, an object in ``RUN_VALUES_COLUMNS`` that
        names what it computed as a solve's does, to those version ``version_id`` holds.
        The version keeps every value it holds and its id: a measure it already computed
        keeps its values, and ``run_values``' rows for it are dropped, so a repeated call
        changes nothing. ``list_run_value_names`` then lists each measure computed.

        Every answer ``write_query_answers`` stored on the version goes, because a formula
        that reads a measure answers one thing before the measure is there and another
        after. The drop frees room under the cap on how many answers a version keeps, and no
        reader depends on it: ``build_answer_key`` digests the run values revision, so an
        answer of the values as they were is held under a key no later reader builds. An
        implementer still writes the values before it drops the answers, so a stop between
        the two leaves only answers that nothing reads.

        Raises RunValuesNotKeptError where ``keeps_run_values`` is False; otherwise
        NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None:
        """Store each of ``figures`` on version ``version_id``, in the metadata every read
        of that version answers, in place of what it held under that name.

        The version keeps its id and everything else it holds: this is how a figure a
        write could not work out gains its value later (#2801, decision 5). A key is
        ``build_figure_key(name)`` and its value the stored object of decision 12; a
        caller that holds neither writes nothing here.

        Raises NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        """A text that moves whenever the version's run values move, so a caller that read
        them can say which values its answer came from. It is "" for a version that holds
        none and on a backend whose ``keeps_run_values`` is False, where they never move. It
        creates and changes no record.

        Raises NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        """Store each of ``answers`` on version ``version_id``. A key is a digest from
        ``build_answer_key`` and its value the text ``serialize_grouped_values_for_storage``
        answers. A digest the version already holds takes the new text in place of the old.

        A version keeps ``MAX_STORED_ANSWERS_FOR_A_VERSION`` answers, and a write over that
        drops the least recently written. A write under a digest the version holds counts as
        the newest.

        ``expected_run_values`` is what ``read_run_values_revision`` answered before the
        read the answers came from started. The write stores nothing, and raises nothing,
        where the run values have moved since. The guard saves a pointless write and no
        more: a digest built on the older values is one no reader of the moved values
        builds. A caller whose answer reads no values of the version passes None and takes
        no guard.

        The version keeps its id and everything else it holds. A write that changes the
        version's values drops every answer stored on it, which is ``update_run_values``
        alone: a figure, a measure failure and a rename change no value a formula reads.

        Raises NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        """The text stored under ``digest``, as ``write_query_answers`` received it and
        not parsed. None means the version holds no answer under that digest. It creates
        and changes no record.

        Raises NetworkNotFoundError and VersionNotFoundError, as ``get_record`` does.
        """
        ...

    def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None:
        """Record that the measures of ``failures`` could not be added to version
        ``version_id``, each in place of a failure recorded before for its measure. The
        version keeps every value it holds and its id, and a measure ``update_run_values``
        adds later is no longer failed. Raises as ``update_run_values`` does.
        """
        ...

    def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]:
        """The failures recorded on the version, by measure. Raises as
        ``list_run_value_names`` does."""
        ...

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        """Versions of a network, oldest first, narrowed by whichever filters are given.

        Metadata alone, on the same terms as ``get_record``: an implementer must not
        build a ``NetworkModel`` or decode a partition to answer, so a listing stays
        cheap on a network holding a year of results.

        ``solved`` selects on authorship: True for the versions a run wrote, False for
        the versions a person saved. It is not ``status``, which says whether a version
        holds results and which an unedited copy of a solved version also carries.

        Filters AND together. An adapter with no version genealogy (``NON_VERSIONED``)
        stores neither an authoring run nor a parent, so on it ``solved=True``,
        ``run_id`` and ``parent_version_id`` all answer nothing — ``parent_version_id``
        for every input, since the one version it reports names no parent — while
        ``status`` still narrows and ``solved=False`` answers that version. The same
        rule ``update`` follows for ``title`` and ``parent_version_id``.

        Raises NetworkNotFoundError if absent.
        """
        ...

    def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        """Move the network, every version and its results to ``new_name`` within its
        project, answering its record at the current version.

        Keeps ``created_at`` and every version id, so a run's ``output_version_id`` still
        names its results, and records a ``NetworkAlias``. A backend that keeps history
        adds a version for the rename, as a project rename does; one that keeps one
        version writes none. ``new_name == key.name`` writes nothing. Given,
        ``expected_version_id`` must still name the current version.

        Holds the project lock, then both network locks ordered by record path, then the
        network alias lock, to the end. ``renamed_at`` must fall after the last read that
        could reach ``key`` and before the locks are released, or a run that read ``key``
        during the rename resolves to nothing. A stop part way is finished by the next
        construction, or by the next ``add`` or ``rename`` in the project.

        Raises NetworkNotFoundError for an absent ``key`` before checking ``new_name``;
        ValueError for a ``new_name`` NetworkModel refuses; NetworkAlreadyExistsError when
        ``new_name`` is taken in the project; VersionConflictError when the current
        version is not ``expected_version_id``; NetworkRenameNotSupportedError on a
        backend that cannot rename a network. A refused rename moves nothing.
        """
        ...

    def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        """Delete the network and return the number of versions removed. Given,
        ``expected_version_id`` must still name the current version, and
        ``expected_import_id`` must be the current version's ``authoring_import_id``, both
        checked under the delete's own lock. Only the import id tells a network deleted and
        added again under its name from the one read, where ``has_unique_version_ids`` is
        False.

        Raises NetworkNotFoundError if absent, and VersionConflictError when either guard
        fails, the import's first, so that refusal says the network was replaced; a refused
        delete deletes nothing.
        """
        ...

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        """Delete a single version from a network's history.

        Raises NetworkNotFoundError if key is absent. Raises VersionNotFoundError
        if version_id does not exist for this network. Raises
        VersionHasDerivedVersionsError if any other version's
        parent_version_id references this version_id — deleting it would
        break that lineage. Raises LastVersionError if this is the only
        remaining version for the network; use delete() to remove the whole
        network instead. Raises CurrentVersionCannotBeDeletedError if it is the
        current version of a network that holds others.
        """
        ...

    def exists(self, key: NetworkKey) -> bool:
        """Whether a network record currently exists for this key."""
        ...

    def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        """A page of every project's networks at their current versions, only those in
        ``project`` when it is given, and only those whose name holds ``search`` in any
        case when it is not empty. The reserved project is named by "", as everywhere.

        ``NAME`` compares names in any case. Ties in ``order`` break by project, then name,
        where the project named "" sorts as ``_unassigned`` and names compare by code point.
        ``total`` counts every match, not only the page.
        """
        ...

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_aliases(self) -> list[NetworkAlias]:
        """Every rename of a network, in the order they were recorded."""
        ...

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """Network keys, optionally filtered to one project (by name or
        ProjectModel). With no filter (``None``), every network key across
        all projects.

        Raises TypeError if ``project`` is not None, a str, or a ProjectModel.
        """
        ...


class AsyncProjectWarehouse(Protocol):
    """Each method keeps the contract that ``ProjectWarehouse`` documents for its namesake."""

    async def create(self, project: ProjectModel) -> ProjectRecord: ...

    async def update(self, project: ProjectModel) -> ProjectRecord: ...

    async def rename(
        self, old: str, new_name: str, *, description: str | None = None
    ) -> ProjectRecord: ...

    async def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None: ...

    async def get(self, name: str) -> ProjectRecord: ...

    async def delete(self, name: str, *, cascade: bool = False) -> None: ...

    async def exists(self, name: str) -> bool: ...

    async def list_aliases(self) -> list[ProjectAlias]: ...

    async def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]: ...

    async def list(self) -> list[ProjectRecord]: ...


class AsyncNetworkWarehouse(Protocol):
    """Each method keeps the contract that ``NetworkWarehouse`` documents for its namesake."""

    @property
    def keeps_history(self) -> bool: ...

    @property
    def keeps_run_values(self) -> bool: ...

    @property
    def has_unique_version_ids(self) -> bool: ...

    async def add(
        self,
        network: NetworkModel,
        title: str,
        *,
        description: str = "",
        copied_from: CopiedFrom | None = None,
        authoring_import_id: str | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> VersionInfo: ...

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
    ) -> VersionInfo: ...

    async def write_series(
        self,
        key: NetworkKey,
        change: SeriesChange,
        title: str,
        *,
        components_change: ComponentsChange | None = None,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> SeriesWriteResult: ...

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None: ...

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex: ...

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex: ...

    async def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates: ...

    async def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate: ...

    async def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex: ...

    async def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex: ...

    async def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument: ...

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion: ...

    async def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff: ...

    async def get_record(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkRecord: ...

    async def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]: ...

    async def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]: ...

    async def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings: ...

    async def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]: ...

    async def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable: ...

    async def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None: ...

    async def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None: ...

    async def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str: ...

    async def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None: ...

    async def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None: ...

    async def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None: ...

    async def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]: ...

    async def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]: ...

    async def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord: ...

    async def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int: ...

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None: ...

    async def exists(self, key: NetworkKey) -> bool: ...

    async def list_aliases(self) -> list[NetworkAlias]: ...

    async def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage: ...

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]: ...
