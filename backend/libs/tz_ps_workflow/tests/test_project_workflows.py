"""Save, open, list, restore and copy a stored workflow from Python."""

from __future__ import annotations

import dataclasses
import logging
import types
from collections.abc import Callable, Collection, Sequence
from pathlib import Path
from typing import cast

import pytest
from tz_ps_datawarehouse import (
    WorkflowChangedError,
    WorkflowNotFoundError,
    WorkflowRunFilter,
    WorkflowRunInProgressError,
    WorkflowRunStore,
)
from tz_ps_models import (
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    WorkflowSave,
    hash_workflow_code,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT
from tz_ps_workflow import ProjectWorkflows, Var, Workflow
from tz_ps_workflow._generator import build_stored_module_text
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow.errors import (
    MalformedNameError,
    NotGeneratedCodeError,
    ReservedNameError,
    UnknownStepError,
)
from tz_ps_workflow.steps import load, save

_LOOSE_STEPS = """\
from tz_ps_workflow import step


@step(name="loose.add_two", version=1)
def add_two(value: float) -> float:
    return value + 2.0
"""

_NAME = "raise-gas"


def _build(name: str = _NAME, *, with_a_note: bool = False) -> Workflow:
    built = (
        Workflow(name)
        .add_network_variable("base", framework="pypsa")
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
    """``build_stored_module_text`` is the one place either writer takes its text from, so
    the file name in the generated header cannot differ between them."""
    built = _build()

    stored = workflows.add(built, title="First")

    assert stored.version.code_hash == hash_workflow_code(build_stored_module_text(built._graph))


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


def _create_run(workflows: ProjectWorkflows, version_id: str) -> None:
    request = WorkflowRunRequest(
        project=workflows.project,
        workflow_name=_NAME,
        workflow_version_id=version_id,
        code_hash="raise-gas",
        values={},
    )
    workflows.runs.create("ran-before-the-rename", request, executor_id="executor-1")


def test_a_rename_takes_the_runs_of_the_workflows_versions(workflows: ProjectWorkflows) -> None:
    # Arrange
    first = workflows.add(_build(), title="First")
    _create_run(workflows, first.version.version_id)
    workflows.runs.record_outcome(
        "ran-before-the-rename", "executor-1", WorkflowRunStatus.SUCCEEDED
    )

    # Act
    workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    # Assert
    assert workflows.runs.get("ran-before-the-rename").request.workflow_name == _MOVED


def test_a_rename_of_a_workflow_with_a_run_in_progress_moves_nothing(
    workflows: ProjectWorkflows,
) -> None:
    # Arrange
    first = workflows.add(_build(), title="First")
    _create_run(workflows, first.version.version_id)

    # Act
    with pytest.raises(WorkflowRunInProgressError) as refused:
        workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    # Assert
    assert refused.value.run_id == "ran-before-the-rename"
    assert workflows.get_record(_NAME).key.name == _NAME
    assert workflows.runs.get("ran-before-the-rename").request.workflow_name == _NAME


def test_a_stale_rename_of_a_workflow_with_a_run_in_progress_is_told_to_reload(
    workflows: ProjectWorkflows,
) -> None:
    # Arrange
    first = workflows.add(_build(), title="First")
    workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )
    _create_run(workflows, first.version.version_id)

    # Act / Assert
    with pytest.raises(WorkflowChangedError):
        workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)


class _RunsThatWillNotMove:
    def list(self, filter: WorkflowRunFilter | None = None) -> Sequence[WorkflowRunRecord]:
        return []

    def rename_workflow(
        self, project: str, from_name: str, to_name: str, version_ids: Collection[str]
    ) -> int:
        raise OSError("the run store is unreachable")


def test_a_rename_whose_runs_cannot_move_still_moves_the_workflow(
    workflows: ProjectWorkflows, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    first = workflows.add(_build(), title="First")
    stuck = dataclasses.replace(workflows, runs=cast(WorkflowRunStore, _RunsThatWillNotMove()))

    # Act
    with caplog.at_level(logging.ERROR):
        moved = stuck.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    # Assert
    assert moved.key.name == _MOVED
    assert "stay under that name" in caplog.text


def test_a_rename_leaves_the_code_it_took_under_the_old_name(
    workflows: ProjectWorkflows,
) -> None:
    """The move writes no version, so the next save is the first version to name the new
    workflow."""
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


def test_a_save_that_moves_the_workflow_writes_the_version_and_the_move_together(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")

    saved = workflows.save(
        _build(_MOVED),
        title="Renamed",
        expected_version_id=first.version.version_id,
        moved_from=_NAME,
    )

    assert (saved.key.name, saved.version.version_number) == (_MOVED, 2)
    assert [held.title for held in workflows.list_versions(_MOVED)] == ["First", "Renamed"]
    assert workflows.read_code(_MOVED).startswith("# raise_gas_fast.py")
    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record(_NAME)


def test_a_save_that_moves_onto_a_name_the_fluent_api_refuses_writes_nothing(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")

    with pytest.raises(MalformedNameError):
        workflows.save(
            _build("Raise Gas"),
            title="Renamed",
            expected_version_id=first.version.version_id,
            moved_from=_NAME,
        )

    assert workflows.get_record(_NAME).version.version_id == first.version.version_id


def test_a_copy_that_names_a_version_the_workflow_moved_past_is_refused(
    workflows: ProjectWorkflows,
) -> None:
    """``expected_version_id`` is the version the caller read, so a copy of the current
    version takes the one the caller saw."""
    first = workflows.add(_build(), title="First")
    workflows.save(
        _build(with_a_note=True), title="Note", expected_version_id=first.version.version_id
    )

    with pytest.raises(WorkflowChangedError):
        workflows.copy(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record(_MOVED)


def test_a_rename_to_a_name_the_fluent_api_refuses_moves_nothing(
    workflows: ProjectWorkflows,
) -> None:
    first = workflows.add(_build(), title="First")

    with pytest.raises(MalformedNameError):
        workflows.rename(_NAME, to_name="Raise Gas", expected_version_id=first.version.version_id)

    assert workflows.get_record(_NAME).version.version_id == first.version.version_id


def test_a_rename_onto_a_name_the_module_holds_moves_nothing(
    workflows: ProjectWorkflows,
) -> None:
    """A move writes no version, so the refusal would otherwise come from the save that
    follows it, by which time the workflow has already moved and the editor's copy names a
    workflow that no longer exists."""
    first = workflows.add(_build(), title="First")

    with pytest.raises(ReservedNameError):
        workflows.rename(_NAME, to_name="base", expected_version_id=first.version.version_id)

    assert workflows.get_record(_NAME).version.version_id == first.version.version_id
    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record("base")


def test_a_save_of_a_renamed_builder_names_a_workflow_that_does_not_exist(
    workflows: ProjectWorkflows,
) -> None:
    """The key is the builder's own name: one workflow has one name everywhere."""
    first = workflows.add(_build(), title="First")

    with pytest.raises(WorkflowNotFoundError):
        workflows.save(
            _build("another"), title="Wrong", expected_version_id=first.version.version_id
        )


def test_an_opened_builder_takes_the_name_the_record_is_stored_under(
    workflows: ProjectWorkflows,
) -> None:
    """A rename writes no version, so the code still names the old workflow. A builder
    under that old name would send the next save to the old name."""
    first = workflows.add(_build(), title="First")
    workflows.rename(_NAME, to_name=_MOVED, expected_version_id=first.version.version_id)

    read = workflows.open(_MOVED)
    saved = workflows.save(
        read.workflow, title="Renamed", expected_version_id=read.version.version_id
    )

    assert read.workflow._graph.name == _MOVED
    assert (saved.key.name, saved.version.version_number) == (_MOVED, 2)
    assert workflows.read_code(_MOVED).startswith("# raise_gas_fast.py")


def test_open_of_code_that_no_longer_parses_raises_and_read_code_answers_the_text(
    workflows: ProjectWorkflows,
) -> None:
    """A step package gone or changed leaves text the parser refuses. The version facts and
    the text still read, so the modeller can see what is stored (#1438, decision 11)."""
    first = workflows.add(_build(), title="First")
    stored_by_hand = "# raise_gas.py\nTARGET = 1\n"
    workflows.warehouse.save(
        WorkflowSave(key=first.key, code=stored_by_hand, title="By hand"),
        expected_version_id=first.version.version_id,
    )

    with pytest.raises(NotGeneratedCodeError):
        workflows.open(_NAME)

    assert workflows.read_code(_NAME) == stored_by_hand
    assert workflows.get_record(_NAME).version.title == "By hand"


def test_a_copy_onto_a_name_the_generated_module_already_uses_stores_nothing(
    workflows: ProjectWorkflows,
) -> None:
    """The module imports the ``load`` step, so a workflow of that name would be a function
    named ``load`` beside that import, and the parser would refuse the stored text."""
    workflows.add(_build(), title="First")

    with pytest.raises(ReservedNameError):
        workflows.copy(_NAME, to_name="load")

    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record("load")


def test_a_save_of_a_step_that_no_entry_point_announces_is_refused(
    workflows: ProjectWorkflows,
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    """``open`` parses the stored text, and the parser refuses an import no entry point
    announces, so such a version could never be read back."""
    loose = build_step_module("loose_steps", _LOOSE_STEPS)
    built = (
        Workflow(_NAME).add_variable("start", float).add_step("add", loose.add_two, Var("start"))
    )

    with pytest.raises(UnknownStepError, match="'loose_steps'"):
        workflows.add(built, title="First")

    with pytest.raises(WorkflowNotFoundError):
        workflows.get_record(_NAME)


def test_the_editor_s_own_route_name_is_refused_for_a_stored_workflow(
    workflows: ProjectWorkflows,
) -> None:
    with pytest.raises(ReservedNameError):
        workflows.add(_build("new"), title="First")


def test_code_written_under_the_editor_s_route_name_still_reads_back(
    workflows: ProjectWorkflows,
) -> None:
    """The reservation holds where a stored name is made, not in the parser: a module
    written under that name before the reservation still opens and still runs."""
    del workflows

    graph = parse_generated_text(build_stored_module_text(_build("new")._graph))

    assert graph.name == "new"
