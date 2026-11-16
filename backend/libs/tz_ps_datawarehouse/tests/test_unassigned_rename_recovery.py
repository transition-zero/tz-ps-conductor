from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import ProjectAlreadyExistsError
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


def _get(projects: ProjectWarehouse) -> None:
    projects.get("")


def _list(projects: ProjectWarehouse) -> None:
    projects.list()


def _update(projects: ProjectWarehouse) -> None:
    projects.update(ProjectModel(name="", description="edited"))


def _create(projects: ProjectWarehouse) -> None:
    with pytest.raises(ProjectAlreadyExistsError):
        projects.create(ProjectModel(name=""))


def _delete(projects: ProjectWarehouse) -> None:
    projects.delete("")


_THEN_A_CALL_MEETS_IT = {
    "get": _get,
    "list": _list,
    "update": _update,
    "create": _create,
    "delete": _delete,
}


class TestACallMeetingARenameOfTheUnassignedProjectStoppedAfterItsSourceWasRemoved:
    @pytest.fixture(params=list(_AFTER_THE_SOURCE_IS_GONE))
    def stopped(self, request: pytest.FixtureRequest, tmp_path: Path) -> _Stopped:
        """Built before the stop, so it plays a process that never rolled the rename forward."""
        stop = _AFTER_THE_SOURCE_IS_GONE[str(request.param)]
        projects = stop.build(tmp_path)
        projects.update(ProjectModel(name="", description=DESCRIPTION))
        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(stop.owner, stop.name, _stop)
            with pytest.raises(OSError):
                projects.rename("", LEGACY)
        return _Stopped(projects, lambda: stop.build(tmp_path))

    @pytest.mark.parametrize("call", list(_THEN_A_CALL_MEETS_IT))
    def test_the_destination_keeps_its_description_and_creation_time(
        self, stopped: _Stopped, call: str
    ) -> None:
        # Arrange
        before = stopped.projects.get(LEGACY)

        # Act
        _THEN_A_CALL_MEETS_IT[call](stopped.projects)

        # Assert
        after = stopped.reopen().get(LEGACY)
        assert after.project.description == DESCRIPTION
        assert after.created_at == before.created_at


class TestARenameStoppingWhileAGetWaitsForTheRecordLock:
    @pytest.mark.parametrize("stop", list(_AFTER_THE_SOURCE_IS_GONE))
    def test_the_destination_keeps_its_description_and_creation_time(
        self, stop: str, tmp_path: Path
    ) -> None:
        # Arrange
        stopping = _AFTER_THE_SOURCE_IS_GONE[stop]
        projects = stopping.build(tmp_path)
        projects.update(ProjectModel(name="", description=DESCRIPTION))
        with pytest.MonkeyPatch.context() as patched:
            patched.setattr(stopping.owner, stopping.name, _stop)
            with pytest.raises(OSError):
                projects.rename("", LEGACY)
        before = projects.get(LEGACY)
        finish = projects._finish_every_pending_rename  # type: ignore[attr-defined]
        scans: list[None] = []

        def _scan_found_nothing(*names: str) -> None:
            if scans:
                finish(*names)
            scans.append(None)

        # Act
        with pytest.MonkeyPatch.context() as patched:
            patched.setattr(projects, "_finish_every_pending_rename", _scan_found_nothing)
            projects.get("")

        # Assert
        after = stopping.build(tmp_path).get(LEGACY)
        assert after.project.description == DESCRIPTION
        assert after.created_at == before.created_at
