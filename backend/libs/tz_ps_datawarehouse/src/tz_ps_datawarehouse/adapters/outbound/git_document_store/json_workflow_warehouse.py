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
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from shutil import rmtree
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
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _json_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    WORKFLOW_CODE_DIRECTORY,
    WORKFLOW_CODE_FILE,
    build_workflow_code_path,
    build_workflow_record_path,
    build_workflow_version_code_path,
    list_workflow_record_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
    write_atomically_under_a_held_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import project_lock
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

RenameEveryPendingProject = Callable[[str], None]
"""Finish every stopped project rename naming the project, as the network adapter's method
of this name does. A write that skipped it could append a version to the source document
of a half-finished move, which the roll-forward then deletes."""


class JsonWorkflowWarehouse(WorkflowWarehouse):
    def __init__(
        self,
        root: Path,
        project_exists: ProjectExists,
        rename_every_pending_project: RenameEveryPendingProject,
    ) -> None:
        self._root = root
        self._project_exists = project_exists
        self._rename_every_pending_project = rename_every_pending_project

    def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        self._rename_every_pending_project(workflow.key.project)
        # The project lock across the check and the write, as the network adapter's add
        # takes it. A cascade project delete holds that lock for its whole listing, so an
        # add under the record lock alone could land after the project record was removed.
        with project_lock(self._root, workflow.key.project):
            self._validate_project(workflow.key.project)
            self._validate_no_rename_pending_from(workflow.key.project)
            path = self._build_path(workflow.key)
            with record_lock(path):
                if path.exists():
                    raise_logged(logger, WorkflowAlreadyExistsError(workflow.key))
                self._validate_no_stored_history(workflow.key)
                now = datetime.now(UTC)
                version = _build_version(
                    workflow, number=1, created_at=now, copied_from=copied_from
                )
                document = StoredWorkflowDocument(
                    project=workflow.key.project,
                    name=workflow.key.name,
                    created_at=now,
                    versions=(version,),
                )
                self._write(document, workflow.code)
                return document.build_record(version)

    def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord:
        if moved_from is not None and moved_from != workflow.key.name:
            return self._save_under_another_name(
                workflow, WorkflowKey(workflow.key.project, moved_from), expected_version_id
            )
        with self._get_lock_with_no_pending_rename(workflow.key):
            document = self._read(workflow.key)
            self._validate_current(document, expected_version_id)
            return self._append(document, self._build_next(document, workflow), workflow.code)

    def _save_under_another_name(
        self, workflow: WorkflowSave, source: WorkflowKey, expected_version_id: VersionId
    ) -> WorkflowRecord:
        """The move and the new version in one document write, under the locks of both
        names, so neither can happen without the other."""
        self._rename_every_pending_project(source.project)
        # The project lock for the same reason rename takes it: a cascade project delete
        # that listed the old name would otherwise leave the moved workflow behind.
        with project_lock(self._root, source.project):
            if not self.exists(source) or self._is_a_rename_pending_from(source.project):
                raise_logged(logger, WorkflowNotFoundError(source))
            validate_storable_text(workflow.key.name)
            return self._save_held_under_another_name(workflow, source, expected_version_id)

    def _save_held_under_another_name(
        self, workflow: WorkflowSave, source: WorkflowKey, expected_version_id: VersionId
    ) -> WorkflowRecord:
        with _build_rename_lock(self._build_path(source), self._build_path(workflow.key)):
            document = self._read(source)
            if self._build_path(workflow.key).exists():
                raise_logged(logger, WorkflowAlreadyExistsError(workflow.key))
            self._validate_current(document, expected_version_id)
            version = self._build_next(document, workflow)
            # Under the source, because the move copies every module the document names
            # from there. The source document names no version holding it, and the move
            # takes the whole directory, so a move that fails leaves nothing a read reaches.
            self._write_version_code(source, workflow.code)
            return self._rename_the_record(
                source,
                workflow.key,
                document.model_copy(update={"versions": (*document.versions, version)}),
                moved_version_count=len(document.versions),
            )

    def _build_next(
        self, document: StoredWorkflowDocument, workflow: WorkflowSave
    ) -> WorkflowVersionInfo:
        return _build_version(
            workflow,
            number=document.current.version_number + 1,
            created_at=datetime.now(UTC),
            parent_version_id=document.current.version_id,
        )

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

    def delete(self, key: WorkflowKey) -> None:
        self._rename_every_pending_project(key.project)
        # The project lock before the record lock, the order this package's CLAUDE.md
        # sets: a project rename reads this record and then writes its intent, and a
        # delete between the two leaves the rename with no document to move.
        with project_lock(self._root, key.project):
            if self._is_a_rename_pending_from(key.project):
                raise_logged(logger, WorkflowNotFoundError(key))
            path = self._build_path(key)
            with record_lock(path):
                if not path.exists():
                    raise_logged(logger, WorkflowNotFoundError(key))
                self._delete_record(path)

    def delete_every_record_in_a_cascade(self, project: str) -> None:
        """Every record of the project, by path, with no roll-forward of a stopped project
        rename and no refusal for a record another writer removed first.

        The paths carry everything a delete needs, so one corrupt ``workflow.json`` cannot
        make its project impossible to delete. A project cascade calls this while it holds
        the project lock and every network lock. The roll-forward takes the project locks
        of both names, so running it here could take one out of order and deadlock against
        a finisher that holds it.
        """
        for path in list_workflow_record_paths(self._root, project):
            with record_lock(path):
                if path.exists():
                    self._delete_record(path)

    def _delete_record(self, path: Path) -> None:
        """The document and the code, which this workflow's directory holds alone.

        The directory and its lock file stay: a caller holds that lock across this call.
        The git adapter overrides this to delete the ref as well.
        """
        path.unlink()
        (path.parent / WORKFLOW_CODE_FILE).unlink(missing_ok=True)
        rmtree(path.parent / WORKFLOW_CODE_DIRECTORY, ignore_errors=True)

    def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord:
        self._rename_every_pending_project(key.project)
        # The project lock for the same reason add takes it: a cascade project delete that
        # listed the old name would otherwise leave the renamed workflow behind.
        with project_lock(self._root, key.project):
            # The absent key before the new name, as the port says, and a pending rename of
            # the project reads as absent: the roll-forward deletes the source record this
            # move would write, as it deletes a save's version.
            if not self.exists(key) or self._is_a_rename_pending_from(key.project):
                raise_logged(logger, WorkflowNotFoundError(key))
            validate_storable_text(new_name)
            if new_name == key.name:
                with self._get_lock(key):
                    document = self._read(key)
                    self._validate_current(document, expected_version_id)
                    return document.build_record(document.current)
            return self._rename_held(key, WorkflowKey(key.project, new_name), expected_version_id)

    def _rename_held(
        self, key: WorkflowKey, moved: WorkflowKey, expected_version_id: VersionId
    ) -> WorkflowRecord:
        old_path, new_path = self._build_path(key), self._build_path(moved)
        with _build_rename_lock(old_path, new_path):
            document = self._read(key)
            if new_path.exists():
                raise_logged(logger, WorkflowAlreadyExistsError(moved))
            self._validate_current(document, expected_version_id)
            return self._rename_the_record(
                key, moved, document, moved_version_count=len(document.versions)
            )

    def _rename_the_record(
        self,
        key: WorkflowKey,
        moved: WorkflowKey,
        document: StoredWorkflowDocument,
        *,
        moved_version_count: int,
    ) -> WorkflowRecord:
        """Call under ``_build_rename_lock``.

        The write goes before the delete: the other order loses the workflow when a stop
        falls between them. A delete of the source that fails leaves one readable record
        under one name, rather than the record readable under both names, where a retry
        would meet ``WorkflowAlreadyExistsError`` rather than finish the move.
        """
        written = document.model_copy(update={"name": moved.name})
        self._copy_code(key, moved, written)
        self._write_moved_document(written, moved_from=key, moved_version_count=moved_version_count)
        try:
            self._delete_record(self._build_path(key))
        except Exception as failed:
            self._delete_the_destination_unless_the_source_is_gone(key, moved, failed)
        return written.build_record(written.current)

    def _delete_the_destination_unless_the_source_is_gone(
        self, key: WorkflowKey, moved: WorkflowKey, failed: Exception
    ) -> None:
        """One readable record under one name, whichever name the failed delete left.

        ``_delete_record`` removes the document before the code, so a source document that
        is gone means the move is complete and only stray code files are left. A source
        document that is still there means the move did not happen, so the destination goes
        back and the caller sees the failure. On the git adapter that source can have lost
        its ref, because the ref goes first; its document still answers every read.
        """
        if not self._build_path(key).exists():
            logger.warning("the rename of %s left its code files behind", key, exc_info=failed)
            return
        self._delete_the_destination(moved, failed)
        raise failed

    def _delete_the_destination(self, moved: WorkflowKey, failed: Exception) -> None:
        """A delete that fails raises, chained to the delete of the source that led here:
        the record is then readable under both names, which a person has to settle."""
        try:
            self._delete_record(self._build_path(moved))
        except Exception as unrecovered:
            raise unrecovered from failed

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        with self._get_lock_with_no_pending_rename(key):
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
        self._write_version_code(key, code)
        self._write_current_code(key, code)

    def _write_version_code(self, key: WorkflowKey, code: str) -> None:
        """The hash names the file, so a version holding the text of an earlier one writes
        equal bytes over it."""
        path = build_workflow_version_code_path(
            self._root, key.project, key.name, hash_workflow_code(code)
        )
        write_atomically_under_a_held_lock(path, code)

    def _write_current_code(self, key: WorkflowKey, code: str) -> None:
        write_atomically_under_a_held_lock(
            build_workflow_code_path(self._root, key.project, key.name), code
        )

    def _copy_code(
        self, key: WorkflowKey, moved: WorkflowKey, document: StoredWorkflowDocument
    ) -> None:
        """Every module the document names, under ``moved``.

        A copy, not a move: the delete that follows takes the old directory's code, and a
        stop between the two must leave the workflow readable where it still is.
        """
        for code_hash in dict.fromkeys(version.code_hash for version in document.versions):
            self._write_version_code(moved, self._read_version_code(key, code_hash))
        self._write_current_code(moved, self._read_version_code(moved, document.current.code_hash))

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

    def _write_moved_document(
        self, document: StoredWorkflowDocument, *, moved_from: WorkflowKey, moved_version_count: int
    ) -> None:
        """The document under its new name. The git adapter overrides this to continue the
        history that the old name's ref holds.

        ``moved_version_count`` is how many of the document's versions the record held when
        it moved. A save that moves the workflow writes the move and its new version in
        this one call, so the versions after that count are the save's.
        """
        del moved_from, moved_version_count
        self._write_document(document)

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

    def read_every_record_to_move(self, project: str) -> Sequence[WorkflowRecord]:
        """Every workflow of the project, with every module a move of it must copy read
        through the checked reader.

        A project rename calls this before it writes its intent, as it reads every network
        payload first. A workflow a move cannot read would otherwise stop the rename half
        way, and every later build of a warehouse on this root would raise where it tries
        to finish it, so no call could clear the intent.
        """
        records = self.list(project)
        for record in records:
            document = self._read(record.key)
            for code_hash in dict.fromkeys(version.code_hash for version in document.versions):
                self._read_version_code(record.key, code_hash)
        return records

    def _validate_no_rename_pending_from(self, project: str) -> None:
        """A stopped rename moves every record of the project, so a write under the old
        name is one the roll-forward deletes. The project is the other name already, as far
        as a write is concerned."""
        if self._is_a_rename_pending_from(project):
            raise_logged(logger, ProjectNotFoundError(project))

    def _validate_project(self, project: str) -> None:
        if not self._project_exists(project):
            raise_logged(logger, ProjectNotFoundError(project))

    def _validate_current(self, document: StoredWorkflowDocument, expected: VersionId) -> None:
        current = document.current.version_id
        if expected != current:
            raise_logged(logger, WorkflowChangedError(document.key, expected, current))

    @contextmanager
    def _get_lock_with_no_pending_rename(self, key: WorkflowKey) -> Iterator[None]:
        """The record lock, with no project rename naming the key's project pending under it.

        The roll-forward outside the lock can be overtaken. A rename that stops after it
        wrote the destination leaves both documents, and a version appended to the source
        under this lock is one the roll-forward then deletes with that source. A project
        lock is taken before a record lock, so the rename cannot be finished here, and an
        adapter built for a roll-forward has a finisher that does nothing, so the call
        cannot wait for one either. The write is refused instead, with the error a write
        to the renamed project's old name gets once the move is finished.
        """
        self._rename_every_pending_project(key.project)
        with self._get_lock(key):
            if self._is_a_rename_pending_from(key.project):
                raise_logged(logger, WorkflowNotFoundError(key))
            yield

    def _is_a_rename_pending_from(self, project: str) -> bool:
        """The source side alone. The destination document is the one the roll-forward
        keeps, so a write there is the case ``update_project`` already allows for."""
        # Only an intent the finish can find, as JsonProjectWarehouse reads it.
        return any(
            intent.old == project and _json_rename.find_intent(self._root, intent.old) is not None
            for intent in _json_rename.list_intents(self._root)
        )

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

    def update_project(self, key: WorkflowKey, new_project: str) -> None:
        """Move one workflow's record to ``new_project``, rewriting the project in it.

        The project warehouse's rename calls this under both project locks, as it moves a
        network. Not on the port: a caller outside that rename has no business moving one.
        """
        old_path = self._build_path(key)
        moved_key = WorkflowKey(new_project, key.name)
        with record_lock(old_path):
            document = self._load_document(old_path)
            moved = document.model_copy(update={"project": new_project})
            if self._build_path(moved_key).exists():
                self._validate_the_destination_is_this_record(document, moved_key)
            else:
                self._copy_code(key, moved_key, moved)
                self._write_moved_document(
                    moved, moved_from=key, moved_version_count=len(moved.versions)
                )
            self._delete_record(old_path)

    def _validate_the_destination_is_this_record(
        self, document: StoredWorkflowDocument, moved: WorkflowKey
    ) -> None:
        """A stop between the write and the delete leaves both documents, and a save can
        advance the destination before the roll-forward runs again, so a move that finds
        its own copy leaves it alone and clears the source alone.

        Another workflow's record under that name is not that case: two renames onto one
        project name, the second starting while the first was stopped, would otherwise
        delete a record whose history nothing else holds. ``created_at`` and the first
        version id tell the two apart, because a move keeps both.
        """
        held = self._load_document(self._build_path(moved))
        if (held.created_at, held.versions[0].version_id) != (
            document.created_at,
            document.versions[0].version_id,
        ):
            raise_logged(logger, WorkflowAlreadyExistsError(moved))

    def _build_path(self, key: WorkflowKey) -> Path:
        return build_workflow_record_path(self._root, key.project, key.name)


@contextmanager
def _build_rename_lock(old_path: Path, new_path: Path) -> Iterator[None]:
    """Ordered by path, so a rename each way round cannot deadlock."""
    with ExitStack() as held:
        for path in sorted({old_path, new_path}):
            held.enter_context(record_lock(path))
        yield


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
