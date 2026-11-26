"""One ``<root>/projects/<project-segment>/workflows/<name-segment>/`` per workflow,
holding ``workflow.json`` with every version, ``workflow.py`` with the current version's
module, and ``code/<hash>.py`` for each distinct module. A version record is a title, a
time and a hash, so the whole history fits in the document and ``NON_VERSIONED`` keeps it
too.

The code sits here, and not in the object store, so a copy of a project directory carries
the workflows in it.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from tz_ps_models import (
    StorableText,
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
    hash_workflow_code,
    validate_storable_text,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_code_path,
    build_workflow_record_path,
    build_workflow_version_code_path,
    list_workflow_record_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
    write_atomically_under_a_held_lock,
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

    project: StorableText
    name: StorableText
    created_at: datetime
    versions: Annotated[tuple[WorkflowVersionInfo, ...], Field(min_length=1)]
    """At least one: a document with none would raise an IndexError from ``current``
    rather than reading as the corrupt record it is."""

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
"""Whether a project record is there."""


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
            self._validate_no_stored_history(workflow.key)
            now = datetime.now(UTC)
            version = _build_version(workflow, number=1, created_at=now, copied_from=copied_from)
            document = StoredWorkflowDocument(
                project=workflow.key.project,
                name=workflow.key.name,
                created_at=now,
                versions=(version,),
            )
            self._write(document, workflow.code)
            return document.build_record(version)

    def save(self, workflow: WorkflowSave, *, expected_version_id: VersionId) -> WorkflowRecord:
        with self._get_lock(workflow.key):
            document = self._read(workflow.key)
            self._validate_current(document, expected_version_id)
            version = _build_version(
                workflow,
                number=document.current.version_number + 1,
                created_at=datetime.now(UTC),
                parent_version_id=document.current.version_id,
            )
            return self._append(document, version, workflow.code)

    def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        with self._get_lock(key):
            document = self._read(key)
            return document.build_record(self._get_version(document, version_id))

    def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> str:
        with self._get_lock(key):
            document = self._read(key)
            return self._read_version_code(key, self._get_version(document, version_id).code_hash)

    def exists(self, key: WorkflowKey) -> bool:
        with record_lock_if_present(self._build_path(key)) as present:
            return present

    def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        records = []
        for path in list_workflow_record_paths(self._root, project):
            with record_lock(path):
                if not path.exists():
                    continue
                document = self._load_document(path)
            records.append(document.build_record(document.current))
        # By key, not by path: a stored path holds the encoded, lower-cased segments, so
        # "Z" and "a" would come back the wrong way round.
        return tuple(sorted(records, key=lambda record: record.key))

    def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        with self._get_lock(key):
            return self._read(key).versions

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        with self._get_lock(key):
            document = self._read(key)
            restored = self._get_version(document, version_id)
            # The one stored-text check, on the caller's title. It runs after the
            # version lookup so an absent version still reports itself first, and
            # before the current-version guard, as the rename orders the same two.
            if title is not None:
                validate_storable_text(title)
            self._validate_current(document, expected_version_id)
            if restored.version_id == document.current.version_id:
                return document.build_record(document.current)
            code = self._read_version_code(key, restored.code_hash)
            version = WorkflowVersionInfo(
                version_id=_build_version_id(),
                version_number=document.current.version_number + 1,
                title=restored.title if title is None else title,
                description=restored.description,
                created_at=datetime.now(UTC),
                code_hash=restored.code_hash,
                parent_version_id=document.current.version_id,
                restored_from=restored.version_id,
            )
            return self._append(document, version, code)

    def _append(
        self, document: StoredWorkflowDocument, version: WorkflowVersionInfo, code: str
    ) -> WorkflowRecord:
        written = document.model_copy(update={"versions": (*document.versions, version)})
        self._write(written, code)
        return written.build_record(version)

    def _write(self, document: StoredWorkflowDocument, code: str) -> None:
        """The code goes first. The document is what every read answers, so the other
        order would leave a readable version naming a module that is absent.

        A write of the document that fails puts ``workflow.py`` back, because the file
        beside the document holds the current version's module and the document still
        names the version before this one.
        """
        path = build_workflow_code_path(self._root, document.key.project, document.key.name)
        held = path.read_bytes() if path.exists() else None
        self._write_code(document.key, code)
        try:
            self._write_document(document)
        except Exception:
            _write_previous_code(path, held)
            raise

    def _write_code(self, key: WorkflowKey, code: str) -> None:
        """A version's own module, then the current one beside the document. The hash
        names the first, so a version holding the text of an earlier one writes equal
        bytes over it."""
        root = self._root
        code_hash = hash_workflow_code(code)
        write_atomically_under_a_held_lock(
            build_workflow_version_code_path(root, key.project, key.name, code_hash), code
        )
        write_atomically_under_a_held_lock(
            build_workflow_code_path(root, key.project, key.name), code
        )

    def _read_version_code(self, key: WorkflowKey, code_hash: str) -> str:
        path = build_workflow_version_code_path(self._root, key.project, key.name, code_hash)
        try:
            # Not read_text: it turns a stored CRLF into LF, and the text would then hash
            # to another value than the one the save wrote.
            code = path.read_bytes().decode("utf-8")
        except (OSError, UnicodeDecodeError) as error:
            raise_logged(logger, CorruptRecordError(path), error)
        # The hash is the version's code identity, so text that does not hash back is not
        # this version's code.
        if hash_workflow_code(code) != code_hash:
            raise_logged(logger, CorruptRecordError(path))
        return code

    def _validate_no_stored_history(self, key: WorkflowKey) -> None:
        """A document is the whole history here, so there is nothing to check. The git
        adapter overrides this, where a ref can outlive its document."""
        del key

    def _write_document(self, document: StoredWorkflowDocument) -> None:
        """The git adapter overrides this to commit the document as well as writing it."""
        _write(self._build_path(document.key), document)

    def _get_version(
        self, document: StoredWorkflowDocument, version_id: VersionId
    ) -> WorkflowVersionInfo:
        version = document.find_version(version_id)
        if version is None:
            raise_logged(logger, VersionNotFoundError(document.key, version_id))
        return version

    def _validate_project(self, project: str) -> None:
        if not self._project_exists(project):
            raise_logged(logger, ProjectNotFoundError(project))

    def _validate_current(self, document: StoredWorkflowDocument, expected: VersionId) -> None:
        current = document.current.version_id
        if expected != current:
            raise_logged(logger, WorkflowChangedError(document.key, expected, current))

    @contextmanager
    def _get_lock(self, key: WorkflowKey) -> Iterator[None]:
        """The record's lock, or nothing at all when the key was never stored.

        ``record_lock`` creates the lock file and its parent directory, so holding it for
        a key nobody stored leaves a directory, a lock file and a permanent cache entry
        behind for every name a caller asks about.
        """
        with record_lock_if_present(self._build_path(key)) as present:
            if not present:
                raise_logged(logger, WorkflowNotFoundError(key))
            yield

    def _read(self, key: WorkflowKey) -> StoredWorkflowDocument:
        path = self._build_path(key)
        if not path.exists():
            raise_logged(logger, WorkflowNotFoundError(key))
        return self._load_document(path)

    def _load_document(self, path: Path) -> StoredWorkflowDocument:
        """Every write builds its path from the document's own project and name, so a
        document stored under another key's path would send a save to that other
        workflow."""
        try:
            document = StoredWorkflowDocument.model_validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, json.JSONDecodeError, UnicodeDecodeError) as error:
            raise_logged(logger, CorruptRecordError(path), error)
        if self._build_path(document.key) != path:
            raise_logged(logger, CorruptRecordError(path))
        return document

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


def _write_previous_code(path: Path, held: bytes | None) -> None:
    """``held`` is None for a first version, whose module no document names once the write
    fails."""
    if held is None:
        path.unlink(missing_ok=True)
        return
    write_atomically_under_a_held_lock(path, held.decode("utf-8"))


def _write(path: Path, document: StoredWorkflowDocument) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(path, document.model_dump_json())
