"""A copy of a project directory carries the workflows in it, and their code."""

from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

import pytest
from pytest_bdd import given, then, when
from tz_ps_models import VersionId
from tz_ps_workflow import ProjectWorkflows, Var, Workflow
from tz_ps_workflow.steps import load

from tests.steps.api_client import build_config, use_storage
from tz_ps_conductor.project import Project

_PROJECT: Final = "Demo"
_WORKFLOW: Final = "raise-gas"


@dataclass
class _CopiedProject:
    """The two roots, and what the original workflow held, so the copy is read against
    it rather than against a literal."""

    second_root: Path
    first_version_id: VersionId = field(default=VersionId.LATEST)
    current_version_id: VersionId = field(default=VersionId.LATEST)
    code_of_each_version: dict[VersionId, str] = field(default_factory=dict)


@pytest.fixture()
def copied_project_context(tmp_path: Path) -> _CopiedProject:
    return _CopiedProject(second_root=tmp_path / "second")


def _use_root(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    root: Path,
) -> None:
    """The scenario names its warehouse by what it keeps, so the backend comes from the
    fixture and only the root is laid over it."""
    config = build_config(storage_by_backend["unversioned"], {"storage": {"root_path": str(root)}})
    use_storage(monkeypatch, config["storage"])  # type: ignore[arg-type]


def _build_workflow(step_id: str) -> Workflow:
    return (
        Workflow(_WORKFLOW)
        .add_network_variable("base", framework="pypsa")
        .add_step(step_id, load, Var("base"))
    )


@given("an unversioned warehouse holding a project whose workflow has two versions")
def _(
    copied_project_context: _CopiedProject,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    tmp_path: Path,
) -> None:
    _use_root(monkeypatch, storage_by_backend, tmp_path / "first")
    Project.create(_PROJECT)
    workflows = ProjectWorkflows.get(_PROJECT)
    first = workflows.add(_build_workflow("load"), title="First")
    second = workflows.save(
        _build_workflow("load-again"),
        title="Second",
        expected_version_id=first.version.version_id,
    )
    copied_project_context.first_version_id = first.version.version_id
    copied_project_context.current_version_id = second.version.version_id
    copied_project_context.code_of_each_version = {
        version.version_id: workflows.read_code(_WORKFLOW, version_id=version.version_id)
        for version in (first.version, second.version)
    }


@when("the project directory is copied into a second storage root")
def _(
    copied_project_context: _CopiedProject,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    tmp_path: Path,
) -> None:
    """The projects directory alone, as a person copying their work would take it: the
    runs database and the object store are left behind."""
    second_root = copied_project_context.second_root
    shutil.copytree(tmp_path / "first" / "projects", second_root / "projects")
    _use_root(monkeypatch, storage_by_backend, second_root)


@then("the workflow of the copy opens, and reads back the code of its current version")
def _(copied_project_context: _CopiedProject) -> None:
    current = copied_project_context.current_version_id
    workflows = ProjectWorkflows.get(_PROJECT)
    stored = workflows.open(_WORKFLOW)

    assert stored.version_count == 2
    # The version the copy reads as current, named here: a read that answered the first
    # version would otherwise match the code looked up beside it.
    assert stored.version.version_id == current
    assert workflows.read_code(_WORKFLOW) == copied_project_context.code_of_each_version[current]


@then("the workflow of the copy reads back the code of its first version")
def _(copied_project_context: _CopiedProject) -> None:
    first = copied_project_context.first_version_id

    answered = ProjectWorkflows.get(_PROJECT).read_code(_WORKFLOW, version_id=first)

    assert answered == copied_project_context.code_of_each_version[first]
