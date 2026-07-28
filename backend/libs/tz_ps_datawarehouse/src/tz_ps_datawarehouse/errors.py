"""Exceptions the NetworkWarehouse and ProjectWarehouse contracts raise:
unknown lookups, create-time conflicts, and (for projects) a delete-time
non-empty conflict."""

from __future__ import annotations

from tz_ps_models import NetworkKey

from tz_ps_datawarehouse.warehouse import VersionId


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
