"""Git-backed WorkflowWarehouse adapter: one ref per stored workflow,
``refs/tz-ps-warehouse/workflows/<project>/<name>/current``, whose commits carry the
same document ``JsonWorkflowWarehouse`` writes.

The document already holds every version, because a version record is a title, a time
and a hash. So this adapter does not keep a ref per version as the network adapter does;
it adds the commit that makes a workflow's history travel with the repository, and keeps
the files in the layout ``NON_VERSIONED`` reads, so switching back is a setting rather
than a conversion.

The commit carries the code as well as the document, so ``git log -p`` on the ref shows a
line diff of the module.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Final

from tz_ps_models import WorkflowKey

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    WORKFLOW_CODE_DIRECTORY,
    WORKFLOW_CODE_FILE,
    WORKFLOW_FILE,
    build_workflow_code_entry_name,
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
    ProjectExists,
    StoredWorkflowDocument,
)
from tz_ps_datawarehouse.errors import CorruptRecordError

logger = logging.getLogger(__name__)

_REF_PREFIX: Final = f"{_git.REF_ROOT}/workflows"


class GitJsonWorkflowWarehouse(JsonWorkflowWarehouse):
    def __init__(self, root: Path, project_exists: ProjectExists) -> None:
        super().__init__(root, project_exists)
        _git.create_repository_if_absent(root)

    @classmethod
    def build_current_ref(cls, project_segment: str, name_segment: str) -> str:
        return f"{_REF_PREFIX}/{project_segment}/{name_segment}/current"

    def _validate_no_stored_history(self, key: WorkflowKey) -> None:
        """A ref that outlived its document still holds the old versions, and
        ``_commit`` takes the ref's tip as the parent, so a new version 1 would sit
        above a higher version number and ``git log`` would no longer run in one line.
        A person settles this by removing the ref."""
        ref = self.build_current_ref(encode_project_segment(key.project), encode_segment(key.name))
        if _git.find_ref_sha(self._root, ref) is not None:
            raise_logged(logger, CorruptRecordError(self._build_path(key)))

    def _write_document(self, document: StoredWorkflowDocument) -> None:
        """The commit goes first. The document is what every read answers, so a git write
        that fails must leave it as it was, or the caller gets an error for a version that
        is live. A document write that then fails takes the ref back, because
        ``_validate_no_stored_history`` refuses an add onto a ref that holds history, so a
        ref left here would need a person to clear it before the key could be used."""
        ref = self.build_current_ref(
            encode_project_segment(document.project), encode_segment(document.name)
        )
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

    def _commit(self, document: StoredWorkflowDocument) -> None:
        """One commit for each version, so ``git log`` on the ref is the workflow's
        history. The record lock is held by the caller, so the ref cannot move between
        the read and this update."""
        root = self._root
        ref = self.build_current_ref(
            encode_project_segment(document.project), encode_segment(document.name)
        )
        parent = _git.find_ref_sha(root, ref)
        tree = _git.write_tree(root, self._build_entries(document, parent))
        current = document.current
        commit = _git.commit_tree(
            root,
            tree,
            parent,
            current.title,
            current.description,
            current.version_number,
            restored_from=current.restored_from,
        )
        _git.update_refs(root, [_git.RefUpdate(ref, commit, parent or _git.UNBORN)])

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
