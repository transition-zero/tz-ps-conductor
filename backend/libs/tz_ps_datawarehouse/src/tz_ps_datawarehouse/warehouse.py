"""The NetworkWarehouse and ProjectWarehouse contracts: persistence for
NetworkModels, keyed by (project, name) with a version history recorded as a
title + description on every save, and for the projects networks are filed
under, kept as plain metadata with no version history of its own.

Adapters: a JSON-file backend with no version history of its own (see
JsonNetworkWarehouse/JsonProjectWarehouse), with git-backed history planned
for when the warehouse root is a git repository.

Names: an adapter accepts every name a NamedModel accepts, stores it
verbatim, and returns it unchanged — never normalised, case-folded, or
refused for resembling something the backing store finds awkward — so the
same names are legal whichever adapter is in use. The one exception an
adapter may raise is UnstorableNameError, for a name it cannot represent at
all; the JSON adapter escapes everything else, but a filesystem still caps
how long a single path component may be.
"""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import NetworkDiff, NetworkKey, NetworkModel, ProjectModel, VersionId, VersionInfo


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

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        """Create the first version of a network filed under ``network.project``.

        Raises UnknownProjectError if ``network.project`` does not exist as a
        Project record (an empty ``network.project`` will never satisfy this,
        since "" is never a valid, created project name). Raises
        NetworkAlreadyExistsError if ``network.network_key`` already exists.
        """
        ...

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        """All network keys filed under this project (by name or ProjectModel).

        Raises UnknownProjectError if the project does not exist. A concrete
        adapter is responsible for accessing NetworkWarehouse state itself,
        as with the ``delete()`` precondition check above. Raises TypeError
        if ``project`` is not a str or ProjectModel.
        """
        ...

    def list(self) -> list[ProjectModel]:
        """All known project records: the authoritative registry of
        projects, independent of whether each currently has any networks.
        """
        ...


class NetworkWarehouse(Protocol):
    """Manages network version history once a network exists. Creating the
    first version is ProjectWarehouse.add_network()'s job, not this
    Protocol's — a network cannot exist without a project, so that's where
    the project-existence check naturally lives."""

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

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        """Delete a single version from a network's history.

        Raises UnknownNetworkError if key is absent. Raises UnknownVersionError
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

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """Network keys, optionally filtered to one project (by name or
        ProjectModel). With no filter (``None``), every network key across
        all projects.

        Raises TypeError if ``project`` is not None, a str, or a ProjectModel.
        """
        ...
