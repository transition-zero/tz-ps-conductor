"""The NetworkWarehouse and ProjectWarehouse contracts: persistence for
NetworkModels, keyed by (project, name) with a version history recorded as a
title + description on every save, and for the projects networks are filed
under, kept as plain metadata with no version history of its own.

Adapters: a JSON-file backend with no version history of its own (see
JsonNetworkWarehouse/JsonProjectWarehouse), and a git-backed one that keeps
a version per commit (see GitJSONNetworkWarehouse/GitJSONProjectWarehouse).

Names: an adapter accepts every name a NamedModel can serialize, stores it
verbatim, and returns it unchanged — never normalised, case-folded, or
refused — so the same names are legal whichever adapter is in use. Both
adapters put a lossy, human-readable slug in the path they store under (a
filename for one, a ref for the other); the authoritative name lives in the
stored body, which is where listing reads it from.
"""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkVersion,
    ProjectModel,
    RunId,
    VersionId,
    VersionInfo,
)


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

        Raises ProjectNotFoundError if ``project.name`` does not exist.
        """
        ...

    def get(self, name: str) -> ProjectModel:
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
        """
        ...

    def exists(self, name: str) -> bool:
        """Whether a project record currently exists for this name."""
        ...

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        """Create the first version of a network filed under ``network.project``.

        Raises ProjectNotFoundError if ``network.project`` does not exist as a
        Project record (an empty ``network.project`` will never satisfy this,
        since "" is never a valid, created project name). Raises
        NetworkAlreadyExistsError if ``network.network_key`` already exists.
        """
        ...

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        """All network keys filed under this project (by name or ProjectModel).

        Raises ProjectNotFoundError if the project does not exist. A concrete
        adapter is responsible for accessing NetworkWarehouse state itself,
        as with the ``delete()`` precondition check above. Raises TypeError
        if ``project`` is not a str or ProjectModel.
        """
        ...

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        """The same networks as ``list_networks``, with each one's record-level facts.

        Raises the same errors as ``list_networks``.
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

        For an adapter that keeps version genealogy (the git-backed one), the
        write is guarded on what the record held when this call read it, so a
        caller never overwrites a version another writer committed in between:
        an implementer must make the guard and the write one step, since
        checking the version and then writing it is last-write-wins however
        each half is locked. Raises UnknownVersionError there if
        ``parent_version_id`` is given but does not exist for this network, or
        VersionConflictError if the record moved on while the write was being
        prepared — an adapter keeping one version reports a stale
        ``parent_version_id`` this way too, since for it the two are the same
        fact.

        An adapter with no version genealogy at all (``NON_VERSIONED``) still
        accepts ``parent_version_id`` — the Protocol requires it — but does not
        validate it: there is nothing stored to compare it against, so the
        write proceeds regardless and is last-write-wins for that backend, with
        neither VersionNotFoundError nor VersionConflictError raised from it.

        Raises NetworkNotFoundError if ``network.network_key`` does not exist,
        on every adapter. A versioned adapter also raises VersionNotFoundError
        when ``parent_version_id`` names no version of this network, and
        VersionConflictError when the record moved on while the write was
        being prepared.
        """
        ...

    def add_authored_version(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        run_id: RunId,
        parent_version_id: VersionId,
    ) -> VersionInfo:
        """Append a version a run produced, and do not move the current version.

        That last part is the whole point: a solve reads one version and writes
        another, and a person editing the network while it runs must keep the
        latest version. An implementer that keeps only one version has nowhere
        to put the distinction and replaces its one version instead.

        ``parent_version_id`` is required, not defaulted: a solve always knows
        the version it read, and defaulting it to the tip would attach the
        results to whatever was saved in the meantime.

        A separate method rather than a flag on ``update`` — an argument that
        decides whether the tip moves is exactly the boolean flag argument the
        coding rules refuse.

        Raises NetworkNotFoundError if ``network.network_key`` does not exist, and
        VersionNotFoundError if ``parent_version_id`` does not exist for it.
        """
        ...

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        """Load a network with the VersionInfo it was read at: the latest version by
        default, or a specific version_id.

        One pass over the stored record: a caller that has to know which version it
        loaded must not have to follow up with ``get_history``.

        Raises NetworkNotFoundError if key is absent, or VersionNotFoundError if
        version_id does not exist for a known key.
        """
        ...

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        """Diff ``network`` against a stored version of the same network_key:
        the latest by default, or a specific version_id.

        Raises NetworkNotFoundError if ``network.network_key`` does not exist,
        or VersionNotFoundError if version_id does not exist for a known key.
        """
        ...

    def get_record(self, key: NetworkKey) -> NetworkRecord:
        """A network's record-level facts: when it was created, and its current version.

        ``created_at`` is when the record was first written and never moves, whether or
        not the adapter keeps version history.

        Raises NetworkNotFoundError if absent.
        """
        ...

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        """All versions for a network, oldest first.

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
        ``get_record`` or ``get_history`` per network.
        """
        ...

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """Network keys, optionally filtered to one project (by name or
        ProjectModel). With no filter (``None``), every network key across
        all projects.

        Raises TypeError if ``project`` is not None, a str, or a ProjectModel.
        """
        ...
