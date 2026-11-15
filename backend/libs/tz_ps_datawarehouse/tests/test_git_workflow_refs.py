"""A stopped workflow delete must not leave a ref that a later add would build on."""

from __future__ import annotations

from functools import partial
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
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
    workflows = GitJsonWorkflowWarehouse(root, partial(has_json_project, root))
    GitJsonProjectWarehouse(root, networks, workflows).create(ProjectModel(name=_KEY.project))
    return workflows


def _save(code_hash: str, title: str) -> WorkflowSave:
    return WorkflowSave(key=_KEY, code_hash=code_hash, title=title)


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
    workflows.add(_save("a" * 64, "First"))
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
