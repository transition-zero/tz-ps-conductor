"""What a stored workflow's commit carries, so a clone of the repository holds the code as
well as the version history."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (
    GitJsonWorkflowWarehouse,
)
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave, hash_workflow_code

_KEY = WorkflowKey("Demo", "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"


@pytest.fixture()
def workflows(tmp_path: Path) -> GitJsonWorkflowWarehouse:
    networks = GitJsonNetworkWarehouse(tmp_path)
    projects = GitJsonProjectWarehouse(tmp_path, networks)
    projects.create(ProjectModel(name=_KEY.project))
    return GitJsonWorkflowWarehouse(tmp_path, projects.exists, lambda project: None)


def _build_save(code: str = _FIRST_CODE, title: str = "First") -> WorkflowSave:
    return WorkflowSave(key=_KEY, code=code, title=title)


def _read_current_commit(root: Path) -> str:
    ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    commit = _git.find_ref_sha(root, ref)
    assert commit is not None
    return commit


def _build_code_entry_name(code: str) -> str:
    return f"code/{hash_workflow_code(code)}.py"


def test_a_commit_carries_the_document_and_the_current_module(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    workflows.add(_build_save())

    commit = _read_current_commit(tmp_path)
    assert sorted(entry.name for entry in _git.list_tree_entries(tmp_path, commit)) == [
        "code",
        "workflow.json",
        "workflow.py",
    ]
    assert _git.read_blob_at_path(tmp_path, commit, "workflow.py").decode("utf-8") == _FIRST_CODE


def test_a_commit_keeps_the_module_of_every_version_the_document_names(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    """The commit is what a clone carries, so the module of an earlier version must stay in
    the tree that the next save writes."""
    first = workflows.add(_build_save())

    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    commit = _read_current_commit(tmp_path)
    held = dict(_git.list_blobs_under(tmp_path, commit, "code"))
    assert sorted(held) == sorted(
        [_build_code_entry_name(_FIRST_CODE), _build_code_entry_name(_SECOND_CODE)]
    )
    assert _git.read_blob(tmp_path, held[_build_code_entry_name(_FIRST_CODE)]) == (
        _FIRST_CODE.encode("utf-8")
    )
