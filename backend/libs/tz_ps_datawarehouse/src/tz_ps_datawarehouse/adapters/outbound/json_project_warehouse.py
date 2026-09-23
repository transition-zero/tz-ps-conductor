"""JSON-file ProjectWarehouse adapter: one JSON file per project, at
``<root>/projects/<name-slug>.json``.

Shares its ``root`` with a JsonNetworkWarehouse passed in at construction
(``<root>/networks/...`` - see that module).
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from pydantic import ValidationError
from tz_ps_models import NetworkKey, NetworkRecord, ProjectModel, ProjectRecord

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_record,
    project_records,
    record_lock,
    record_lock_if_present,
)
from tz_ps_datawarehouse.adapters.outbound._project_networks import (
    require_existing_project,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse

logger = logging.getLogger(__name__)


class JsonProjectWarehouse(ProjectWarehouse):
    def __init__(self, root: Path, networks: JsonNetworkWarehouse) -> None:
        self._root = root
        self._networks = networks

    def _path_for(self, name: str) -> Path:
        return project_record(self._root, name)

    def create(self, project: ProjectModel) -> ProjectRecord:
        if project.name == "":
            log_and_raise(logger, ReservedProjectError(project.name))
        path = self._path_for(project.name)
        # Held across the check and the write, or two concurrent creates both pass it.
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, ProjectAlreadyExistsError(project.name))
            now = datetime.now(tz=UTC)
            record = self._write(project, created_at=now, updated_at=now)
        logger.info("created project %r", project.name)
        return record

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

    def update(self, project: ProjectModel) -> ProjectRecord:
        if project.name == "":
            log_and_raise(logger, ReservedProjectError(project.name))
        with self._existing(project.name) as path:
            existing = self._read(path)
            record = self._write(
                project, created_at=existing.created_at, updated_at=datetime.now(tz=UTC)
            )
        logger.info("updated project %r", project.name)
        return record

    def _write(
        self, project: ProjectModel, *, created_at: datetime, updated_at: datetime
    ) -> ProjectRecord:
        """The envelope write, with no reserved-project guard.

        ProjectMirror publishes a git write through here, including the one that
        brings the reserved project into existence, so the guard belongs on the
        public methods above and not on this.
        """
        record = ProjectRecord(project=project, created_at=created_at, updated_at=updated_at)
        payload = {
            "created_at": created_at.isoformat(),
            "updated_at": updated_at.isoformat(),
            "project": project.model_dump(mode="json"),
        }
        atomic_write(self._path_for(project.name), json.dumps(payload, indent=2) + "\n")
        return record

    def get(self, name: str) -> ProjectRecord:
        path = self._path_for(name)
        with record_lock_if_present(path) as found:
            if found:
                logger.debug("read project %r", name)
                return self._read(path)
            if name != "":
                log_and_raise(logger, ProjectNotFoundError(name))
        return self._materialize_unassigned(path)

    def _materialize_unassigned(self, path: Path) -> ProjectRecord:
        # The reserved "unassigned" project always exists, so a first read writes it
        # rather than raising. The lookup is repeated under the lock: without it, a
        # create that landed since the caller's check loses its project to the blank
        # default written below.
        with record_lock(path):
            if path.exists():
                return self._read(path)
            now = datetime.now(tz=UTC)
            record = self._write(ProjectModel(name=""), created_at=now, updated_at=now)
        logger.info("materialized the reserved unassigned project")
        return record

    def _read(self, path: Path) -> ProjectRecord:
        """Every read of a project file passes through here, so a read takes the lock
        here and no caller can forget it; one already holding it re-enters.

        A file it cannot read is `CorruptRecordError`, naming the path, because the git
        adapter answers that for the same file (`_git._migrate_project_file`) and a
        record kind's two backends must not disagree about it. Wider than the network
        record's rule, where a body the model refuses stays a `ValidationError` and
        only a parse failure is corrupt: here a JSON syntax error, a malformed envelope
        and a value the model refuses are all folded into `CorruptRecordError`
        deliberately, since no caller needs to tell them apart. `OSError` joins them:
        the pre-envelope path reads the file's mtime, so a file that cannot be opened
        or stat'd reaches a caller as an unreadable record rather than as a 500.
        """
        with record_lock(path):
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if not (isinstance(raw, dict) and "project" in raw):
                    # Written before projects carried stamps. The file's own mtime is
                    # the only evidence of when it was touched, and is not corrupt for
                    # being imprecise; the next update rewrites it into an envelope.
                    stamped = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
                    return ProjectRecord(
                        project=ProjectModel.model_validate(raw),
                        created_at=stamped,
                        updated_at=stamped,
                    )
                return ProjectRecord(
                    project=ProjectModel.model_validate(raw["project"]),
                    created_at=datetime.fromisoformat(raw["created_at"]),
                    updated_at=datetime.fromisoformat(raw["updated_at"]),
                )
            except (ValidationError, ValueError, KeyError, TypeError, OSError) as exc:
                log_and_raise(logger, CorruptRecordError(path), exc)

    def delete(self, name: str) -> None:
        if name == "":
            log_and_raise(logger, ReservedProjectError(name))
        # JsonNetworkWarehouse.add and GitJSONNetworkWarehouse.add also nest a network
        # record lock inside a project's, reached through _insert. Anything that nests
        # the two must take the project lock first — with two sites taking the same
        # pair, that ordering is what stops them deadlocking against each other.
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

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = require_existing_project(self.exists, project, log=logger)
        return self._networks.list(name)

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = require_existing_project(self.exists, project, log=logger)
        return self._networks.list_records(name)

    def list(self) -> list[ProjectRecord]:
        # The reserved project exists by definition but is only written on first read,
        # so a listing that skipped it would disagree with exists("") and with the
        # route that serves it.
        self.get("")
        records = [self._read(file) for file in project_records(self._root)]
        sorted_records = sorted(records, key=lambda record: record.project.name)
        logger.debug("listed projects: %d found", len(sorted_records))
        return sorted_records
