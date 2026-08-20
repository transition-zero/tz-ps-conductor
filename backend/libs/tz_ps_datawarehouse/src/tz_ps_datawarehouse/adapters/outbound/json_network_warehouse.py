"""JSON-file NetworkWarehouse adapter: one JSON file per network, at
``<root>/networks/<project-segment>/<name-slug>.json``, holding the current
NetworkModel plus its (single) VersionInfo.

No version history: ``update()`` overwrites the stored version in place
rather than appending to a log. A later, git-backed adapter is where real
history lands; this one lets a project be persisted today without waiting
for that. The Protocol's version-history surface (``parent_version_id``,
``get_history``, ``delete_version``) is honoured literally under that
constraint: there is always at most one version, so ``get_history``
returns a single-element list and ``delete_version`` always raises -
either the version given doesn't exist, or it does and it's the only one
(``LastVersionError``).
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkVersion,
    ProjectModel,
    VersionId,
    VersionInfo,
)

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    encode_segment,
    project_name,
    project_segment,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound._records import (
    MalformedTimestampError,
    StoredNetwork,
    dump_network_record,
    parse_network_key,
    parse_network_record,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
    VersionConflictError,
)
from tz_ps_datawarehouse.warehouse import NetworkWarehouse

logger = logging.getLogger(__name__)


class JsonNetworkWarehouse(NetworkWarehouse):
    def __init__(self, root: Path) -> None:
        self._root = root / "networks"

    def _path_for(self, key: NetworkKey) -> Path:
        return self._root / project_segment(key.project) / f"{encode_segment(key.name)}.json"

    @contextmanager
    def _existing(self, key: NetworkKey) -> Iterator[Path]:
        """The record's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.

        The check belongs inside the lock: Path.exists answers False for a file a
        concurrent rename is replacing.
        """
        path = self._path_for(key)
        with record_lock(path):
            if not path.exists():
                log_and_raise(logger, UnknownNetworkError(key))
            yield path

    def _load(self, path: Path) -> Any:
        """Every read of a record file passes through here, so a read takes the lock
        here and no caller can forget it; one already holding it re-enters, as
        atomic_write does inside update.

        Do not hoist the lock out to the callers and leave an unlocked read body
        behind: that turns a guarantee the code makes into an obligation on every
        caller that nothing checks. A re-entry costs one path.resolve() and two
        counter increments.
        """
        try:
            with record_lock(path):
                return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise CorruptRecordError(path) from exc

    def _read(self, path: Path) -> StoredNetwork:
        raw = self._load(path)
        try:
            return parse_network_record(raw)
        except (KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    def _key_in(self, path: Path) -> NetworkKey:
        raw = self._load(path)
        try:
            return parse_network_key(raw)
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc

    def _record_in(self, path: Path) -> NetworkRecord:
        stored = self._read(path)
        return NetworkRecord(
            key=stored.network.network_key,
            framework_name=stored.network.framework_name,
            created_at=stored.created_at,
            current_version=stored.version,
        )

    def _write(
        self, path: Path, info: VersionInfo, network: NetworkModel, created_at: datetime
    ) -> None:
        atomic_write(path, dump_network_record(info, network, created_at))

    def _new_version(
        self,
        version_number: int,
        title: str,
        description: str,
        *,
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        return VersionInfo(
            version_id=VersionId(uuid.uuid4().hex),
            version_number=version_number,
            title=title,
            description=description,
            created_at=datetime.now(UTC),
            parent_version_id=parent_version_id,
        )

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: the only public entry
        point for creating a network is ProjectWarehouse.add_network(),
        which validates the project exists before delegating here.
        """
        path = self._path_for(network.network_key)
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, NetworkAlreadyExistsError(network.network_key))
            info = self._new_version(1, title, description, parent_version_id=None)
            self._write(path, info, network, info.created_at)
        logger.info(
            "created network %r (project %r) version %d",
            network.network_key.name,
            network.network_key.project,
            info.version_number,
        )
        return info

    def update(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None = None,
    ) -> VersionInfo:
        key = network.network_key
        # The lock _existing holds covers the write as well as the read: without that,
        # two writers read one version, both pass the check, and the second rename
        # discards the first's write.
        with self._existing(key) as path:
            stored = self._read(path)
            info = self._next_version_of(key, stored, title, description, parent_version_id)
            # The record's creation time is carried forward, not restamped.
            self._write(path, info, network, stored.created_at)
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def _next_version_of(
        self,
        key: NetworkKey,
        stored: StoredNetwork,
        title: str,
        description: str,
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        """A parent that is not the stored one is a conflict, not a missing version: this
        adapter keeps one version, so a caller naming another read it before it moved."""
        current = stored.version
        if parent_version_id is not None and parent_version_id != current.version_id:
            log_and_raise(logger, VersionConflictError(key, parent_version_id, current.version_id))
        return self._new_version(
            current.version_number + 1,
            title,
            description,
            parent_version_id=current.version_id,
        )

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        with self._existing(key) as path:
            stored = self._read(path)
        if version_id is not None and version_id != stored.version.version_id:
            log_and_raise(logger, UnknownVersionError(key, version_id))
        logger.debug(
            "read network %r (project %r) version %d",
            key.name,
            key.project,
            stored.version.version_number,
        )
        return NetworkVersion(network=stored.network, version=stored.version)

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self.get_version(network.network_key, version_id=version_id).network
        old_components = {c.component_key: c for c in stored.components}
        new_components = {c.component_key: c for c in network.components}
        added = tuple(c for key, c in new_components.items() if key not in old_components)
        removed = tuple(c for key, c in old_components.items() if key not in new_components)
        changed = tuple(
            (old_components[key], new_components[key])
            for key in old_components
            if key in new_components and old_components[key] != new_components[key]
        )
        logger.debug(
            "diffed network %r (project %r): %d added, %d removed, %d changed",
            network.network_key.name,
            network.network_key.project,
            len(added),
            len(removed),
            len(changed),
        )
        return NetworkDiff(
            framework_name_changed=stored.framework_name != network.framework_name,
            timesteps_changed=stored.timesteps != network.timesteps,
            added_components=added,
            removed_components=removed,
            changed_components=changed,
        )

    def delete(self, key: NetworkKey) -> None:
        with self._existing(key) as path:
            path.unlink()
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        with self._existing(key) as path:
            if version_id != self._read(path).version.version_id:
                log_and_raise(logger, UnknownVersionError(key, version_id))
        log_and_raise(logger, LastVersionError(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        path = self._path_for(key)
        with record_lock(path):
            found = path.exists()
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def get_record(self, key: NetworkKey) -> NetworkRecord:
        with self._existing(key) as path:
            record = self._record_in(path)
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        with self._existing(key) as path:
            version = self._read(path).version
        logger.debug("read history for network %r (project %r): 1 version", key.name, key.project)
        return [version]

    def _files_in(self, name: str | None) -> list[Path]:
        if name is not None:
            project_dir = self._root / project_segment(name)
            return sorted(project_dir.glob("*.json")) if project_dir.is_dir() else []
        if not self._root.is_dir():
            return []
        return sorted(
            file
            for project_dir in self._root.iterdir()
            if project_dir.is_dir()
            for file in project_dir.glob("*.json")
        )

    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        name = None if project is None else project_name(project)
        records = sorted(
            (self._record_in(file) for file in self._files_in(name)),
            key=lambda record: record.key,
        )
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        name = None if project is None else project_name(project)
        keys = sorted(self._key_in(file) for file in self._files_in(name))
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
