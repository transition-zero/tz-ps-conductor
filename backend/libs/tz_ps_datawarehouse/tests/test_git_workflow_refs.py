"""What a workflow delete and a workflow rename leave behind in git's refs."""

from __future__ import annotations

from datetime import UTC, datetime
from functools import partial
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _json_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import has_json_project
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (
    GitJsonWorkflowWarehouse,
)
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave

_KEY = WorkflowKey("Demo", "raise-gas")


def _open(root: Path) -> GitJsonWorkflowWarehouse:
    networks = GitJsonNetworkWarehouse(root)
    workflows = GitJsonWorkflowWarehouse(
        root, partial(has_json_project, root), networks.rename_every_pending_project
    )
    GitJsonProjectWarehouse(root, networks, workflows).create(ProjectModel(name=_KEY.project))
    return workflows


def _save(code: str, title: str) -> WorkflowSave:
    return WorkflowSave(key=_KEY, code=code, title=title)


def _stop(*arguments: object, **keywords: object) -> None:
    raise OSError("stopped")


def test_a_delete_stopped_after_its_document_leaves_no_ref_for_a_later_add(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ref must go before the document. A document removed first is invisible to the
    cascade's retry, which reads documents, so the ref would outlive it and a later add at
    the same key would commit onto the deleted workflow's history."""
    # Arrange
    workflows = _open(tmp_path)
    workflows.add(_save("# first\n", "First"))
    ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    assert _git.find_ref_sha(tmp_path, ref) is not None

    # Act
    with monkeypatch.context() as patch:
        patch.setattr(
            "tz_ps_datawarehouse.adapters.outbound.git_document_store."
            "json_workflow_warehouse.JsonWorkflowWarehouse._delete_record",
            _stop,
        )
        with pytest.raises(OSError):
            workflows.delete(_KEY)

    # Assert
    assert _git.find_ref_sha(tmp_path, ref) is None


def test_a_roll_forward_moves_a_workflows_git_ref_to_the_new_project(tmp_path: Path) -> None:
    """Building ``ProjectMirror`` finishes a pending rename. It must finish it with the git
    adapter: the JSON one moves the document and strands the ref, so the git backend then
    lists no workflow under the new name."""
    # Arrange
    workflows = _open(tmp_path)
    workflows.add(_save("# first\n", "First"))
    moved = WorkflowKey("Zenith", _KEY.name)
    old_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(moved.project), encode_segment(moved.name)
    )
    _json_rename.write_intent(
        tmp_path,
        _json_rename.RenameIntent(
            old=_KEY.project, new=moved.project, renamed_at=datetime.now(UTC)
        ),
    )

    # Act
    ProjectMirror(tmp_path)

    # Assert
    assert _git.find_ref_sha(tmp_path, old_ref) is None
    assert _git.find_ref_sha(tmp_path, new_ref) is not None


def test_a_rename_moves_a_workflows_ref_to_the_new_name(tmp_path: Path) -> None:
    """The move writes the document under the new key and clears the old one, and both
    steps are the hooks this adapter overrides, so the ref follows the document."""
    # Arrange
    workflows = _open(tmp_path)
    held = workflows.add(_save("# first\n", "First"))
    moved = WorkflowKey(_KEY.project, "raise-gas-fast")
    old_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(moved.project), encode_segment(moved.name)
    )

    # Act
    workflows.rename(_KEY, moved.name, expected_version_id=held.version.version_id)

    # Assert
    assert _git.find_ref_sha(tmp_path, old_ref) is None
    assert _git.find_ref_sha(tmp_path, new_ref) is not None
