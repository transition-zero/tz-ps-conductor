from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from tz_ps_models import NetworkKey, SeriesIdentity, VersionId, WorkflowKey


class NetworkNotFoundError(KeyError):
    def __init__(self, key: NetworkKey) -> None:
        super().__init__(f"no network for project {key.project!r}, name {key.name!r}")
        self.key = key


class NetworkAlreadyExistsError(KeyError):
    """Raised by create() when a NetworkKey is already present."""

    def __init__(self, key: NetworkKey) -> None:
        super().__init__(f"network already exists for project {key.project!r}, name {key.name!r}")
        self.key = key


class NetworkRenameNotSupportedError(RuntimeError):
    def __init__(self, key: NetworkKey) -> None:
        super().__init__(
            f"this warehouse cannot rename network {key.name!r} in project {key.project!r}"
        )
        self.key = key


class MisindexedValuesError(ValueError):
    """Stored rows of a version that a formula read refuses, because the rows do not hold
    one value at each index."""


class MisindexedMeasureError(MisindexedValuesError):
    """Stored measure rows of a shape one aggregate cannot read as a formula means them: a
    component that holds a measure's total over the horizon and none of its rows over time,
    or two rows of one component, bus and timestep that nothing adds up.

    A formula adds a component's rows up and repeats a total at every timestep, so rows of
    either shape mean one number there and answer another through one aggregate. A read
    refuses them rather than answering either.
    """


class AggregateOutOfMemoryError(RuntimeError):
    """One compiled formula needed more memory than this warehouse's DuckDB cap allows.

    A formula whose two values both vary over time joins them on the component and the
    timestep, and that join is what runs out at a small cap.
    """


class RunValuesNotKeptError(RuntimeError):
    """The warehouse keeps no run values, so a solve's measures and per-cell duals cannot
    be read from it."""

    def __init__(self, key: NetworkKey) -> None:
        super().__init__(
            f"this warehouse keeps no run values for network {key.name!r} in project "
            f"{key.project!r}"
        )
        self.key = key


class VersionNotFoundError(KeyError):
    """``key`` names a network or a stored workflow: one fact has one slug, so a
    workflow's missing version is reported as a network's is (decision 6 of #1438)."""

    def __init__(self, key: NetworkKey | WorkflowKey, version_id: VersionId) -> None:
        super().__init__(
            f"no version {version_id!r} for project {key.project!r}, name {key.name!r}"
        )
        self.key = key
        self.version_id = version_id


class VersionConflictError(RuntimeError):
    """Raised when a network moved on between the read a write derived from and the
    write itself, so committing it would discard the version in between.

    Deliberately not a KeyError, unlike VersionNotFoundError: both versions exist and
    are known - the write is refused by a state precondition, not by a missing key.
    """

    def __init__(
        self,
        key: NetworkKey,
        expected: VersionId,
        found: VersionId,
        *,
        expected_import_id: str | None = None,
    ) -> None:
        """Given ``expected_import_id``, the guard on the import that wrote the current
        version failed. Version ids restart on a network added again under its name, so
        that message quotes no versions."""
        if expected_import_id is None:
            message = (
                f"project {key.project!r}, name {key.name!r} moved from version {expected!r} "
                f"to {found!r} while the write was being prepared"
            )
        else:
            message = (
                f"project {key.project!r}, name {key.name!r} was replaced by another import, "
                f"or written by something other than import {expected_import_id!r}"
            )
        super().__init__(message)
        self.key = key
        self.expected = expected
        self.found = found
        self.expected_import_id = expected_import_id


class WorkflowNotFoundError(KeyError):
    def __init__(self, key: WorkflowKey) -> None:
        super().__init__(f"no workflow for project {key.project!r}, name {key.name!r}")
        self.key = key


class WorkflowAlreadyExistsError(KeyError):
    def __init__(self, key: WorkflowKey) -> None:
        super().__init__(f"workflow already exists for project {key.project!r}, name {key.name!r}")
        self.key = key


class WorkflowChangedError(RuntimeError):
    """Raised when a workflow moved on between the read a write derived from and the write
    itself. The detail ends with the remedy, because milestone 4 has no frontend to write
    one: decision 6 of #1438.

    Not a KeyError, as ``VersionConflictError`` is not: both versions exist, and the write
    is refused by a precondition.
    """

    def __init__(self, key: WorkflowKey, expected: VersionId, found: VersionId) -> None:
        super().__init__(_build_workflow_changed_detail(key, expected, found))
        self.key = key
        self.expected = expected
        self.found = found


class ViewChangedError(RuntimeError):
    def __init__(self, key: NetworkKey, view_id: str, expected: str, found: str) -> None:
        super().__init__(
            f"the view {view_id!r} of the network {key.name!r} changed after "
            f"revision {expected!r} was read; it is now at revision {found!r}"
        )
        self.key = key
        self.view_id = view_id
        self.expected = expected
        self.found = found


def _build_workflow_changed_detail(key: WorkflowKey, expected: VersionId, found: VersionId) -> str:
    """``VersionId.LATEST`` names no version a caller read, so the stale-version wording
    would tell a person to reload a workflow nobody changed."""
    if expected == VersionId.LATEST:
        return (
            f"a save of the workflow {key.name!r} of the project {key.project!r} must name the "
            f"version it was read at, and {VersionId.LATEST!r} names none. Read the workflow "
            "again, and pass the version id it answers."
        )
    return (
        f"the workflow {key.name!r} of the project {key.project!r} changed after you "
        f"opened version {expected!r}; it is now at version {found!r}. Reload it, and "
        "make the edit again."
    )


class ProjectNotFoundError(KeyError):
    def __init__(self, name: str) -> None:
        super().__init__(f"no project {name!r}")
        self.name = name


class ProjectAlreadyExistsError(KeyError):
    """Raised by create() when a project name is already present."""

    def __init__(self, name: str) -> None:
        super().__init__(f"project {name!r} already exists")
        self.name = name


class ProjectHasNetworksError(RuntimeError):
    """Raised by delete() when a project still has network records.

    Deliberately not a KeyError: the project name is known and present — the
    operation is refused by a state precondition (existing dependents), not
    a missing or duplicate key.
    """

    def __init__(self, name: str, network_count: int) -> None:
        super().__init__(
            f"project {name!r} still has {network_count} network(s) and cannot be deleted"
        )
        self.name = name
        self.network_count = network_count


class ProjectHasWorkflowsError(RuntimeError):
    """Raised by delete() when a project still has workflows. A slug of its own, not
    ``project-has-networks``: each must say what the client has to remove."""

    def __init__(self, name: str, workflow_count: int) -> None:
        super().__init__(
            f"project {name!r} still has {workflow_count} workflow(s) and cannot be deleted"
        )
        self.name = name
        self.workflow_count = workflow_count


class ReservedProjectError(RuntimeError):
    """Raised by create(), update() and delete(), and by a workflow run, for the reserved
    unassigned project.

    Not a KeyError, for the same reason as ProjectHasNetworksError: ``exists("")`` is
    always True, so the project is present and the operation is refused for what it is.
    """

    def __init__(self, name: str) -> None:
        super().__init__(f"project {name!r} is the reserved unassigned project")
        self.name = name


class VersionHasDerivedVersionsError(RuntimeError):
    """Raised by delete_version() when other versions branch from this one.

    Deliberately not a KeyError: the version is known and present — the
    operation is refused by a state precondition (existing dependents), not
    a missing or duplicate key.
    """

    def __init__(self, key: NetworkKey, version_id: VersionId, derived_count: int) -> None:
        super().__init__(
            f"version {version_id!r} for project {key.project!r}, name {key.name!r} still has "
            f"{derived_count} derived version(s) and cannot be deleted"
        )
        self.key = key
        self.version_id = version_id
        self.derived_count = derived_count


class CurrentVersionCannotBeDeletedError(RuntimeError):
    """Raised by delete_version() when version_id is the network's current
    version.

    Deliberately distinct from VersionHasDerivedVersionsError: the current
    version may have zero derived versions and still be refused, because it
    is the target of the network's current ref, not because another version
    depends on it.
    """

    def __init__(self, key: NetworkKey, version_id: VersionId) -> None:
        super().__init__(
            f"version {version_id!r} for project {key.project!r}, name {key.name!r} is the "
            "current version and cannot be deleted; update() to a new version first"
        )
        self.key = key
        self.version_id = version_id


class LastVersionError(RuntimeError):
    """Raised by delete_version() when it is the only remaining version for
    a network.

    Deliberately not a KeyError, for the same reason as ProjectHasNetworksError
    above. Use NetworkWarehouse.delete() to remove the whole network instead.
    """

    def __init__(self, key: NetworkKey, version_id: VersionId) -> None:
        super().__init__(
            f"version {version_id!r} is the only version for project {key.project!r}, "
            f"name {key.name!r} and cannot be deleted; delete the network instead"
        )
        self.key = key
        self.version_id = version_id


class CorruptRecordError(RuntimeError):
    """Raised when a stored file's body cannot be parsed or is missing an
    expected key.

    Deliberately not a KeyError: NetworkNotFoundError and ProjectNotFoundError
    subclass KeyError, so a transport mapping KeyError to 404 would otherwise
    report a corrupted file as "not found" instead of surfacing the problem.
    """

    def __init__(self, at: Path | str) -> None:
        super().__init__(f"corrupt record at {at}")
        self.at = at
        """What could not be read: a path from a file-backed adapter, or the record's
        own key from a git-backed one, whose ref segments are one-way. Do not publish
        it - read ``identity``, which withholds the path half as server layout."""

    @property
    def identity(self) -> str | None:
        """The record's key, safe to publish, or ``None``.

        Derived rather than passed: a Path is storage layout and a str is the
        record's own identity, so an adapter naming one would have to repeat it.
        """
        return None if isinstance(self.at, Path) else self.at


class StorageUnwritableError(RuntimeError):
    """Raised when a record's directory refuses the lock file every access opens.

    A read raises it as readily as a write: the lock a read takes is a file the storage
    has to admit.
    """

    def __init__(self, path: Path) -> None:
        super().__init__(f"cannot write to the directory holding {path}")
        self.path = path


class DamagedIndexFileError(RuntimeError):
    def __init__(self, path: Path) -> None:
        super().__init__(
            f"the network index file {path} is damaged and cannot be moved aside; it is a cache"
            " that git can build again, so it is safe to delete"
        )
        self.path = path


class StorageTimeoutError(TimeoutError):
    def __init__(self) -> None:
        super().__init__("a warehouse call did not finish within its time limit")


class UnknownJobError(KeyError):
    def __init__(self, job_id: str) -> None:
        super().__init__(f"no job with id {job_id!r}")
        self.job_id = job_id


class RunNotFoundError(KeyError):
    def __init__(self, run_id: str) -> None:
        super().__init__(f"no run with id {run_id!r}")
        self.run_id = run_id


class ImportNotFoundError(KeyError):
    def __init__(self, import_id: str) -> None:
        super().__init__(f"no import with id {import_id!r}")
        self.import_id = import_id


class ExportNotFoundError(KeyError):
    def __init__(self, export_id: str) -> None:
        super().__init__(f"no export with id {export_id!r}")
        self.export_id = export_id


class WorkflowRunNotFoundError(KeyError):
    def __init__(self, run_id: str) -> None:
        super().__init__(f"no workflow run with id {run_id!r}")
        self.run_id = run_id


class WorkflowRunAlreadyExistsError(KeyError):
    def __init__(self, run_id: str) -> None:
        super().__init__(f"a workflow run with id {run_id!r} exists")
        self.run_id = run_id


class WorkflowRunInProgressError(RuntimeError):
    """Raised when a stored workflow already has a queued or running run. Not a KeyError, as
    ``WorkflowChangedError`` is not: the write is refused by a precondition, and both the
    workflow and the live run exist. The detail ends with the remedy, as decision 3 of #1439
    asks."""

    def __init__(self, key: WorkflowKey, run_id: str) -> None:
        super().__init__(
            f"the workflow {key.name!r} of the project {key.project!r} has the run "
            f"{run_id!r} in progress. Wait for it to end, or cancel it."
        )
        self.key = key
        self.run_id = run_id


class IdempotencyConflictError(RuntimeError):
    """Deliberately not a KeyError: the key is known and present — the operation is
    refused by a state precondition, not a missing or duplicate key.
    """

    def __init__(self, idempotency_key: str) -> None:
        super().__init__(f"idempotency key {idempotency_key!r} was used for another request")
        self.idempotency_key = idempotency_key


class UnknownResultError(KeyError):
    def __init__(self, run_id: str) -> None:
        super().__init__(f"no results stored for run {run_id!r}")
        self.run_id = run_id


class EmptyIdempotencyKeyError(ValueError):
    def __init__(self) -> None:
        super().__init__("idempotency_key must be non-empty; pass None for no deduplication")


class IdempotencyKeyTooLongError(ValueError):
    """Raised by create() for a key the index cannot hold, which no database writes."""

    def __init__(self, held: int, limit: int) -> None:
        super().__init__(f"idempotency_key holds {held} bytes, and a key holds {limit} at most")
        self.held = held
        self.limit = limit


class GitNotInstalledError(RuntimeError):
    """Raised at warehouse construction when the `git` binary isn't found."""

    def __init__(self, git_path: str | None = None) -> None:
        if git_path is not None:
            super().__init__(
                f'storage.warehouse_settings.git_path is "{git_path}", which is not an '
                "executable this process can run as git, and the GIT warehouse backend needs one"
            )
            return
        super().__init__(
            "git is not installed or not on PATH, and the GIT warehouse backend needs it. "
            "Install git. To stop using it instead, construct the GIT warehouse once with git "
            "available so mirror reconciliation and backfill complete, then set "
            "storage.warehouse_kind to NON_VERSIONED. No action is needed before switching only "
            "for a warehouse whose mirror is already reconciled; version history is lost because "
            "only git holds it."
        )


class PostgresqlDriverNotInstalledError(RuntimeError):
    def __init__(self) -> None:
        super().__init__(
            "asyncpg is not installed, and the POSTGRESQL warehouse needs it. Install the "
            "postgresql extra: tz-ps-conductor[postgresql] from a release, DATABASE=postgresql "
            "for the image or `make serve`. To use the default instead, set "
            "storage.warehouse_kind to GIT."
        )


class GitCommandError(RuntimeError):
    """Raised when a git subprocess invocation exits non-zero unexpectedly -
    i.e. not one of the specific, anticipated failure modes that map to a
    domain error (NetworkNotFoundError, etc.) instead."""

    def __init__(self, command: list[str], returncode: int, stderr: str) -> None:
        super().__init__(f"git command {command!r} exited {returncode}: {stderr}")
        self.command = command
        self.returncode = returncode
        self.stderr = stderr


@dataclass(frozen=True)
class RefusedSeries:
    identity: SeriesIdentity
    reason: str

    @property
    def identifier(self) -> str:
        return self.identity.identifier


class SeriesChangeRefusedError(ValueError):
    """Every refused series is carried, not only the first, so a client fixes a change in
    one round trip. The message names the count alone: a change naming a few thousand
    absent components must not put a few thousand sentences on the wire.
    """

    def __init__(self, key: NetworkKey, refused: Sequence[RefusedSeries]) -> None:
        super().__init__(
            f"{len(refused)} series cannot be written onto project "
            f"{key.project!r}, name {key.name!r}"
        )
        self.key = key
        self.refused = tuple(refused)


class ComponentsChangeRefusedError(ValueError):
    """A ``ComponentsChange`` that does not fit the version it is written onto. Each reason
    is carried, not only the first."""

    def __init__(self, key: NetworkKey, reasons: Sequence[str]) -> None:
        super().__init__(
            f"the change of components of project {key.project!r}, name {key.name!r} "
            f"does not fit its parent: {'; '.join(reasons)}"
        )
        self.key = key
        self.reasons = tuple(reasons)


class UnknownWarehouseKindError(ValueError):
    """A ``ValueError``, so ``StorageConfig`` reports it as a validation error."""

    def __init__(self, kind: str, installed: Sequence[str]) -> None:
        super().__init__(
            f"no installed warehouse declares the kind {kind!r}; the installed kinds are "
            f"{', '.join(installed) or 'none'}"
        )
        self.kind = kind
        self.installed = tuple(installed)


class DuplicateWarehouseKindError(ValueError):
    """A ``ValueError``, so ``StorageConfig`` reports it as a validation error."""

    def __init__(self, kind: str, entry_points: Sequence[str]) -> None:
        super().__init__(
            f"more than one installed warehouse declares the kind {kind!r}: "
            f"{', '.join(entry_points)}"
        )
        self.kind = kind
        self.entry_points = tuple(entry_points)
