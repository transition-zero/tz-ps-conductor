"""The project-existence check and lock the network adapters use to guard a create."""

from __future__ import annotations

from pathlib import Path

from tz_ps_datawarehouse import GitJSONNetworkWarehouse, GitJSONProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound import _project_gate
from tz_ps_models import ProjectModel


class TestRefNames:
    def test_ref_names_are_unchanged_by_the_move(self) -> None:
        # Pinned as literals, not against the adapter: both now delegate here, so
        # comparing them would pass even if the format changed and orphaned every
        # ref in an existing warehouse.
        assert _project_gate.projects_ref() == "refs/tz-ps-warehouse/projects/"
        assert (
            _project_gate.project_current_ref("abc") == "refs/tz-ps-warehouse/projects/abc/current"
        )

    def test_the_adapter_still_answers_the_same_names(self) -> None:
        assert GitJSONProjectWarehouse.projects_ref() == _project_gate.projects_ref()
        assert GitJSONProjectWarehouse.project_current_ref("abc") == (
            _project_gate.project_current_ref("abc")
        )


class TestGitProjectExists:
    def test_agrees_with_the_adapter(self, tmp_path: Path) -> None:
        projects = GitJSONProjectWarehouse(tmp_path, GitJSONNetworkWarehouse(tmp_path))
        projects.create(ProjectModel(name="acme"))

        assert _project_gate.git_project_exists(tmp_path, "acme") is True
        assert _project_gate.git_project_exists(tmp_path, "ghost") is False

    def test_the_reserved_unassigned_project_always_exists(self, tmp_path: Path) -> None:
        assert _project_gate.git_project_exists(tmp_path, "") is True


class TestJsonProjectExists:
    def test_agrees_with_the_adapter(self, tmp_path: Path) -> None:
        from tz_ps_datawarehouse import JsonNetworkWarehouse, JsonProjectWarehouse

        projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        projects.create(ProjectModel(name="acme"))

        assert _project_gate.json_project_exists(tmp_path, "acme") is True
        assert _project_gate.json_project_exists(tmp_path, "ghost") is False

    def test_the_reserved_unassigned_project_always_exists(self, tmp_path: Path) -> None:
        assert _project_gate.json_project_exists(tmp_path, "") is True


class TestProjectLock:
    def test_is_reentrant_for_one_path(self, tmp_path: Path) -> None:
        # The project adapter already holds this lock around a create; the network
        # adapter's `add` takes it again from inside. Both must not deadlock.
        with (
            _project_gate.project_lock(tmp_path, "acme"),
            _project_gate.project_lock(tmp_path, "acme"),
        ):
            pass
