"""JSON-file ProjectWarehouse adapter: one JSON file per project, at
``<root>/projects/<name-slug>.json``.

Shares its ``root`` with a JsonNetworkWarehouse passed in at construction
(``<root>/networks/...`` - see that module).
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from pydantic import ValidationError
from tz_ps_models import NetworkKey, NetworkModel, NetworkRecord, ProjectModel, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_record,
    project_records,
    record_lock,
    record_lock_if_present,
)
from tz_ps_datawarehouse.adapters.outbound._project_networks import (
    add_network_to,
    require_existing_project,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse

logger = logging.getLogger(__name__)


class JsonProjectWarehouse(ProjectWarehouse):
    def __init__(self, root: Path, networks: JsonNetworkWarehouse) -> None:
        self._root = root
        self._networks = networks

    def _path_for(self, name: str) -> Path:
        return project_record(self._root, name)

    def create(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        # Held across the check and the write, or two concurrent creates both pass it.
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, ProjectAlreadyExistsError(project.name))
            atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("created project %r", project.name)

    @contextmanager
    def _existing(self, name: str) -> Iterator[Path]:
        """The project's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.
        """
        path = self._path_for(name)
        with record_lock_if_present(path) as found:
            if not found:
                log_and_raise(logger, ProjectNotFoundError(name))
            yield path

    def update(self, project: ProjectModel) -> None:
        with self._existing(project.name) as path:
            atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("updated project %r", project.name)

    def get(self, name: str) -> ProjectModel:
        path = self._path_for(name)
        with record_lock_if_present(path) as found:
            if found:
                logger.debug("read project %r", name)
                return self._read(path)
            if name != "":
                log_and_raise(logger, ProjectNotFoundError(name))
        return self._materialize_unassigned(path)

    def _materialize_unassigned(self, path: Path) -> ProjectModel:
        # The reserved "unassigned" project always exists, so a first read writes it
        # rather than raising. The lookup is repeated under the lock: without it, a
        # create that landed since the caller's check loses its project to the blank
        # default written below.
        with record_lock(path):
            if path.exists():
                return self._read(path)
            model = ProjectModel(name="")
            atomic_write(path, model.model_dump_json(indent=2) + "\n")
        logger.info("materialized the reserved unassigned project")
        return model

    def _read(self, path: Path) -> ProjectModel:
        """Every read of a project file passes through here, so a read takes the lock
        here and no caller can forget it; one already holding it re-enters.

        A file it cannot read is `CorruptRecordError`, naming the path, because the git
        adapter answers that for the same file (`_git._migrate_project_file`) and a
        record kind's two backends must not disagree about it. Wider than the network
        record's rule, where a body the model refuses stays a `ValidationError` and
        only a parse failure is corrupt: `model_validate_json` reports a JSON syntax
        error and a refused field as one exception, so telling them apart here would
        mean reading pydantic's error types.
        """
        with record_lock(path):
            try:
                return ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))
            except (UnicodeDecodeError, ValidationError) as exc:
                log_and_raise(logger, CorruptRecordError(path), exc)

    def delete(self, name: str) -> None:
        # The only place that nests a network record lock inside a project's; anything
        # that ever nests the two must take the project lock first.
        with self._existing(name) as path:
            remaining = self._networks.list(name)
            if remaining:
                log_and_raise(logger, ProjectHasNetworksError(name, len(remaining)))
            path.unlink()
        logger.info("deleted project %r", name)

    def exists(self, name: str) -> bool:
        if name == "":
            # The reserved "unassigned" project always exists by definition,
            # whether or not it has been materialized on disk yet.
            return True
        with record_lock_if_present(self._path_for(name)) as found:
            logger.debug("exists check for project %r: %s", name, found)
            return found

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        # See GitJSONProjectWarehouse.add_network: the same race, so the same lock.
        # `delete()` below checks for remaining networks under this lock, and a create
        # that has already passed its own project check would otherwise land a network
        # after that check saw none.
        with record_lock(project_record(self._root, network.project_name)):
            return add_network_to(
                self.exists,
                self._networks,
                network,
                title=title,
                description=description,
                log=logger,
            )

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = require_existing_project(self.exists, project, log=logger)
        return self._networks.list(name)

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = require_existing_project(self.exists, project, log=logger)
        return self._networks.list_records(name)

    def list(self) -> list[ProjectModel]:
        if not self._root.is_dir():
            logger.debug("listed projects: 0 found (no root dir)")
            return []
        projects = [self._read(file) for file in project_records(self._root)]
        sorted_projects = sorted(projects, key=lambda project: project.name)
        logger.debug("listed projects: %d found", len(sorted_projects))
        return sorted_projects
