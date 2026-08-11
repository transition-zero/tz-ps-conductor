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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkDiff, NetworkKey, NetworkModel, ProjectModel, VersionId, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    encode_segment,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
)
from tz_ps_datawarehouse.warehouse import NetworkWarehouse

logger = logging.getLogger(__name__)


class JsonNetworkWarehouse(NetworkWarehouse):
    def __init__(self, root: Path) -> None:
        self._root = root / "networks"

    def _path_for(self, key: NetworkKey) -> Path:
        return self._root / project_segment(key.project) / f"{encode_segment(key.name)}.json"

    def _load(self, path: Path) -> Any:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise CorruptRecordError(path) from exc

    def _read(self, path: Path) -> tuple[VersionInfo, NetworkModel]:
        raw = self._load(path)
        try:
            return (
                VersionInfo.model_validate(raw["version"]),
                NetworkModel.model_validate(raw["network"]),
            )
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc

    def _key_in(self, path: Path) -> NetworkKey:
        """The filename is a lossy slug and cannot be turned back into a name."""
        raw = self._load(path)
        try:
            network = raw["network"]
            return NetworkKey(project=network["project_name"], name=network["name"])
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc

    def _write(self, path: Path, info: VersionInfo, network: NetworkModel) -> None:
        payload = {
            "version": info.model_dump(mode="json"),
            "network": network.model_dump(mode="json"),
        }
        atomic_write(path, json.dumps(payload, indent=2) + "\n")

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
        if path.exists():
            log_and_raise(logger, NetworkAlreadyExistsError(network.network_key))
        info = self._new_version(1, title, description, parent_version_id=None)
        self._write(path, info, network)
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
        path = self._path_for(key)
        if not path.exists():
            log_and_raise(logger, UnknownNetworkError(key))
        current, _ = self._read(path)
        if parent_version_id is None:
            parent_version_id = current.version_id
        elif parent_version_id != current.version_id:
            log_and_raise(logger, UnknownVersionError(key, parent_version_id))
        info = self._new_version(
            current.version_number + 1, title, description, parent_version_id=parent_version_id
        )
        self._write(path, info, network)
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        path = self._path_for(key)
        if not path.exists():
            log_and_raise(logger, UnknownNetworkError(key))
        info, network = self._read(path)
        if version_id is not None and version_id != info.version_id:
            log_and_raise(logger, UnknownVersionError(key, version_id))
        logger.debug(
            "read network %r (project %r) version %d", key.name, key.project, info.version_number
        )
        return network

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self.get(network.network_key, version_id=version_id)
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
        path = self._path_for(key)
        if not path.exists():
            log_and_raise(logger, UnknownNetworkError(key))
        path.unlink()
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        path = self._path_for(key)
        if not path.exists():
            log_and_raise(logger, UnknownNetworkError(key))
        info, _ = self._read(path)
        if version_id != info.version_id:
            log_and_raise(logger, UnknownVersionError(key, version_id))
        log_and_raise(logger, LastVersionError(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        found = self._path_for(key).exists()
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        path = self._path_for(key)
        if not path.exists():
            log_and_raise(logger, UnknownNetworkError(key))
        info, _ = self._read(path)
        logger.debug("read history for network %r (project %r): 1 version", key.name, key.project)
        return [info]

    def _list_all(self) -> list[NetworkKey]:
        if not self._root.is_dir():
            return []
        return sorted(
            self._key_in(file)
            for project_dir in self._root.iterdir()
            if project_dir.is_dir()
            for file in project_dir.glob("*.json")
        )

    def _list_for_project(self, name: str) -> list[NetworkKey]:
        project_dir = self._root / project_segment(name)
        if not project_dir.is_dir():
            return []
        return sorted(self._key_in(file) for file in project_dir.glob("*.json"))

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        if project is None:
            keys = self._list_all()
            logger.debug("listed networks across all projects: %d found", len(keys))
            return keys
        name = project_name(project)
        keys = self._list_for_project(name)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
