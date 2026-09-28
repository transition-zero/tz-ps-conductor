"""The NetworkWarehouse and ProjectWarehouse contracts: persistence for
NetworkModels, keyed by (project, name), where ``add`` creates the first version and
``update`` appends the rest, each recorded as a title + description; ``update`` also
carries a run's version when given ``authored_by``. ``NetworkWarehouse`` raises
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

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkVersion,
    ProjectAlias,
    ProjectModel,
    ProjectRecord,
    RunAttempt,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import NetworkHandover


@dataclass(frozen=True)
class Warehouse:
    networks: NetworkWarehouse
    projects: ProjectWarehouse


def validate_run_facts(
    content: NetworkModel | NetworkHandover | None,
    status: NetworkStatus | None,
    parent_version_id: VersionId,
    authored_by: RunAttempt | None,
) -> None:
    """The contract's own preconditions, so both adapters refuse the same calls.

    A ValueError, not a domain error: no HTTP request can provoke it, so it needs no
    Problem mapping.
    """
    if content is None and status is None:
        raise ValueError("an update must carry content, a status, or both")
    if isinstance(content, NetworkHandover) and authored_by is None:
        raise ValueError("a handover may only be given alongside authored_by")
    if authored_by is not None and parent_version_id == VersionId.LATEST:
        raise ValueError("an authored version must name the parent_version_id its run read")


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
        chosen = [each for each in chosen if (each.authoring_run_id is not None) is solved]
    if status is not None:
        chosen = [each for each in chosen if each.status is status]
    if run_id is not None:
        chosen = [each for each in chosen if each.authoring_run_id == run_id]
    if parent_version_id is not None:
        chosen = [each for each in chosen if each.parent_version_id == parent_version_id]
    return chosen


def find_renamed_project(
    aliases: Sequence[ProjectAlias], name: str, *, as_of: datetime
) -> str | None:
    """The contract's own walk over the aliases, so no two adapters resolve differently.

    Each step takes the earliest rename of ``name`` after ``as_of`` and continues from
    that rename's time, so the walk cannot loop.
    """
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


class ProjectWarehouse(Protocol):
    def create(self, project: ProjectModel) -> ProjectRecord:
        """Create a project record, answering with the record written.

        Raises ReservedProjectError for the reserved unassigned project (the empty
        name): it exists by definition, so there is nothing to create, and a description
        written onto it here could never be changed or removed.

        Raises ProjectAlreadyExistsError if ``project.name`` already exists.
        """
        ...

    def update(self, project: ProjectModel) -> ProjectRecord:
        """Update an existing project record's description in place, answering with
        the record written.

        Only ``description`` changes; ``name`` is the record's identity, which only
        ``rename`` moves. ``created_at`` does not move.

        Raises ProjectNotFoundError if ``project.name`` does not exist. Raises
        ReservedProjectError for the reserved unassigned project (the empty name): it
        is not a record a caller owns, so it has no description to set.
        """
        ...

    def rename(self, old: str, new_name: str, *, description: str | None = None) -> ProjectRecord:
        """Move the project, its networks and every version of them to ``new_name``,
        answering with the record written.

        The project keeps its ``created_at``, and each network its version ids, so a run's
        ``output_version_id`` still names its results; ``updated_at`` moves. The rename is
        recorded as a ``ProjectAlias`` for ``find_renamed_project``. ``description=None``
        keeps the description, and a string replaces it in the same write. An ``old``
        equal to ``new_name`` is ``update`` with that description, or writes nothing
        without one.

        An implementer holds both project locks, ordered by record path, then every
        network lock of ``old``, sorted, then the alias lock, for the whole rename. A save
        to one of the networks meanwhile waits and then finds it absent.

        Raises ProjectNotFoundError if ``old`` is absent, ProjectAlreadyExistsError if
        ``new_name`` is taken, and ReservedProjectError when either is the reserved
        project (the empty name). Raises ValueError for a ``new_name`` ``ProjectModel``
        refuses. A refused rename moves nothing.
        """
        ...

    def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        """The name a project called ``name`` at ``as_of`` goes by now, or None when no
        rename since ``as_of`` applies.

        Follows renames in order, so A to B then B to C answers C. A rename before
        ``as_of`` does not apply, so a run solved under a project that later took an old
        name stays on that project.
        """
        ...

    def get(self, name: str) -> ProjectRecord:
        """Load a project record by name.

        Raises ProjectNotFoundError if absent.
        """
        ...

    def delete(self, name: str) -> None:
        """Delete a project record.

        Raises ProjectNotFoundError if absent. Raises ProjectHasNetworksError
        if any networks still exist under this project — a concrete adapter
        is responsible for making that check itself; this Protocol makes no
        assumption about how it accesses NetworkWarehouse state.

        Raises ReservedProjectError for the reserved unassigned project (the empty
        name), which ``exists`` reports as always present and so must not be removed.
        """
        ...

    def exists(self, name: str) -> bool:
        """Whether a project record currently exists for this name."""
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

        The reserved unassigned project (the empty name) is always listed, first, as
        the same record ``get("")`` answers.
        """
        ...


class NetworkWarehouse(Protocol):
    """Network records and their version history. ``add`` creates a record and
    ``update`` appends to it.
    """

    def add(self, network: NetworkModel, title: str, *, description: str = "") -> VersionInfo:
        """Create the first version of a network filed under ``network.project``.

        The project-record lock is held across the project-existence check and the
        write. ``ProjectWarehouse.delete`` checks for remaining networks under that
        same lock, so without one shared hold a create that has passed its own check
        lands a network after the delete saw none.

        Raises ProjectNotFoundError if ``network.project`` does not exist (an empty
        ``network.project`` is the reserved unassigned project and always exists).
        Raises NetworkAlreadyExistsError if ``network.network_key`` already exists.
        """
        ...

    def update(
        self,
        key: NetworkKey,
        content: NetworkModel | NetworkHandover | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        authored_by: RunAttempt | None = None,
    ) -> VersionInfo:
        """Append a new version to an existing network record.

        ``content`` says where the new version's content comes from, in one of three
        forms. A ``NetworkModel`` is stored as it stands, replacing the parent's
        document. A ``NetworkHandover`` names two objects in an object store, and the
        version is the parent carrying that handover's outputs with the parent's own
        outputs dropped, so a version can never report the previous solve's numbers as
        this one's; none of those numbers becomes a Python object, because an implementer
        copies parquet to parquet. None is the parent with its outputs dropped and
        nothing added, which is how a solve that produced no results reaches the network.
        A handover may only be given alongside ``authored_by``, and a call giving neither
        content nor ``status`` asks for nothing and raises ValueError.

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

        For a backend that keeps version genealogy, the write is guarded on what the
        record held when this call read it, so a caller never overwrites a version
        another writer committed in between. An implementer must make the guard and the
        write one step: checking the version and then writing it is last-write-wins
        however each half is locked.

        An adapter with no version genealogy (``NON_VERSIONED``) still accepts
        ``parent_version_id`` — the Protocol requires it — but does not validate it:
        there is nothing stored to compare it against, so the write proceeds regardless
        and is last-write-wins for that backend.

        ``authored_by`` marks a version a run produced. It is written off
        ``parent_version_id``, which must name a real version rather than being left at
        ``VersionId.LATEST``.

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

        One version is written per ``authored_by.attempt_id``: a replayed publish
        answers with the version the first call wrote rather than appending a second,
        while a retry of the same run authors its own. Keyed on the attempt, not the
        run — a failed attempt authors a version too, carrying its status and no
        outputs, so a guard keyed on the run would answer a retry with that empty
        version and the run would name results it does not hold.

        An adapter with no version genealogy (``NON_VERSIONED``) accepts ``authored_by``
        and stores neither id — the same rule it follows for ``title``, ``description``
        and ``parent_version_id``. Its answer names no run and no parent, and a replayed
        publish rewrites its one version rather than answering with an earlier one. Only
        the results survive, as the stored network.

        Raises NetworkNotFoundError if the network key does not exist, on every adapter.
        A versioned adapter also raises VersionNotFoundError when ``parent_version_id``
        names no version of this network. A write with no ``authored_by`` raises
        VersionConflictError when the record moved on while it was being prepared; an
        authored write does not, for the reason above — it keeps its version and leaves
        the current one where the other writer put it.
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

    def delete(self, key: NetworkKey) -> None:
        """Delete a network record and all its version history.

        Raises NetworkNotFoundError if absent.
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
        network instead.
        """
        ...

    def exists(self, key: NetworkKey) -> bool:
        """Whether a network record currently exists for this key."""
        ...

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        """The same networks as ``list``, with each one's record-level facts.

        One pass over the stored records: a caller must not have to follow up with
        ``get_record`` or ``list_versions`` per network.
        """
        ...

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """Network keys, optionally filtered to one project (by name or
        ProjectModel). With no filter (``None``), every network key across
        all projects.

        Raises TypeError if ``project`` is not None, a str, or a ProjectModel.
        """
        ...
