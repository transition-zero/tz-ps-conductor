"""Save, open, list, restore and copy a stored workflow from Python."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import WorkflowChangedError, WorkflowNotFoundError
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import RUN_PROJECT
from tz_ps_workflow import ProjectWorkflows, Var, Workflow
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._stored_code import hash_module_text
from tz_ps_workflow.errors import MalformedNameError
from tz_ps_workflow.steps import load, save

_NAME = "raise-gas"


def _build(name: str = _NAME, *, with_a_note: bool = False) -> Workflow:
    built = (
        Workflow(name)
        .add_variable("base", NetworkRef)
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    if with_a_note:
        built.add_variable("note", str, default="")
    return built


@pytest.fixture()
def workflows() -> ProjectWorkflows:
    return ProjectWorkflows.get(RUN_PROJECT)


def test_add_stores_the_first_version(workflows: ProjectWorkflows) -> None:
    stored = workflows.add(_build(), title="First")

    assert (stored.version.version_number, stored.version.title) == (1, "First")
    assert stored.version.code_hash


def test_a_stored_workflow_reads_back_as_a_workflow_that_generates_the_same_text(
    workflows: ProjectWorkflows, tmp_path: Path
) -> None:
    built = _build()
    workflows.add(built, title="First")

    read = workflows.open(_NAME)

    # The same file name both times: the generated header holds it.
    (tmp_path / "built").mkdir()
    (tmp_path / "read").mkdir()
    built.write(tmp_path / "built" / "raise_gas.py")
    read.workflow.write(tmp_path / "read" / "raise_gas.py")
    assert (tmp_path / "read" / "raise_gas.py").read_text() == (
        tmp_path / "built" / "raise_gas.py"
    ).read_text()


def test_the_hash_of_a_version_is_the_hash_a_run_of_the_same_workflow_writes(
    workflows: ProjectWorkflows,
) -> None:
    built = _build()

    stored = workflows.add(built, title="First")

    text = build_module_text(built._graph, "raise_gas.py")
    assert stored.version.code_hash == hash_module_text(text)


def test_each_save_makes_a_version_and_a_stale_save_is_refused(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")

    second = workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    assert second.version.version_number == 2
    with pytest.raises(WorkflowChangedError, match="Reload it"):
        workflows.save(_build(), title="Late", expected_version_id=first.version.version_id)


def test_an_earlier_version_opens_with_its_own_code(
    workflows: ProjectWorkflows, tmp_path: Path
) -> None:
    first = workflows.add(_build(), title="First")
    workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    earlier = workflows.open(_NAME, version_id=first.version.version_id)

    earlier.workflow.write(tmp_path / "earlier.py")
    assert "note" not in (tmp_path / "earlier.py").read_text()


def test_a_restore_makes_a_version_holding_the_restored_code(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")
    second = workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    restored = workflows.restore_version(
        _NAME, first.version.version_id, expected_version_id=second.version.version_id
    )

    assert restored.version.version_number == 3
    assert restored.version.code_hash == first.version.code_hash


def test_a_copy_has_the_new_name_in_its_code_and_its_own_hash(
    workflows: ProjectWorkflows, tmp_path: Path
) -> None:
    first = workflows.add(_build(), title="First")

    copy = workflows.copy(_NAME, to_name="raise-gas-fast")

    assert copy.version.code_hash != first.version.code_hash
    copy.workflow.write(tmp_path / "copy.py")
    written = (tmp_path / "copy.py").read_text()
    assert "def raise_gas_fast(" in written
    assert copy.version.copied_from is not None


def test_list_versions_answers_every_version_oldest_first(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")
    workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    assert [held.title for held in workflows.list_versions(_NAME)] == ["First", "Note"]


def test_list_answers_the_workflows_of_the_project(workflows: ProjectWorkflows) -> None:
    workflows.add(_build(), title="First")
    workflows.add(_build("other"), title="Other")

    assert sorted(record.key.name for record in workflows.list()) == ["other", _NAME]


def test_open_of_a_workflow_that_is_absent_raises(workflows: ProjectWorkflows) -> None:
    with pytest.raises(WorkflowNotFoundError):
        workflows.open(_NAME)


def test_read_code_answers_the_text_a_version_stores(workflows: ProjectWorkflows) -> None:
    workflows.add(_build(), title="First")

    code = workflows.read_code(_NAME)

    assert code.startswith("# raise_gas.py, generated by tz_ps_workflow")


_MOVED = "raise-gas-fast"


def test_a_rename_takes_every_version_to_the_new_name(workflows: ProjectWorkflows) -> None:
    first = workflows.add(_build(), title="First")
    second = workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    moved = workflows.rename(_NAME, to_name=_MOVED, expected_version_id=second.version.version_id)

    assert moved.key.name == _MOVED
    assert [held.title for held in workflows.list_versions(_MOVED)] == ["First", "Note"]
    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record(_NAME)


def test_a_rename_leaves_the_code_it_took_under_the_old_name(
    workflows: ProjectWorkflows,
) -> None:
    """The move writes no version, so the code of the versions it took still names the old
    workflow. The save that follows the move is the first version to name the new one."""
    first = workflows.add(_build(), title="First")

    workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    assert workflows.read_code(_MOVED).startswith("# raise_gas.py")


def test_a_save_after_a_rename_writes_the_code_of_the_new_name(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")
    workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    saved = workflows.save(
        _build(_MOVED), title="Renamed", expected_version_id=first.version.version_id
    )

    assert saved.version.version_number == 2
    assert workflows.read_code(_MOVED).startswith("# raise_gas_fast.py")


def test_a_rename_to_a_name_the_fluent_api_refuses_moves_nothing(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")

    with pytest.raises(MalformedNameError):
        workflows.rename(_NAME, to_name="Raise Gas", expected_version_id=first.version.version_id)

    assert workflows.get_record(_NAME).version.version_id == first.version.version_id


def test_a_save_of_a_renamed_builder_names_a_workflow_that_does_not_exist(
    workflows: ProjectWorkflows,
) -> None:
    """The key is the builder's own name: one workflow has one name everywhere."""
    first = workflows.add(_build(), title="First")

    with pytest.raises(WorkflowNotFoundError):
        workflows.save(
            _build("another"), title="Wrong", expected_version_id=first.version.version_id
        )
