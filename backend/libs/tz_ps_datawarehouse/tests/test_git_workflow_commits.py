"""What a stored workflow's commit carries, so a clone of the repository holds the code as
well as the version history."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_code_path,
    build_workflow_record_path,
    build_workflow_version_code_path,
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
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave, hash_workflow_code

_KEY = WorkflowKey("Demo", "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"
_THIRD_CODE = "# raise-gas\nTARGET = 3\n"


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


def _walk_commits(root: Path) -> list[str]:
    """The ref's commits, oldest first."""
    commits = []
    commit: str | None = _read_current_commit(root)
    while commit is not None:
        commits.append(commit)
        commit = _git.read_commit_metadata(root, commit).parent_sha
    return list(reversed(commits))


def _read_committed_version_ids(root: Path) -> list[str]:
    return [
        json.loads(_git.read_blob_at_path(root, commit, "workflow.json"))["versions"][-1][
            "version_id"
        ]
        for commit in _walk_commits(root)
    ]


def _read_committed_version_numbers(root: Path) -> list[int]:
    return [
        _git.read_commit_metadata(root, commit).version_number for commit in _walk_commits(root)
    ]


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


def test_an_add_onto_a_ref_that_outlived_its_document_is_refused(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    """``_commit`` takes the ref's tip as the parent, so an add that started a new version
    sequence here would put version 1 above a higher version number and ``git log`` on the
    ref would no longer run in one line."""
    # Arrange
    first = workflows.add(_build_save())
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )
    build_workflow_record_path(tmp_path, *_KEY).unlink()
    assert not workflows.exists(_KEY)

    # Act and assert
    with pytest.raises(CorruptRecordError):
        workflows.add(_build_save(code="# fresh\n", title="Fresh"))
    assert _read_current_commit(tmp_path) is not None


def test_an_add_whose_document_write_fails_leaves_no_ref_to_block_a_retry(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The commit goes before the document, and an add is refused onto a ref that holds
    history, so a ref left by a failed write would need a person to clear it."""
    # Arrange
    ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )

    def refuse_the_document(path: Path, document: object) -> None:
        raise OSError("the disk refused the document")

    # Act
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse._write",
        refuse_the_document,
    )
    with pytest.raises(OSError):
        workflows.add(_build_save())
    monkeypatch.undo()

    # Assert
    assert _git.find_ref_sha(tmp_path, ref) is None
    retried = workflows.add(_build_save())
    assert retried.version.version_number == 1


def test_a_save_commits_every_version_written_while_the_root_was_non_versioned(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    """A root switched to NON_VERSIONED and back holds a version the ref never saw. The
    next save commits it first, so ``git log`` keeps one commit for each version."""
    # Arrange
    first = workflows.add(_build_save())
    without_git = JsonWorkflowWarehouse(tmp_path, lambda project: True, lambda project: None)
    second = without_git.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    # Act
    third = workflows.save(
        _build_save(code=_THIRD_CODE, title="Third"),
        expected_version_id=second.version.version_id,
    )

    # Assert
    assert _read_committed_version_numbers(tmp_path) == [1, 2, 3]
    assert _read_committed_version_ids(tmp_path) == [
        first.version.version_id,
        second.version.version_id,
        third.version.version_id,
    ]


def test_a_save_drops_a_commit_for_a_version_the_document_does_not_hold(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    """A process killed between the commit and the document write leaves a commit for a
    version no read answers. Without the repair the next save would give two commits
    version 2."""
    # Arrange: the document as it stood at version 1, with the ref at version 2's commit.
    first = workflows.add(_build_save())
    held = build_workflow_record_path(tmp_path, *_KEY).read_bytes()
    workflows.save(
        _build_save(code=_SECOND_CODE, title="Killed"),
        expected_version_id=first.version.version_id,
    )
    killed = _read_current_commit(tmp_path)
    build_workflow_record_path(tmp_path, *_KEY).write_bytes(held)

    # Act
    second = workflows.save(
        _build_save(code=_THIRD_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    # Assert
    assert _read_committed_version_numbers(tmp_path) == [1, 2]
    assert _read_committed_version_ids(tmp_path) == [
        first.version.version_id,
        second.version.version_id,
    ]
    assert killed not in _walk_commits(tmp_path)


def test_a_commit_refuses_a_module_on_disk_that_no_longer_hashes_to_its_name(
    tmp_path: Path, workflows: GitJsonWorkflowWarehouse
) -> None:
    """A first commit under a key reads every version's module from the directory, so
    without the check it would carry an altered module under the hash of the original.
    """
    # Arrange: two versions written with no ref, so the commit has no parent to take
    # blobs from and reads both modules from the disk.
    without_git = JsonWorkflowWarehouse(tmp_path, lambda project: True, lambda project: None)
    first = without_git.add(_build_save())
    without_git.save(
        _build_save(code=_SECOND_CODE, title="Second"), expected_version_id=first.version.version_id
    )
    altered = build_workflow_version_code_path(tmp_path, *_KEY, first.version.code_hash)
    altered.write_text("# altered\nTARGET = 9\n", encoding="utf-8")
    current = build_workflow_code_path(tmp_path, *_KEY).read_text(encoding="utf-8")

    # Act and assert
    with pytest.raises(CorruptRecordError):
        workflows.save(
            _build_save(code="# third\n", title="Third"),
            expected_version_id=without_git.get(_KEY).version.version_id,
        )

    ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    assert _git.find_ref_sha(tmp_path, ref) is None
    assert build_workflow_code_path(tmp_path, *_KEY).read_text(encoding="utf-8") == current
