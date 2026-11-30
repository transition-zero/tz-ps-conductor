"""The WorkflowWarehouse contract: the versions of each stored workflow, keyed by
(project, name).

A workflow's history is one straight line. ``save`` appends a version on top of the
current one and never branches, so the current version is always the last. That is
unlike ``NetworkWarehouse``, where a save may name an older parent and the history is a
tree.

**Every backend keeps every version, the one that keeps no network history included.** A
version record is a title, a time and a hash, so the whole history of a workflow is small
enough for each backend to hold. A caller may rely on ``list_versions`` answering every
version on any backend.

**A version owns its code.** ``WorkflowSave`` carries the module's text, the warehouse
writes it, and ``read_code`` answers it. Where the bytes sit is each adapter's business: a
file-backed adapter keeps them in the workflow's own directory, so a copy of a project
directory carries the workflows in it, and PostgreSQL keeps them in the object store.
``code_hash`` stays the version's code identity on every backend.

Names: an adapter accepts every name a stored document holds, stores it verbatim and
answers it unchanged. A name holding the NUL character is not one: the document model
refuses it, and the route that takes a name checks it first.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)


class WorkflowWarehouse(Protocol):
    def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        """Write a workflow's first version, answering the record.

        ``copied_from`` records the version a copy was made from, and is kept on this
        first version alone. A copy's code is its own, because the workflow's name is in
        it, so the caller passes that text like any other save.

        Raises WorkflowAlreadyExistsError if ``workflow.key`` is taken, and
        ProjectNotFoundError if its project does not exist.
        """
        ...

    def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord:
        """Append a version on top of the current one, answering the record at it.

        ``expected_version_id`` must be the current version. There is no form of this
        call without it: #817 says one person edits a workflow at a time, so a save that
        names no version could lose another person's edit in silence.

        ``moved_from`` is the name the workflow is stored under, where this save also moves
        it to ``workflow.key.name``. The move and the version are one write: an implementer
        must make both happen or neither, so a refused save leaves the workflow under
        ``moved_from`` at the version the caller read. A move and then a separate save
        cannot keep that: another writer between the two makes the save answer
        WorkflowChangedError with the move already done. ``moved_from`` of None, or of
        ``workflow.key.name``, is a save in place.

        A save that moves carries the whole version history, as ``rename`` does, and the new
        version sits on top of it. The code of the versions the move took still holds the
        old name; ``workflow.code`` holds the new one.

        Raises WorkflowNotFoundError if absent, and WorkflowChangedError when the current
        version is not ``expected_version_id``. A save that moves raises
        WorkflowAlreadyExistsError when the project holds ``workflow.key.name``, before it
        checks the version, as ``rename`` orders the same two. A refused save writes
        nothing.
        """
        ...

    def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        """The record read at ``version_id``, the current version by default.

        Raises WorkflowNotFoundError if absent, and VersionNotFoundError if the workflow
        has no such version.
        """
        ...

    def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> str:
        """The module's text at ``version_id``, the current version by default.

        An implementer must answer text that hashes to the version's ``code_hash``, and
        raise CorruptRecordError for stored bytes that do not.

        Raises WorkflowNotFoundError if absent, and VersionNotFoundError if the workflow
        has no such version.
        """
        ...

    def exists(self, key: WorkflowKey) -> bool:
        """Must create and change no record."""
        ...

    def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        """Every workflow, or those of one project, each read at its current version, in
        the order (project, name)."""
        ...

    def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        """Every version, oldest first, on every backend. Raises WorkflowNotFoundError if
        absent."""
        ...

    def delete(self, key: WorkflowKey) -> None:
        """Remove the workflow and every version of it.

        Whether the code goes with it is each adapter's business. An adapter that keeps the
        code in the workflow's own directory removes it, because that directory holds the
        code of this workflow alone. One that keeps it in the object store leaves it there,
        under the rule of #956, decision 11: the key is the content's hash, so the same
        object can be the code of a finished run, which stays readable after its workflow
        is gone.

        #817 asks for no delete of one workflow, so no route reaches this: a project's
        cascade delete is its one caller. Raises WorkflowNotFoundError if absent.
        """
        ...

    def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord:
        """Move the workflow and every version of it to ``new_name`` within its project,
        answering the record at the current version.

        Keeps ``created_at`` and every version id, and writes no version of its own, so
        the version an editor read is still the current one and the save that follows the
        move names it as ``expected_version_id``. The code of the versions the move took
        still holds the old name; the caller writes the code of ``new_name`` in that next
        save (#1438, decision 8). ``new_name == key.name`` writes nothing.

        Raises WorkflowNotFoundError for an absent ``key`` before it checks ``new_name``,
        WorkflowAlreadyExistsError when the project holds ``new_name``, and
        WorkflowChangedError when the current version is not ``expected_version_id``. A
        taken name is answered before a stale version, so every backend refuses a move
        that breaks both guards the same way. A refused move writes nothing.
        """
        ...

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        """Append a version holding the code of ``version_id``, answering the record at it.

        The new version names ``version_id`` as ``restored_from``, so the line stays
        straight and the history keeps every version. Restoring the current version writes
        nothing and answers the record as it stands. ``title=None`` takes the restored
        version's title.

        Raises WorkflowNotFoundError, VersionNotFoundError for an unknown ``version_id``,
        and WorkflowChangedError as ``save`` does.
        """
        ...


class AsyncWorkflowWarehouse(Protocol):
    """Each method keeps the contract that ``WorkflowWarehouse`` documents for its
    namesake."""

    async def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord: ...

    async def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord: ...

    async def get(
        self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST
    ) -> WorkflowRecord: ...

    async def read_code(
        self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST
    ) -> str: ...

    async def exists(self, key: WorkflowKey) -> bool: ...

    async def list(self, project: str | None = None) -> Sequence[WorkflowRecord]: ...

    async def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]: ...

    async def delete(self, key: WorkflowKey) -> None: ...

    async def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord: ...

    async def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord: ...
