"""Git-backed WorkflowWarehouse adapter: one ref per stored workflow,
``refs/tz-ps-warehouse/workflows/<project>/<name>/current``, whose commits carry the
same document ``JsonWorkflowWarehouse`` writes.

The document already holds every version, because a version record is a title, a time
and a hash. So this adapter does not keep a ref per version as the network adapter does;
it adds the commit that makes a workflow's history travel with the repository, and keeps
the file in the layout ``NON_VERSIONED`` reads, so switching back is a setting rather
than a conversion.

Construction makes no repository and runs no scan. ``_git.create_repository_if_absent``
imports every mirror record git holds no ref for, so building this adapter part way
through a project rename would read the half-moved mirror as new networks and leave the
rename's own ref transaction unable to create them. The network and project adapters make
the repository, and every composition builds one of them first.
"""

from __future__ import annotations

from pathlib import Path
from typing import Final

from tz_ps_models import WorkflowKey

from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    WORKFLOW_FILE,
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
    StoredWorkflowDocument,
)

_REF_PREFIX: Final = f"{_git.REF_ROOT}/workflows"


class GitJsonWorkflowWarehouse(JsonWorkflowWarehouse):
    @classmethod
    def build_current_ref(cls, project_segment: str, name_segment: str) -> str:
        return f"{_REF_PREFIX}/{project_segment}/{name_segment}/current"

    def _delete_record(self, key: WorkflowKey, path: Path) -> None:
        """The ref goes first, the opposite order to ``_write_document``. A cascade that
        stops here retries by listing documents, so a document removed first would leave a
        ref nothing goes back for, and the next add at this key would commit onto the
        deleted workflow's history."""
        ref = self._build_ref(key)
        held = _git.find_ref_sha(self._root, ref)
        if held is not None:
            _git.update_refs(self._root, [_git.RefUpdate(ref, _git.UNBORN, held)])
        super()._delete_record(key, path)

    def _build_ref(self, key: WorkflowKey) -> str:
        return self.build_current_ref(encode_project_segment(key.project), encode_segment(key.name))

    def _write_document(self, document: StoredWorkflowDocument) -> None:
        """The commit goes first. The document is what every read answers, so a git write
        that fails must leave it as it was, or the caller gets an error for a version that
        is live. The other order is harmless: a commit for a version the document never
        took is an extra commit on the ref, and the next save writes over it."""
        self._commit(document)
        super()._write_document(document)

    def _commit(self, document: StoredWorkflowDocument) -> None:
        """One commit for each version, so ``git log`` on the ref is the workflow's
        history. The record lock is held by the caller, so the ref cannot move between
        the read and this update."""
        root = self._root
        ref = self._build_ref(WorkflowKey(document.project, document.name))
        parent = _git.find_ref_sha(root, ref)
        blob = _git.write_object(root, document.model_dump_json().encode("utf-8"))
        tree = _git.write_tree(root, {WORKFLOW_FILE: blob})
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
