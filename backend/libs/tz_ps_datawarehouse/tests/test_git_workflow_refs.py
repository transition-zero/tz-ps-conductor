"""What a workflow delete and a workflow rename leave behind in git's refs."""

from __future__ import annotations

from datetime import UTC, datetime
from functools import partial
from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_rename,
    _json_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_version_code_path,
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


def _list_commits_from(root: Path, head: str) -> list[str]:
    held = []
    commit: str | None = head
    while commit is not None:
        held.append(commit)
        commit = _git.read_commit_metadata(root, commit).parent_sha
    return held


def test_a_rename_leaves_the_old_names_commits_reachable_from_the_new_name(
    tmp_path: Path,
) -> None:
    """The new name's ref is unborn before the move, so a commit that takes its own ref as
    the parent starts a history of its own and ``git log`` on the new name loses every
    version written under the old name."""
    # Arrange
    workflows = _open(tmp_path)
    first = workflows.add(_save("# first\n", "First"))
    workflows.save(_save("# second\n", "Second"), expected_version_id=first.version.version_id)
    old_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    held = _git.find_ref_sha(tmp_path, old_ref)
    assert held is not None
    old_commits = _list_commits_from(tmp_path, held)

    # Act
    second = workflows.get(_KEY)
    workflows.rename(_KEY, "raise-gas-fast", expected_version_id=second.version.version_id)

    # Assert
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment("raise-gas-fast")
    )
    moved = _git.find_ref_sha(tmp_path, new_ref)
    assert moved is not None
    assert set(old_commits) <= set(_list_commits_from(tmp_path, moved))


def test_a_save_that_moves_the_workflow_commits_the_move_and_then_the_version(
    tmp_path: Path,
) -> None:
    """One document write carries both, so ``git log`` on the new name must still read as
    the move and then the version, with the old name's commits under them."""
    # Arrange
    workflows = _open(tmp_path)
    first = workflows.add(_save("# first\n", "First"))
    moved = WorkflowKey(_KEY.project, "raise-gas-fast")

    # Act
    workflows.save(
        WorkflowSave(key=moved, code="# moved\n", title="Moved"),
        expected_version_id=first.version.version_id,
        moved_from=_KEY.name,
    )

    # Assert
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(moved.project), encode_segment(moved.name)
    )
    head = _git.find_ref_sha(tmp_path, new_ref)
    assert head is not None
    commits = _list_commits_from(tmp_path, head)
    titles = [_git.read_commit_metadata(tmp_path, commit).title for commit in commits]
    assert titles == ["Moved", "moved from 'raise-gas' to 'raise-gas-fast'", "First"]
    assert _git.read_blob_at_path(tmp_path, head, "workflow.py").decode("utf-8") == "# moved\n"


def test_a_project_rename_leaves_the_old_projects_commits_reachable_from_the_new_one(
    tmp_path: Path,
) -> None:
    """``update_project`` moves the workflow to a ref the new project has never held, so a
    commit that takes its own ref as the parent starts a history of its own and ``git log``
    under the new project loses every version written under the old one."""
    # Arrange
    workflows = _open(tmp_path)
    first = workflows.add(_save("# first\n", "First"))
    workflows.save(_save("# second\n", "Second"), expected_version_id=first.version.version_id)
    old_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    held = _git.find_ref_sha(tmp_path, old_ref)
    assert held is not None
    old_commits = _list_commits_from(tmp_path, held)

    # Act
    workflows.update_project(_KEY, "Zenith")

    # Assert
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment("Zenith"), encode_segment(_KEY.name)
    )
    moved = _git.find_ref_sha(tmp_path, new_ref)
    assert moved is not None
    assert set(old_commits) <= set(_list_commits_from(tmp_path, moved))


def test_a_rename_whose_source_document_delete_fails_leaves_the_source_ref_in_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ref goes before the document, so a document delete that fails leaves the record
    readable with no ref of its own, and its next save would start a new history."""
    # Arrange
    workflows = _open(tmp_path)
    first = workflows.add(_save("# first\n", "First"))
    second = workflows.save(
        _save("# second\n", "Second"), expected_version_id=first.version.version_id
    )
    ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(_KEY.project), encode_segment(_KEY.name)
    )
    held = _git.find_ref_sha(tmp_path, ref)
    assert held is not None

    # Act
    with monkeypatch.context() as patch:
        patch.setattr(
            "tz_ps_datawarehouse.adapters.outbound.git_document_store."
            "json_workflow_warehouse.JsonWorkflowWarehouse._delete_record",
            _stop,
        )
        with pytest.raises(OSError):
            workflows.rename(_KEY, "raise-gas-fast", expected_version_id=second.version.version_id)

    # Assert
    assert _git.find_ref_sha(tmp_path, ref) == held
    third = workflows.save(
        _save("# third\n", "Third"), expected_version_id=second.version.version_id
    )
    assert third.version.version_number == 3
    moved = _git.find_ref_sha(tmp_path, ref)
    assert moved is not None
    assert held in _list_commits_from(tmp_path, moved)


def test_a_save_that_moves_a_workflow_leaves_no_destination_ref_when_its_commit_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The move commit publishes the new name's ref before the version's commit runs. A
    failure there must take that ref back: ``_rename_the_record`` restores the source's ref
    alone, so the destination would keep a ref with no document, and
    ``_validate_no_stored_history`` then refuses every later add at that name."""
    # Arrange
    workflows = _open(tmp_path)
    first = workflows.add(_save("# first\n", "First"))
    moved = WorkflowKey(_KEY.project, "raise-gas-fast")
    new_ref = GitJsonWorkflowWarehouse.build_current_ref(
        encode_project_segment(moved.project), encode_segment(moved.name)
    )
    commit = GitJsonWorkflowWarehouse._commit

    def fail_the_version_commit(self: GitJsonWorkflowWarehouse, document: object) -> None:
        if getattr(document, "name", None) == moved.name:
            raise OSError("stopped")
        commit(self, document)  # type: ignore[arg-type]

    # Act
    with monkeypatch.context() as patch:
        patch.setattr(GitJsonWorkflowWarehouse, "_commit", fail_the_version_commit)
        with pytest.raises(OSError):
            workflows.save(
                WorkflowSave(key=moved, code="# moved\n", title="Moved"),
                expected_version_id=first.version.version_id,
                moved_from=_KEY.name,
            )

    # Assert
    assert _git.find_ref_sha(tmp_path, new_ref) is None
    retried = workflows.rename(_KEY, moved.name, expected_version_id=first.version.version_id)
    assert retried.key == moved


def _build_projects(root: Path) -> tuple[GitJsonProjectWarehouse, GitJsonWorkflowWarehouse]:
    """The project warehouse holding the workflow adapter it must move, as every shipped
    composition builds it. Building it finishes every pending rename."""
    networks = GitJsonNetworkWarehouse(root)
    workflows = GitJsonWorkflowWarehouse(
        root, partial(has_json_project, root), networks.rename_every_pending_project
    )
    return GitJsonProjectWarehouse(root, networks, workflows), workflows


def test_a_project_rename_a_workflow_refuses_leaves_no_rename_ref(tmp_path: Path) -> None:
    """The rename reads every workflow and every module it must copy before it writes its
    intent ref. Without that read the ref stays, with the project record not moved, and
    every later build of a warehouse on this root raises where it tries to finish it, so
    no call can clear it."""
    # Arrange
    projects, workflows = _build_projects(tmp_path)
    projects.create(ProjectModel(name=_KEY.project))
    record = workflows.add(_save("# first\n", "First"))
    build_workflow_version_code_path(
        tmp_path, _KEY.project, _KEY.name, record.version.code_hash
    ).write_text("# written over\n", encoding="utf-8")

    # Act
    with pytest.raises(CorruptRecordError):
        projects.rename(_KEY.project, "Zenith")

    # Assert
    assert _git.find_ref_sha(tmp_path, _git_rename.build_intent_ref(_KEY.project)) is None
    assert _json_rename.list_intents(tmp_path) == []
    assert (projects.exists(_KEY.project), projects.exists("Zenith")) == (True, False)
    # A build of the warehouse still works, because there is no intent to finish.
    _build_projects(tmp_path)
