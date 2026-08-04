"""Exceptions the NetworkWarehouse, ProjectWarehouse and JobStore contracts raise:
unknown lookups, create-time conflicts, delete-time non-empty or last-remaining
conflicts, and an idempotency key replayed against a different network. Also the
SqliteJobStore adapter's own construction-time argument validation."""

from __future__ import annotations

from pathlib import Path

from tz_ps_models import NetworkKey, VersionId


class UnknownNetworkError(KeyError):
    """Raised when a NetworkKey is not present in the warehouse."""

    def __init__(self, key: NetworkKey) -> None:
        super().__init__(f"no network for project {key.project!r}, name {key.name!r}")
        self.key = key


class NetworkAlreadyExistsError(KeyError):
    """Raised by create() when a NetworkKey is already present."""

    def __init__(self, key: NetworkKey) -> None:
        super().__init__(f"network already exists for project {key.project!r}, name {key.name!r}")
        self.key = key


class UnknownVersionError(KeyError):
    """Raised when a VersionId does not exist for a known NetworkKey."""

    def __init__(self, key: NetworkKey, version_id: VersionId) -> None:
        super().__init__(
            f"no version {version_id!r} for project {key.project!r}, name {key.name!r}"
        )
        self.key = key
        self.version_id = version_id


class UnknownProjectError(KeyError):
    """Raised when a project name is not present in the warehouse."""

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

    Deliberately not a KeyError: UnknownNetworkError and UnknownProjectError
    subclass KeyError, so a transport mapping KeyError to 404 would otherwise
    report a corrupted file as "not found" instead of surfacing the problem.
    """

    def __init__(self, path: Path) -> None:
        super().__init__(f"corrupt record at {path}")
        self.path = path


class UnknownJobError(KeyError):
    """Raised when a job id is not present in the store."""

    def __init__(self, job_id: str) -> None:
        super().__init__(f"no job with id {job_id!r}")
        self.job_id = job_id


class IdempotencyConflictError(RuntimeError):
    """Raised when an idempotency key is replayed against a different network.

    Deliberately not a KeyError: the key is known and present — the operation is
    refused by a state precondition, not a missing or duplicate key.
    """

    def __init__(self, idempotency_key: str) -> None:
        super().__init__(f"idempotency key {idempotency_key!r} was used for another network")
        self.idempotency_key = idempotency_key


class EmptyIdempotencyKeyError(ValueError):
    """Raised by create() when an idempotency key is the empty string.

    Subclasses ValueError so existing handlers still catch it.
    """

    def __init__(self) -> None:
        super().__init__("idempotency_key must be non-empty; pass None for no deduplication")


class PathlessSqliteUrlError(ValueError):
    """Raised by SqliteJobStore when the url has no file path, e.g. ``sqlite://``.

    That URL is SQLAlchemy's spelling for a database private to one connection, so
    a second thread or a second connection sees an empty, table-less database.
    """

    def __init__(self, url: str) -> None:
        super().__init__(f"{url!r} has no file path; SqliteJobStore requires sqlite:///<path>")
        self.url = url
