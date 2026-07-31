"""JSON-file NetworkWarehouse adapter: one JSON file per network, at
``<root>/networks/<project>/<name>.json``, holding the current NetworkModel
plus its (single) VersionInfo.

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

from tz_ps_models import NetworkDiff, NetworkKey, NetworkModel, ProjectModel, VersionId, VersionInfo

from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    exists_with_exact_case,
    has_case_insensitive_clash,
    log_and_raise,
    project_name,
    project_name_from_segment,
    project_segment,
    validate_path_segment,
)
from tz_ps_datawarehouse.errors import (
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
)

logger = logging.getLogger(__name__)


class JsonNetworkWarehouse:
    def __init__(self, root: Path) -> None:
        self._root = root / "networks"

    def _path_for(self, key: NetworkKey) -> Path:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        return self._root / project / f"{name}.json"

    def _exists(self, path: Path) -> bool:
        """Whether ``path`` is stored, spelled exactly as asked for.

        Names are case-sensitive, so a case-insensitive filesystem must not
        answer a lookup for "grid" with a stored "Grid".
        """
        return exists_with_exact_case(path, below=self._root)

    def _read(self, path: Path) -> tuple[VersionInfo, NetworkModel]:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return (
            VersionInfo.model_validate(raw["version"]),
            NetworkModel.model_validate(raw["network"]),
        )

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
        # A case-only clash is refused on every platform: a case-insensitive
        # filesystem can't hold both spellings, so the second would overwrite
        # the first.
        if self._exists(path) or has_case_insensitive_clash(path):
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
        if not self._exists(path):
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
        if not self._exists(path):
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
        if not self._exists(path):
            log_and_raise(logger, UnknownNetworkError(key))
        path.unlink()
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        path = self._path_for(key)
        if not self._exists(path):
            log_and_raise(logger, UnknownNetworkError(key))
        info, _ = self._read(path)
        if version_id != info.version_id:
            log_and_raise(logger, UnknownVersionError(key, version_id))
        log_and_raise(logger, LastVersionError(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        try:
            path = self._path_for(key)
        except ValueError:
            return False
        found = self._exists(path)
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        path = self._path_for(key)
        if not self._exists(path):
            log_and_raise(logger, UnknownNetworkError(key))
        info, _ = self._read(path)
        logger.debug("read history for network %r (project %r): 1 version", key.name, key.project)
        return [info]

    def _list_all(self) -> list[NetworkKey]:
        if not self._root.is_dir():
            return []
        return [
            NetworkKey(project=project_name_from_segment(project_dir.name), name=file.stem)
            for project_dir in sorted(p for p in self._root.iterdir() if p.is_dir())
            for file in sorted(project_dir.glob("*.json"))
        ]

    def _list_for_project(self, name: str) -> list[NetworkKey]:
        try:
            project_dir = self._root / project_segment(name)
        except ValueError:
            return []
        if not project_dir.is_dir():
            return []
        return [
            NetworkKey(project=name, name=file.stem) for file in sorted(project_dir.glob("*.json"))
        ]

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        if project is None:
            keys = self._list_all()
            logger.debug("listed networks across all projects: %d found", len(keys))
            return keys
        name = project_name(project)
        keys = self._list_for_project(name)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
