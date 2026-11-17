from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import ProjectNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git_rename, _json_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse
from tz_ps_models import ProjectModel

LEGACY = "Legacy"
DESCRIPTION = "the data from before projects"


class _Stopped(NamedTuple):
    projects: ProjectWarehouse
    reopen: Callable[[], ProjectWarehouse]


class _Stop(NamedTuple):
    build: Callable[[Path], ProjectWarehouse]
    owner: object
    name: str


def _build_json(root: Path) -> ProjectWarehouse:
    return JsonProjectWarehouse(root, JsonNetworkWarehouse(root))


def _build_git(root: Path) -> ProjectWarehouse:
    return GitJsonProjectWarehouse(root, GitJsonNetworkWarehouse(root))


_AFTER_THE_SOURCE_IS_GONE = {
    "json, before the alias": _Stop(_build_json, _json_rename, "add_alias"),
    "git, before the restamp": _Stop(_build_git, _json_rename, "replace_alias"),
    "git, before the restamp is recorded": _Stop(_build_git, _git_rename, "_record_the_restamp"),
}


def _stop(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


class TestACallMeetingARenameOfTheUnassignedProjectStoppedAfterItsSourceWasRemoved:
    @pytest.fixture(params=list(_AFTER_THE_SOURCE_IS_GONE))
    def stopped(self, request: pytest.FixtureRequest, tmp_path: Path) -> _Stopped:
        """Built before the stop, so it plays a process that never rolled the rename forward."""
        stop = _AFTER_THE_SOURCE_IS_GONE[str(request.param)]
        projects = stop.build(tmp_path)
        projects.create(ProjectModel(name=""))
        projects.update(ProjectModel(name="", description=DESCRIPTION))
        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(stop.owner, stop.name, _stop)
            with pytest.raises(OSError):
                projects.rename("", LEGACY)
        return _Stopped(projects, lambda: stop.build(tmp_path))

    def test_a_create_of_the_name_leaves_the_destination_its_description_and_creation_time(
        self, stopped: _Stopped
    ) -> None:
        # Arrange
        before = stopped.projects.get(LEGACY)

        # Act
        stopped.projects.create(ProjectModel(name=""))

        # Assert
        after = stopped.reopen().get(LEGACY)
        assert after.project.description == DESCRIPTION
        assert after.created_at == before.created_at

    def test_a_get_of_the_name_writes_no_project_for_it(self, stopped: _Stopped) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            stopped.projects.get("")

        # Assert
        reopened = stopped.reopen()
        assert not reopened.exists("")
        assert reopened.get(LEGACY).project.description == DESCRIPTION
