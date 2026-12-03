"""One ``<root>/projects/<project-segment>/project.json`` per project. Shares ``root``
with the JsonNetworkWarehouse passed in, whose networks sit under the project's directory.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator, Sequence
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError
from tz_ps_models import (
    NetworkRecord,
    ProjectAlias,
    ProjectModel,
    ProjectRecord,
    WorkflowRecord,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally, StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _json_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_rename import RenameIntent
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_project_record_path,
    discard_orphaned_dashboards,
    list_project_record_paths,
    list_workflow_record_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_networks import (
    get_existing_project_name,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    ProjectWarehouse,
    find_renamed_project,
    validate_renameable,
)

if TYPE_CHECKING:
    # At runtime the network adapter imports this module, to finish a pending rename.
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
        JsonNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
        JsonWorkflowWarehouse,
    )

logger = logging.getLogger(__name__)


class JsonProjectWarehouse(ProjectWarehouse):
    def __init__(
        self,
        root: Path,
        networks: JsonNetworkWarehouse,
        workflows: JsonWorkflowWarehouse | None = None,
    ) -> None:
        """``workflows`` defaults to one over the same root, whose roll-forward of a
        stopped project rename does nothing and whose project check reads the JSON record.

        That default is wrong for a git root, where a move of a document must move its ref
        with it, so every shipped composition passes the adapter it built. A test that
        writes no workflow can take the default.
        """
        self._root = root
        self._networks = networks
        self._workflows = workflows or _build_workflows(root)
        self._finish_every_pending_rename()

    def _finish_every_pending_rename(self, *names: str) -> None:
        """Only those naming one of ``names`` on either side, when given. A write naming a
        project calls this first: another process may have stopped mid-rename, and a later
        roll-forward would move records over what the write left."""
        for listed in _json_rename.list_intents(self._root):
            if names and listed.old not in names and listed.new not in names:
                continue
            with _json_rename.hold_both_projects(self._root, listed.old, listed.new):
                intent = _json_rename.find_intent(self._root, listed.old)
                if intent is None:
                    continue
                self._finish_rename(intent)
            logger.warning("finished the rename of project %r to %r", intent.old, intent.new)

    def rename(self, old: str, new_name: str, *, description: str | None = None) -> ProjectRecord:
        # After the pending renames, which can create `old`; before any lock, whose file
        # would create an absent project's directory.
        self._finish_every_pending_rename(old, new_name)
        self._networks.rename_every_pending_network(old)
        if not self.exists(old):
            raise_logged(logger, ProjectNotFoundError(old))
        validate_renameable(logger, old, new_name, description)
        if old == new_name:
            current = self.get(old)
            if description is None or description == current.project.description:
                return current
            return self.update(ProjectModel(name=old, description=description))
        while (
            stored := self._start_unless_a_rename_is_pending(old, new_name, description)
        ) is None:
            self._finish_every_pending_rename(old, new_name)
        logger.info("renamed project %r to %r", old, new_name)
        return stored.build_record(self._read_tally(new_name))

    def _start_unless_a_rename_is_pending(
        self, old: str, new_name: str, description: str | None
    ) -> StoredProject | None:
        """None, having written nothing, for a rename naming either project stopped since
        the caller finished the pending ones.

        Started over such a rename, this one would move its records onto the ones that
        rename left behind, and the destination's own project record is not yet there to
        refuse it. Finishing it takes both projects' locks, so the caller does that
        outside this one, as ``delete`` does.
        """
        with _json_rename.hold_both_projects(self._root, old, new_name):
            if self._is_a_rename_pending_naming(old, new_name):
                return None
            if not self._build_record_path(old).exists():
                raise_logged(logger, ProjectNotFoundError(old))
            if self._build_record_path(new_name).exists():
                raise_logged(logger, ProjectAlreadyExistsError(new_name))
            return self._start_rename(old, new_name, description)

    def _start_rename(self, old: str, new_name: str, description: str | None) -> StoredProject:
        """Call under ``hold_both_projects``. ``renamed_at`` is taken under every network
        lock, since a read takes its network's lock, so no run reads the old name after it."""
        with _json_rename.hold_every_network_and_the_aliases(self._root, old) as paths:
            payloads = _json_rename.read_network_payloads(paths)
            held = self._workflows.read_every_record_to_move(old)
            intent = RenameIntent(
                old=old, new=new_name, renamed_at=datetime.now(UTC), description=description
            )
            discard_orphaned_dashboards(self._root, new_name)
            _json_rename.write_intent(self._root, intent)
            return self._move_every_record(intent, paths, payloads, held)

    def _finish_rename(self, intent: RenameIntent) -> StoredProject:
        """Call under ``hold_both_projects``."""
        with _json_rename.hold_every_network_and_the_aliases(self._root, intent.old) as paths:
            payloads = _json_rename.read_network_payloads(paths)
            held = self._workflows.read_every_record_to_move(intent.old)
            return self._move_every_record(intent, paths, payloads, held)

    def _move_every_record(
        self,
        intent: RenameIntent,
        paths: list[Path],
        payloads: list[dict[str, Any]],
        workflows: Sequence[WorkflowRecord],
    ) -> StoredProject:
        for path, payload in zip(paths, payloads, strict=True):
            _json_rename.move_network(self._root, path, payload, intent.new)
        for record in workflows:
            self._workflows.update_project(record.key, intent.new)
        stored = self._move_project_record(intent)
        _json_rename.add_alias(self._root, intent)
        _json_rename.clear_intent(self._root, intent)
        return stored

    def _move_project_record(self, intent: RenameIntent) -> StoredProject:
        old_path = self._build_record_path(intent.old)
        if not old_path.exists():
            return self._read(self._build_record_path(intent.new))
        existing = self._read(old_path)
        description = (
            existing.project.description if intent.description is None else intent.description
        )
        moved = self._write_record(
            ProjectModel(name=intent.new, description=description),
            created_at=existing.created_at,
            updated_at=intent.renamed_at,
        )
        old_path.unlink()
        return moved

    def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        return find_renamed_project(_json_rename.read_aliases(self._root), name, as_of=as_of)

    def list_aliases(self) -> list[ProjectAlias]:
        return _json_rename.read_aliases(self._root)

    def _read_tally(self, name: str) -> ProjectTally | None:
        return self._networks.read_project_tallies(name).get(name)

    def _build_record_path(self, name: str) -> Path:
        return build_project_record_path(self._root, name)

    def create(self, project: ProjectModel) -> ProjectRecord:
        self._finish_every_pending_rename(project.name)
        while (stored := self._create_unless_a_rename_is_pending(project)) is None:
            self._finish_every_pending_rename(project.name)
        logger.info("created project %r", project.name)
        return stored.build_record(None)

    def _create_unless_a_rename_is_pending(self, project: ProjectModel) -> StoredProject | None:
        """None, having written nothing, for a rename naming ``project`` stopped since the
        caller finished the pending ones: its roll-forward would take the new record for
        its source. Finishing it takes the project's lock, so the caller does that outside
        this one."""
        path = self._build_record_path(project.name)
        # Held across the check and the write, or two concurrent creates both pass it.
        with record_lock(path):
            if self._is_a_rename_pending_naming(project.name):
                return None
            if path.exists():
                raise_logged(logger, ProjectAlreadyExistsError(project.name))
            now = datetime.now(UTC)
            return self._write_record(project, created_at=now, updated_at=now)

    def _is_a_rename_pending_naming(self, *names: str) -> bool:
        # Only an intent the finish can find, or a misfiled one would loop forever.
        return any(
            (intent.old in names or intent.new in names)
            and _json_rename.find_intent(self._root, intent.old) is not None
            for intent in _json_rename.list_intents(self._root)
        )

    @contextmanager
    def _hold_existing_record(self, name: str) -> Iterator[Path]:
        """The project's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.
        """
        path = self._build_record_path(name)
        with record_lock_if_present(path) as found:
            if not found:
                raise_logged(logger, ProjectNotFoundError(name))
            yield path

    def update(self, project: ProjectModel) -> ProjectRecord:
        self._finish_every_pending_rename(project.name)
        with self._hold_existing_record(project.name) as path:
            existing = self._read(path)
            stored = self._write_record(
                project, created_at=existing.created_at, updated_at=datetime.now(UTC)
            )
        logger.info("updated project %r", project.name)
        return stored.build_record(self._read_tally(project.name))

    def _write_record(
        self, project: ProjectModel, *, created_at: datetime, updated_at: datetime
    ) -> StoredProject:
        payload = {
            "created_at": created_at.isoformat(),
            "updated_at": updated_at.isoformat(),
            "project": project.model_dump(mode="json"),
        }
        write_atomically(
            self._build_record_path(project.name), json.dumps(payload, indent=2) + "\n"
        )
        return StoredProject(project=project, created_at=created_at, updated_at=updated_at)

    def get(self, name: str) -> ProjectRecord:
        path = self._build_record_path(name)
        with record_lock_if_present(path) as found:
            if not found:
                raise_logged(logger, ProjectNotFoundError(name))
            logger.debug("read project %r", name)
            return self._read(path).build_record(self._read_tally(name))

    def _read(self, path: Path) -> StoredProject:
        """Every read of a project file passes through here, so a read takes the lock
        here and no caller can forget it; one already holding it re-enters.

        A file it cannot read is `CorruptRecordError`, naming the path, because the git
        adapter answers that for the same file (`_git._migrate_project_file`) and a
        record kind's two backends must not disagree about it. A JSON syntax error, a
        malformed envelope and a refused field are one failure here, as they are for a
        network record, since no caller needs to tell them apart.
        `OSError` joins them because a file that cannot be opened, or whose mtime cannot
        be read, is as unreadable as one that does not parse.

        A document with no ``project`` key predates the envelope, and its two stamps are
        both the file's mtime; the next ``update`` rewrites it into an envelope.
        """
        with record_lock(path):
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if not (isinstance(raw, dict) and "project" in raw):
                    stamped = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
                    return StoredProject(
                        project=ProjectModel.model_validate(raw),
                        created_at=stamped,
                        updated_at=stamped,
                    )
                return StoredProject.model_validate(raw)
            except (ValidationError, ValueError, KeyError, TypeError, OSError) as unreadable:
                raise_logged(logger, CorruptRecordError(path), unreadable)

    def delete(self, name: str, *, cascade: bool = False) -> None:
        self._finish_every_pending_rename(name)
        while not self._delete_unless_a_rename_is_pending(name, cascade=cascade):
            self._finish_every_pending_rename(name)
        logger.info("deleted project %r", name)

    def _delete_unless_a_rename_is_pending(self, name: str, *, cascade: bool) -> bool:
        """False, having deleted nothing, for a rename naming ``name`` stopped since the
        caller finished the pending ones. Finishing it takes both projects' locks, so the
        caller does that outside this one."""
        # The project lock before any network lock, as both adapters' add and rename take
        # them, or they deadlock.
        with self._hold_existing_record(name) as path:
            if self._is_a_rename_pending_naming(name):
                return False
            remaining = self._networks.list(name)
            if remaining and not cascade:
                raise_logged(logger, ProjectHasNetworksError(name, len(remaining)))
            # By path, not by record: one corrupt document would otherwise make its
            # project impossible to delete, with or without a cascade.
            held = list_workflow_record_paths(self._root, name)
            if held and not cascade:
                raise_logged(logger, ProjectHasWorkflowsError(name, len(held)))
            for key in remaining:
                # A network delete takes no project lock, so one can go after the listing.
                with suppress(NetworkNotFoundError):
                    self._networks.delete(key)
            self._workflows.delete_every_record_in_a_cascade(name)
            path.unlink()
        return True

    def exists(self, name: str) -> bool:
        with record_lock_if_present(self._build_record_path(name)) as found:
            logger.debug("exists check for project %r: %s", name, found)
            return found

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = get_existing_project_name(self.exists, project, log=logger)
        return self._networks.read_records_in_project(name)

    def list(self) -> list[ProjectRecord]:
        stored = [self._read(file) for file in list_project_record_paths(self._root)]
        sorted_stored = sorted(stored, key=lambda project: project.project.name)
        tallies = self._networks.read_project_tallies()
        sorted_records = [
            project.build_record(tallies.get(project.project.name)) for project in sorted_stored
        ]
        logger.debug("listed projects: %d found", len(sorted_records))
        return sorted_records


def _build_workflows(root: Path) -> JsonWorkflowWarehouse:
    """The import is inside the call because the workflow adapter imports this package."""
    from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
        has_json_project,
    )
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
        JsonWorkflowWarehouse as Built,
    )

    # The finisher is a no-op: this warehouse is built for a roll-forward, so a write of
    # its own that finished the renames again would recurse.
    return Built(root, partial(has_json_project, root), lambda project: None)
