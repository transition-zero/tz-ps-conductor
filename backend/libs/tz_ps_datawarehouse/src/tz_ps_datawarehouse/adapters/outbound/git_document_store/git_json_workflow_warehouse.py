"""Git-backed WorkflowWarehouse adapter: one ref per stored workflow,
``refs/tz-ps-warehouse/workflows/<project>/<name>/current``, whose commits carry the
same document ``JsonWorkflowWarehouse`` writes.

The document already holds every version, because a version record is a title, a time
and a hash. So this adapter does not keep a ref per version as the network adapter does;
it adds the commit that makes a workflow's history travel with the repository, and keeps
the files in the layout ``NON_VERSIONED`` reads, so switching back is a setting rather
than a conversion. A root switched to ``NON_VERSIONED`` and back commits the versions
written in between on its next write, so ``git log`` keeps one commit for each version.

The commit carries the code as well as the document, so ``git log -p`` on the ref shows a
line diff of the module.

Construction makes no repository and runs no scan. ``_git.create_repository_if_absent``
imports every mirror record git holds no ref for, so building this adapter part way
through a project rename would read the half-moved mirror as new networks and leave the
rename's own ref transaction unable to create them. The network and project adapters make
the repository, and every composition builds one of them first.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Final

from pydantic import ValidationError
from tz_ps_models import VersionId, WorkflowKey, WorkflowRecord

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    WORKFLOW_CODE_DIRECTORY,
    WORKFLOW_CODE_FILE,
    WORKFLOW_FILE,
    build_workflow_code_entry_name,
    encode_project_segment,
    encode_segment,
    parse_workflow_segments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
    StoredWorkflowDocument,
)
from tz_ps_datawarehouse.errors import CorruptRecordError

logger = logging.getLogger(__name__)

_REF_PREFIX: Final = f"{_git.REF_ROOT}/workflows"


class GitJsonWorkflowWarehouse(JsonWorkflowWarehouse):
    @classmethod
    def build_workflows_ref(cls) -> str:
        return f"{_REF_PREFIX}/"

    @classmethod
    def build_current_ref(cls, project_segment: str, name_segment: str) -> str:
        return f"{_REF_PREFIX}/{project_segment}/{name_segment}/current"

    def _delete_record(self, path: Path) -> None:
        """The ref goes first, the opposite order to ``_write_document``. A cascade that
        stops here retries by listing the record paths, so a document removed first would
        leave a ref nothing goes back for, and the next add at this key would commit onto
        the deleted workflow's history."""
        ref = self.build_current_ref(*parse_workflow_segments(path))
        held = _git.find_ref_sha(self._root, ref)
        if held is not None:
            _git.update_refs(self._root, [_git.RefUpdate(ref, _git.UNBORN, held)])
        super()._delete_record(path)

    def _rename_the_record(
        self,
        key: WorkflowKey,
        moved: WorkflowKey,
        document: StoredWorkflowDocument,
        *,
        moved_version_count: int,
    ) -> WorkflowRecord:
        """The source's head, kept so a withdrawn move can put its ref back.

        ``_delete_record`` moves the ref before the document, and a plain ``delete`` that
        fails there must leave the ref gone, so a later add at the key does not commit onto
        the deleted workflow's history. A withdrawn rename is the opposite case: the record
        stays under this name, so its ref must come back with it.
        """
        held = _git.find_ref_sha(self._root, self._build_ref(key))
        try:
            return super()._rename_the_record(
                key, moved, document, moved_version_count=moved_version_count
            )
        except Exception:
            self._restore_the_ref_unless_the_source_is_gone(key, held)
            raise

    def _restore_the_ref_unless_the_source_is_gone(
        self, key: WorkflowKey, held: str | None
    ) -> None:
        """Nothing to put back when the source had no ref, and nothing to point at it when
        the move finished and only its code files failed to go."""
        ref = self._build_ref(key)
        if held is None or _git.find_ref_sha(self._root, ref) is not None:
            return
        if not self._build_path(key).exists():
            return
        _git.update_refs(self._root, [_git.RefUpdate(ref, held, _git.UNBORN)])

    def _build_ref(self, key: WorkflowKey) -> str:
        return self.build_current_ref(encode_project_segment(key.project), encode_segment(key.name))

    def _validate_no_stored_history(self, key: WorkflowKey) -> None:
        """A ref that outlived its document still holds the old versions, and
        ``_commit`` takes the ref's tip as the parent, so a new version 1 would sit
        above a higher version number and ``git log`` would no longer run in one line.
        A person settles this by removing the ref."""
        ref = self._build_ref(key)
        if _git.find_ref_sha(self._root, ref) is not None:
            raise_logged(logger, CorruptRecordError(self._build_path(key)))

    def _write_document(self, document: StoredWorkflowDocument) -> None:
        """The commit goes first. The document is what every read answers, so a git write
        that fails must leave it as it was, or the caller gets an error for a version that
        is live. A document write that then fails takes the ref back, because
        ``_validate_no_stored_history`` refuses an add onto a ref that holds history, so a
        ref left here would need a person to clear it before the key could be used."""
        ref = self._build_ref(document.key)
        held = _git.find_ref_sha(self._root, ref)
        self._commit(document)
        try:
            super()._write_document(document)
        except Exception:
            self._write_previous_ref(ref, held)
            raise

    def _write_previous_ref(self, ref: str, held: str | None) -> None:
        """Back to the commit the ref named before this write, or gone when it named none."""
        commit = _git.find_ref_sha(self._root, ref)
        if commit is None or commit == held:
            return
        if held is None:
            _git.delete_refs(self._root, [ref])
            return
        _git.update_refs(self._root, [_git.RefUpdate(ref, held, commit)])

    def _write_moved_document(
        self, document: StoredWorkflowDocument, *, moved_from: WorkflowKey, moved_version_count: int
    ) -> None:
        """The old name's head is the move commit's parent, so ``git log`` on the new name
        still holds the versions written under the old one. The new name's own ref is
        unborn, so the lookup in ``_commit`` would start a history of its own.

        The move commit takes its own title and the versions the record held when it moved,
        because the move holds no version of its own: its tree is the current version's,
        under another name. A save that moves the workflow carries its new version in this
        same document, and ``_commit`` then writes a commit for it on top of the move. A
        document write that fails takes the new name's ref back, as ``_write_document``
        does, or a later add there is refused.
        """
        ref = self._build_ref(document.key)
        held = _git.find_ref_sha(self._root, ref)
        # The source ref brought up to the versions it held when it moved: its raw tip can
        # hold a commit for a version no read answers, or miss one the document holds. Not
        # the whole document, whose last version a save that moves the workflow has not
        # written yet, and which belongs to the new name.
        moved_as_it_stood = _build_document_up_to(document, moved_version_count - 1)
        self._commit(_build_source_document(moved_as_it_stood, moved_from))
        self._write_commit(
            ref,
            moved_as_it_stood,
            parent=_git.find_ref_sha(self._root, self._build_ref(moved_from)),
            expected=held,
            title=_build_move_title(moved_from, document.key),
        )
        # Inside the try, unlike the plain write above: the move commit has already
        # published the new name's ref, so a failure here would leave that name holding a
        # ref with no document, and refuse every later add there.
        try:
            self._commit(document)
            super()._write_document(document)
        except Exception:
            self._write_previous_ref(ref, held)
            raise

    def _commit(self, document: StoredWorkflowDocument) -> None:
        """One commit for each version the document holds, so ``git log`` on the ref is the
        workflow's history, with the commit of a rename between them. The record lock is
        held by the caller, so the ref cannot move between the read and this update."""
        ref = self._build_ref(document.key)
        parent, committed = self._find_parent(ref, document)
        for count in range(committed, len(document.versions)):
            written = _build_document_up_to(document, count)
            parent = self._write_commit(
                ref, written, parent=parent, expected=parent, title=written.current.title
            )

    def _find_parent(self, ref: str, document: StoredWorkflowDocument) -> tuple[str | None, int]:
        """The commit the next one builds on, and how many of the document's versions the
        ref already holds.

        A commit for a version the document does not hold is dropped. A process killed
        between the commit and the document write leaves such a commit, and a later save
        would then give two commits one version number. The document is what every read
        answers, so it decides which version is real.
        """
        tip = _git.find_ref_sha(self._root, ref)
        counts = {version.version_id: count for count, version in enumerate(document.versions, 1)}
        for commit in self._iterate_commits(tip):
            committed = counts.get(self._read_committed_version_id(commit))
            if committed is not None:
                self._write_chosen_ref(ref, tip, commit)
                return commit, committed
        self._write_chosen_ref(ref, tip, None)
        return None, 0

    def _iterate_commits(self, tip: str | None) -> Iterator[str]:
        """The ref's commits, newest first. The history is one straight line, so each
        commit has one parent at most."""
        commit = tip
        while commit is not None:
            yield commit
            commit = _git.read_commit_metadata(self._root, commit).parent_sha

    def _read_committed_version_id(self, commit: str) -> VersionId:
        raw = _git.read_blob_at_path(self._root, commit, WORKFLOW_FILE).decode("utf-8")
        try:
            document = StoredWorkflowDocument.model_validate_json(raw)
        except ValidationError as error:
            raise_logged(
                logger, CorruptRecordError(f"{self._root}@{commit}:{WORKFLOW_FILE}"), error
            )
        return document.current.version_id

    def _write_chosen_ref(self, ref: str, tip: str | None, chosen: str | None) -> None:
        if chosen == tip:
            return
        if chosen is None:
            _git.delete_refs(self._root, [ref])
            return
        _git.update_refs(self._root, [_git.RefUpdate(ref, chosen, tip or _git.UNBORN)])

    def _write_commit(
        self,
        ref: str,
        document: StoredWorkflowDocument,
        *,
        parent: str | None,
        expected: str | None,
        title: str,
    ) -> str:
        """``parent`` is the commit this one builds on, ``expected`` the state the ref must
        still be in. A rename's commit takes the old name's head as its parent while the new
        name's ref is unborn, so the two differ there."""
        root = self._root
        current = document.current
        tree = _git.write_tree(root, self._build_entries(document, parent))
        commit = _git.commit_tree(
            root,
            tree,
            parent,
            title,
            current.description,
            current.version_number,
            restored_from=current.restored_from,
        )
        _git.update_refs(root, [_git.RefUpdate(ref, commit, expected or _git.UNBORN)])
        return commit

    def _build_entries(
        self, document: StoredWorkflowDocument, parent: str | None
    ) -> dict[str, str]:
        """The document, every version's module under ``code/``, and the current version's
        again as ``workflow.py``, so a clone carries the code as well as the history.

        A module the parent commit already holds is taken by its blob sha, so a save writes
        one new blob. The rest are read from the directory, which the caller has written
        before this runs.
        """
        root = self._root
        held = dict(_git.list_blobs_under(root, parent, WORKFLOW_CODE_DIRECTORY)) if parent else {}
        for code_hash in dict.fromkeys(version.code_hash for version in document.versions):
            name = build_workflow_code_entry_name(code_hash)
            if name not in held:
                held[name] = self._write_code_object(document, code_hash)
        return {
            **held,
            WORKFLOW_CODE_FILE: held[build_workflow_code_entry_name(document.current.code_hash)],
            WORKFLOW_FILE: _git.write_object(root, document.model_dump_json().encode("utf-8")),
        }

    def _write_code_object(self, document: StoredWorkflowDocument, code_hash: str) -> str:
        """Through the checked reader, so a module on disk that no longer hashes to its own
        name cannot reach a commit under that name."""
        code = self._read_version_code(document.key, code_hash)
        return _git.write_object(self._root, code.encode("utf-8"))


def _build_source_document(
    document: StoredWorkflowDocument, moved_from: WorkflowKey
) -> StoredWorkflowDocument:
    """The document under the name it came from, so one ``_commit`` call brings the source
    ref up to the versions the source held."""
    return document.model_copy(update={"project": moved_from.project, "name": moved_from.name})


def _build_move_title(moved_from: WorkflowKey, moved: WorkflowKey) -> str:
    """A project rename moves each workflow under its own name, so naming the workflow on
    both sides would read ``moved from 'raise-gas' to 'raise-gas'``."""
    if moved_from.name == moved.name:
        return f"moved from project {moved_from.project!r} to {moved.project!r}"
    return f"moved from {moved_from.name!r} to {moved.name!r}"


def _build_document_up_to(document: StoredWorkflowDocument, count: int) -> StoredWorkflowDocument:
    """The document as it stood at the version with this count, so a version written while
    the root was ``NON_VERSIONED`` gets the commit it never had."""
    return document.model_copy(update={"versions": document.versions[: count + 1]})
