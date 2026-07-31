"""Exceptions that the NetworkWarehouse and ProjectWarehouse contracts raise:
unknown lookups, create-time conflicts, and delete-time non-empty or
last-remaining conflicts."""

from __future__ import annotations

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


class UnstorableNameError(ValueError):
    """Raised when a name is valid but too long for the adapter to store.

    The JSON adapter escapes every other awkward name (see _paths.py), so
    length is the one limit it cannot encode its way around: a filesystem
    caps a single path component, and escaping inflates a name by up to 3x.
    """

    def __init__(self, name: str, encoded_length: int, limit: int) -> None:
        super().__init__(
            f"name {name!r} encodes to {encoded_length} characters, over the {limit} allowed "
            f"for one path component"
        )
        self.name = name
        self.encoded_length = encoded_length
        self.limit = limit


class UndecodableSegmentError(ValueError):
    """Raised when a file or directory in the warehouse was not written by this
    adapter, so its name is not a valid encoded segment.

    Decoding is the exact inverse of encoding, so a name the encoder could not
    have produced is a foreign or pre-encoding file rather than something to
    guess at: guessing would return a silently corrupted project or network
    name instead.
    """

    def __init__(self, segment: str, index: int) -> None:
        super().__init__(f"segment {segment!r} has a malformed escape at position {index}")
        self.segment = segment
        self.index = index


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
