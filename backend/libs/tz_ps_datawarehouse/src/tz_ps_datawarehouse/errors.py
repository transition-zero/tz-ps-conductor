"""Exceptions the NetworkWarehouse contract raises: unknown lookups and
create-time conflicts."""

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
