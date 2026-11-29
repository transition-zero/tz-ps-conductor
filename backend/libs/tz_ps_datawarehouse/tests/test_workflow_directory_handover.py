"""A project directory copied into another storage root opens its workflows and reads the
code of every version. That is why a file-backed adapter keeps the code beside the
document, and not in the object store."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from shutil import copytree

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_project_directory,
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
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.workflow_warehouse import WorkflowWarehouse
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave

_KEY = WorkflowKey("Demo", "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"

BuildWorkflows = Callable[[Path], WorkflowWarehouse]


def _open_json_root(root: Path) -> WorkflowWarehouse:
    projects = JsonProjectWarehouse(root, JsonNetworkWarehouse(root))
    return JsonWorkflowWarehouse(root, projects.exists, lambda project: None)


def _open_git_root(root: Path) -> WorkflowWarehouse:
    projects = GitJsonProjectWarehouse(root, GitJsonNetworkWarehouse(root))
    return GitJsonWorkflowWarehouse(root, projects.exists, lambda project: None)


@pytest.fixture(params=[_open_json_root, _open_git_root], ids=["json", "git"])
def open_root(request: pytest.FixtureRequest) -> BuildWorkflows:
    """Opens the workflow warehouse of one file-backed adapter under the given root."""
    built: BuildWorkflows = request.param
    return built


def _create_project(root: Path, open_root: BuildWorkflows) -> None:
    projects = (
        GitJsonProjectWarehouse(root, GitJsonNetworkWarehouse(root))
        if open_root is _open_git_root
        else JsonProjectWarehouse(root, JsonNetworkWarehouse(root))
    )
    projects.create(ProjectModel(name=_KEY.project))


def test_a_copied_project_directory_reads_the_code_of_every_version(
    tmp_path: Path, open_root: BuildWorkflows
) -> None:
    # Arrange
    source = tmp_path / "source"
    destination = tmp_path / "destination"
    source.mkdir()
    destination.mkdir()
    _create_project(source, open_root)
    workflows = open_root(source)
    first = workflows.add(WorkflowSave(key=_KEY, code=_FIRST_CODE, title="First"))
    second = workflows.save(
        WorkflowSave(key=_KEY, code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    # Act
    copytree(
        build_project_directory(source, _KEY.project),
        build_project_directory(destination, _KEY.project),
    )
    copied = open_root(destination)

    # Assert
    assert [record.key for record in copied.list()] == [_KEY]
    assert copied.get(_KEY).version.version_id == second.version.version_id
    assert copied.read_code(_KEY) == _SECOND_CODE
    assert copied.read_code(_KEY, version_id=first.version.version_id) == _FIRST_CODE
    assert [version.version_number for version in copied.list_versions(_KEY)] == [1, 2]
