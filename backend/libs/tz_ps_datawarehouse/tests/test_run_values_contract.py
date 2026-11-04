"""What every NetworkWarehouse does with the run values a solve hands over."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ConstraintsChange,
    NetworkWarehouse,
    ProjectWarehouse,
    RunValuesNotKeptError,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    RunAttempt,
    RunValueKind,
    RunValueName,
    VersionId,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")

ROWS = [
    ("measure", "supply", "Generator", "gas", None, 900.0),
    ("measure", "supply", "Generator", "gas", 0, 500.0),
    ("measure", "supply", "Generator", "gas", 1, 400.0),
    ("measure", "capex", "Generator", "gas", None, 1000.0),
]

NAMES = [
    RunValueName(RunValueKind.MEASURE, "capex"),
    RunValueName(RunValueKind.MEASURE, "supply"),
]


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _solve(
    stored: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    run_values: list[tuple[Any, ...]] | None = ROWS,
) -> VersionInfo:
    parent = stored.get_record(KEY).version.version_id
    solved = build_solved_handover(status=NetworkStatus.SUCCEEDED, run_values=run_values)
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
        "results",
        parent_version_id=parent,
    )


def test_the_warehouse_says_whether_it_keeps_run_values(
    networks: NetworkWarehouse, keeps_run_values: bool
) -> None:
    assert networks.keeps_run_values is keeps_run_values


class TestABackendThatKeepsNone:
    @pytest.fixture(autouse=True)
    def _only_without_run_values(self, keeps_run_values: bool) -> None:
        if keeps_run_values:
            pytest.skip("this backend keeps run values")

    def test_a_read_of_them_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(RunValuesNotKeptError):
            stored.list_run_value_names(KEY)


@pytest.mark.usefixtures("needs_series")
class TestABackendThatKeepsThem:
    @pytest.fixture(autouse=True)
    def _only_with_run_values(self, keeps_run_values: bool) -> None:
        if not keeps_run_values:
            pytest.skip("this backend keeps no run values")

    def test_a_solve_s_version_holds_the_names_it_handed_over(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == NAMES

    def test_the_current_version_is_read_by_default(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        _solve(stored, build_solved_handover)

        assert stored.list_run_value_names(KEY) == NAMES

    def test_a_version_no_solve_wrote_holds_none(self, stored: NetworkWarehouse) -> None:
        assert stored.list_run_value_names(KEY) == []

    def test_a_solve_whose_handover_holds_no_run_values_holds_none(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover, run_values=None)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == []

    @pytest.mark.parametrize(
        "content",
        [
            None,
            ConstraintsChange(()),
            NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        ],
        ids=["no-content", "constraints", "whole-model"],
    )
    def test_an_edit_after_the_solve_holds_none(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        content: ConstraintsChange | NetworkModel | None,
    ) -> None:
        _solve(stored, build_solved_handover)

        stored.update(KEY, content, "an edit", status=NetworkStatus.NOT_RUN)

        assert stored.list_run_value_names(KEY) == []

    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.list_run_value_names(KEY, version_id=VersionId("0" * 40))

    def test_they_follow_the_network_through_a_rename(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        renames_networks: bool,
    ) -> None:
        if not renames_networks:
            pytest.skip("this backend renames no network")
        _solve(stored, build_solved_handover)

        stored.rename(KEY, "renamed")

        assert stored.list_run_value_names(NetworkKey(project="acme", name="renamed")) == NAMES

    def test_they_follow_the_network_through_its_project_s_rename(
        self,
        stored: NetworkWarehouse,
        projects: ProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        _solve(stored, build_solved_handover)

        projects.rename(KEY.project, "acme-renamed")

        assert stored.list_run_value_names(NetworkKey(project="acme-renamed", name=KEY.name)) == (
            NAMES
        )


class TestAVersionHistory:
    @pytest.fixture(autouse=True)
    def _only_with_history(self, keeps_every_version: bool, keeps_run_values: bool) -> None:
        if not (keeps_every_version and keeps_run_values):
            pytest.skip("this backend keeps one version or no run values")

    def test_the_solve_s_version_keeps_them_after_an_edit(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        stored.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == NAMES
