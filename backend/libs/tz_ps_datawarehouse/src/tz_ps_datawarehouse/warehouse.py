"""The NetworkWarehouse contract: persistence for NetworkModels, keyed by
(project, name), with a version history recorded as a title + description on
every save.

Adapters: a JSON-file backend (planned), with git-backed history when the
warehouse root is a git repository.
"""

from __future__ import annotations

from datetime import datetime
from typing import NewType, Protocol

from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkKey, NetworkModel

VersionId = NewType("VersionId", str)


class VersionInfo(BaseModel):
    """Metadata for one saved version of a network: identity, a title/description
    (like a commit message), and when it was recorded."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId
    version_number: int
    title: str
    description: str = ""
    created_at: datetime


class NetworkWarehouse(Protocol):
    def create(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Raises ValueError if ``network.project`` is empty. Raises
        NetworkAlreadyExistsError if ``network.network_key`` already exists.
        """
        ...

    def update(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Append a new version to an existing network record.

        Raises UnknownNetworkError if ``network.network_key`` does not exist.
        """
        ...

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        """Load a network: the latest version by default, or a specific version_id.

        Raises UnknownNetworkError if key is absent, or UnknownVersionError if
        version_id does not exist for a known key.
        """
        ...

    def delete(self, key: NetworkKey) -> None:
        """Delete a network record and all its version history.

        Raises UnknownNetworkError if absent.
        """
        ...

    def exists(self, key: NetworkKey) -> bool:
        """Whether a network record currently exists for this key."""
        ...

    def list_projects(self) -> list[str]:
        """All project names that have at least one network record."""
        ...

    def list_networks(self, project: str) -> list[NetworkKey]:
        """All network keys within a project."""
        ...

    def list_versions(self, key: NetworkKey) -> list[VersionInfo]:
        """All versions for a network, oldest first.

        Raises UnknownNetworkError if absent.
        """
        ...
