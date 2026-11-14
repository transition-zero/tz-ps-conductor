"""One ``<root>/projects/<project-segment>/workflows/<name-segment>/workflow.json`` per
workflow, holding every version. A version record is a title, a time and a hash, so the
whole history fits in the document and ``NON_VERSIONED`` keeps it too.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, ConfigDict, ValidationError
from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_record_path,
    list_workflow_record_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    ProjectNotFoundError,
    VersionNotFoundError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
)
from tz_ps_datawarehouse.workflow_warehouse import WorkflowWarehouse

logger = logging.getLogger(__name__)


class StoredWorkflowDocument(BaseModel):
    """The whole record: its identity, when it was first written, and every version in
    the order they were written. The last version is the current one, because the history
    is one straight line."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    name: str
    created_at: datetime
    versions: tuple[WorkflowVersionInfo, ...]

    @property
    def key(self) -> WorkflowKey:
        return WorkflowKey(self.project, self.name)

    @property
    def current(self) -> WorkflowVersionInfo:
        return self.versions[-1]

    def find_version(self, version_id: VersionId) -> WorkflowVersionInfo | None:
        if version_id == VersionId.LATEST:
            return self.current
        return next((held for held in self.versions if held.version_id == version_id), None)

    def build_record(self, version: WorkflowVersionInfo) -> WorkflowRecord:
        return WorkflowRecord(
            key=self.key,
            created_at=self.created_at,
            version=version,
            version_count=len(self.versions),
        )


ProjectExists = Callable[[str], bool]
"""Whether a project record is there. A callable rather than the project warehouse itself,
so this adapter does not reach through one collaborator to another."""


class JsonWorkflowWarehouse(WorkflowWarehouse):
    def __init__(self, root: Path, project_exists: ProjectExists) -> None:
        self._root = root
        self._project_exists = project_exists

    def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        self._validate_project(workflow.key.project)
        path = self._build_path(workflow.key)
        with record_lock(path):
            if path.exists():
                raise_logged(logger, WorkflowAlreadyExistsError(workflow.key))
            now = _now()
            version = _build_version(workflow, number=1, created_at=now, copied_from=copied_from)
            document = StoredWorkflowDocument(
                project=workflow.key.project,
                name=workflow.key.name,
                created_at=now,
                versions=(version,),
            )
            self._write_document(document)
            return document.build_record(version)

    def save(self, workflow: WorkflowSave, *, expected_version_id: VersionId) -> WorkflowRecord:
        with record_lock(self._build_path(workflow.key)):
            document = self._read(workflow.key)
            self._validate_current(document, expected_version_id)
            version = _build_version(
                workflow,
                number=document.current.version_number + 1,
                created_at=_now(),
                parent_version_id=document.current.version_id,
            )
            return self._append(document, version)

    def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        with record_lock(self._build_path(key)):
            document = self._read(key)
            version = document.find_version(version_id)
            if version is None:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            return document.build_record(version)

    def exists(self, key: WorkflowKey) -> bool:
        with record_lock_if_present(self._build_path(key)) as present:
            return present

    def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        records = []
        for path in list_workflow_record_paths(self._root, project):
            with record_lock(path):
                if not path.exists():
                    continue
                document = _parse(path)
            records.append(document.build_record(document.current))
        # By key, not by path: a stored path holds the encoded, lower-cased segments, so
        # "Z" and "a" would come back the wrong way round.
        return tuple(sorted(records, key=lambda record: record.key))

    def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        with record_lock(self._build_path(key)):
            return self._read(key).versions

    def delete(self, key: WorkflowKey) -> None:
        path = self._build_path(key)
        with record_lock(path):
            if not path.exists():
                raise_logged(logger, WorkflowNotFoundError(key))
            self._delete_record(key, path)

    def _delete_record(self, key: WorkflowKey, path: Path) -> None:
        """The git adapter overrides this to delete the ref as well as the file."""
        path.unlink()

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        with record_lock(self._build_path(key)):
            document = self._read(key)
            restored = document.find_version(version_id)
            if restored is None:
                raise_logged(logger, VersionNotFoundError(key, version_id))
            self._validate_current(document, expected_version_id)
            if restored.version_id == document.current.version_id:
                return document.build_record(document.current)
            version = WorkflowVersionInfo(
                version_id=_build_version_id(),
                version_number=document.current.version_number + 1,
                title=restored.title if title is None else title,
                description=restored.description,
                created_at=_now(),
                code_hash=restored.code_hash,
                parent_version_id=document.current.version_id,
                restored_from=restored.version_id,
            )
            return self._append(document, version)

    def _append(
        self, document: StoredWorkflowDocument, version: WorkflowVersionInfo
    ) -> WorkflowRecord:
        written = document.model_copy(update={"versions": (*document.versions, version)})
        self._write_document(written)
        return written.build_record(version)

    def _write_document(self, document: StoredWorkflowDocument) -> None:
        """The git adapter overrides this to commit the document as well as writing it."""
        _write(self._build_path(document.key), document)

    def _validate_project(self, project: str) -> None:
        if not self._project_exists(project):
            raise_logged(logger, ProjectNotFoundError(project))

    def _validate_current(self, document: StoredWorkflowDocument, expected: VersionId) -> None:
        current = document.current.version_id
        if expected != current:
            raise_logged(logger, WorkflowChangedError(document.key, expected, current))

    def _read(self, key: WorkflowKey) -> StoredWorkflowDocument:
        path = self._build_path(key)
        if not path.exists():
            raise_logged(logger, WorkflowNotFoundError(key))
        return _parse(path)

    def move_to_project(self, key: WorkflowKey, new_project: str) -> None:
        """Move one workflow's record to ``new_project``, rewriting the project in it.

        The project warehouse's rename calls this under both project locks, as it moves a
        network. Not on the port: a caller outside that rename has no business moving one.
        """
        old_path = self._build_path(key)
        with record_lock(old_path):
            document = _parse(old_path)
            moved = document.model_copy(update={"project": new_project})
            self._write_document(moved)
            self._delete_record(key, old_path)

    def _build_path(self, key: WorkflowKey) -> Path:
        return build_workflow_record_path(self._root, key.project, key.name)


def _build_version(
    workflow: WorkflowSave,
    *,
    number: int,
    created_at: datetime,
    parent_version_id: VersionId | None = None,
    copied_from: WorkflowCopiedFrom | None = None,
) -> WorkflowVersionInfo:
    return WorkflowVersionInfo(
        version_id=_build_version_id(),
        version_number=number,
        title=workflow.title,
        description=workflow.description,
        created_at=created_at,
        code_hash=workflow.code_hash,
        parent_version_id=parent_version_id,
        copied_from=copied_from,
    )


def _build_version_id() -> VersionId:
    return VersionId(uuid.uuid4().hex)


def _now() -> datetime:
    return datetime.now(UTC)


def _write(path: Path, document: StoredWorkflowDocument) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(path, document.model_dump_json())


def _parse(path: Path) -> StoredWorkflowDocument:
    try:
        return StoredWorkflowDocument.model_validate_json(path.read_text(encoding="utf-8"))
    except (ValidationError, json.JSONDecodeError) as error:
        raise_logged(logger, CorruptRecordError(path), error)
