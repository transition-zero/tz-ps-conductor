"""The NetworkWarehouse and ProjectWarehouse contracts: persistence for
NetworkModels, keyed by (project, name) with a version history recorded as a
title + description on every save, and for the projects networks are filed
under, kept as plain metadata with no version history of its own.

Adapters: a JSON-file backend (planned), with git-backed history when the
warehouse root is a git repository.
"""

from __future__ import annotations

from datetime import datetime
from typing import NewType, Protocol

from pydantic import BaseModel, ConfigDict
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel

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
    parent_version_id: VersionId | None = None


class NetworkDiff(BaseModel):
    """Structural difference between an in-memory NetworkModel and a stored
    version of the same network_key."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    framework_name_changed: bool
    timesteps_changed: bool
    added_components: tuple[ComponentModel, ...]
    removed_components: tuple[ComponentModel, ...]
    changed_components: tuple[tuple[ComponentModel, ComponentModel], ...]
    """Each entry is (stored, incoming) for the same ComponentKey."""


class ProjectWarehouse(Protocol):
    def create(self, project: ProjectModel) -> None:
        """Create a project record.

        Raises ProjectAlreadyExistsError if ``project.name`` already exists.
        """
        ...

    def update(self, project: ProjectModel) -> None:
        """Update an existing project record's description in place.

        Only ``description`` changes; ``name`` is the record's identity, so
        renaming is out of scope (create a new project instead).

        Raises UnknownProjectError if ``project.name`` does not exist.
        """
        ...

    def get(self, name: str) -> ProjectModel:
        """Load a project record by name.

        Raises UnknownProjectError if absent.
        """
        ...

    def delete(self, name: str) -> None:
        """Delete a project record.

        Raises UnknownProjectError if absent. Raises ProjectHasNetworksError
        if any networks still exist under this project — a concrete adapter
        is responsible for making that check itself; this Protocol makes no
        assumption about how it accesses NetworkWarehouse state.
        """
        ...

    def exists(self, name: str) -> bool:
        """Whether a project record currently exists for this name."""
        ...

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        """All network keys filed under this project (by name or ProjectModel).

        Raises UnknownProjectError if the project does not exist. A concrete
        adapter is responsible for accessing NetworkWarehouse state itself,
        as with the ``delete()`` precondition check above.
        """
        ...

    def get_network(
        self,
        project: str | ProjectModel,
        name: str,
        *,
        version_id: VersionId | None = None,
    ) -> NetworkModel:
        """Load a network filed under this project: the latest version by
        default, or a specific version_id.

        Raises UnknownProjectError if the project does not exist. Raises
        UnknownNetworkError if no network named ``name`` exists under it, or
        UnknownVersionError if version_id does not exist for a known key.
        """
        ...

    def list(self) -> list[ProjectModel]:
        """All known project records: the authoritative registry of
        projects, independent of whether each currently has any networks.
        """
        ...


class NetworkWarehouse(Protocol):
    def create(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Raises UnknownProjectError if ``network.project`` does not exist as
        a Project record (an empty ``network.project`` will never satisfy
        this, since "" is never a valid, created project name). Raises
        NetworkAlreadyExistsError if ``network.network_key`` already exists.
        """
        ...

    def update(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Append a new version to an existing network record.

        ``parent_version_id`` selects which existing version this save
        branches from. If omitted (the default), it attaches to the current
        latest version for ``network.network_key`` — i.e. today's linear
        "append to the tip" behaviour is unchanged unless a caller opts into
        branching by passing an explicit parent.

        Raises UnknownNetworkError if ``network.network_key`` does not exist.
        Raises UnknownVersionError if ``parent_version_id`` is given but does
        not exist for this network.
        """
        ...

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        """Load a network: the latest version by default, or a specific version_id.

        Raises UnknownNetworkError if key is absent, or UnknownVersionError if
        version_id does not exist for a known key.
        """
        ...

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        """Diff ``network`` against a stored version of the same network_key:
        the latest by default, or a specific version_id.

        Raises UnknownNetworkError if ``network.network_key`` does not exist,
        or UnknownVersionError if version_id does not exist for a known key.
        """
        ...

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        """All versions for a network, oldest first.

        Raises UnknownNetworkError if absent.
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

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """Network keys, optionally filtered to one project (by name or
        ProjectModel). With no filter, every network key across all projects.
        """
        ...
