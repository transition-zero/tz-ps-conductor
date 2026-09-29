from __future__ import annotations

from pathlib import Path
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    RunRequest,
    StorageConfig,
    UnknownResultError,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound import _git_rename, _json_rename
from tz_ps_models import OBJECTIVE, NetworkKey, NetworkModel, NetworkRef, ProjectModel
from tz_ps_ports import (
    Executor,
    NetworkHandover,
    SolveAttempt,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

RENAMED = NetworkKey(project="zenith", name="baseline")


class _CountingSolver:
    """Each solve reports the next objective, so a result says which solve it came from."""

    framework = "faux"

    def __init__(self) -> None:
        self._solved = 0

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self._solved += 1
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: self._solved})


class _Backend(NamedTuple):
    warehouse: Warehouse
    keeps_every_version: bool


@pytest.fixture(params=[WarehouseKind.NON_VERSIONED, WarehouseKind.GIT], ids=["json", "git"])
def backend(request: pytest.FixtureRequest, tmp_path: Path) -> _Backend:
    kind: WarehouseKind = request.param
    warehouse = build_warehouse(StorageConfig(root_path=str(tmp_path), warehouse_kind=kind))
    return _Backend(warehouse, keeps_every_version=kind is WarehouseKind.GIT)


@pytest.fixture
def runner(backend: _Backend, run_store: DurableRunStore, runner_executor: Executor) -> Runner:
    store = InMemoryObjectStore()
    solvers = SolverRegistry(SolverDependencies(object_store=store))
    solvers.add_solver(_CountingSolver())
    return Runner(
        run_store=run_store,
        networks=backend.warehouse.networks,
        projects=backend.warehouse.projects,
        executor=runner_executor,
        handover=HandoverSpace(store),
        solvers=solvers,
    )


class _Solved(NamedTuple):
    run_id: str
    job_id: str
    attempt: SolveAttempt


def _store_the_baseline(warehouse: Warehouse, project: str = "acme") -> NetworkRef:
    warehouse.projects.create(ProjectModel(name=project))
    version = warehouse.networks.add(
        NetworkModel(project_name=project, name="baseline", framework_name="faux"),
        "create network",
    )
    return NetworkRef(project=project, name="baseline", version_id=version.version_id)


def _solve(runner: Runner, network: NetworkRef) -> _Solved:
    submission = runner.runs.submit(RunRequest(network=network))
    attempt = runner.worker.solve(SolveTask(submission.job_id, network, {}, 1))
    assert attempt.outcome.is_success
    return _Solved(submission.run_id, submission.job_id, attempt)


def _publish(runner: Runner, solved: _Solved) -> None:
    runner.worker.record_outcome(
        solved.job_id, runner.worker.publish(solved.job_id, solved.attempt)
    )


def _solve_and_publish(runner: Runner, network: NetworkRef) -> str:
    solved = _solve(runner, network)
    _publish(runner, solved)
    return solved.run_id


def _read_objective(runner: Runner, run_id: str) -> Any:
    return runner.get_result(run_id).attribute(OBJECTIVE)


class TestAResultReadAfterARename:
    def test_a_run_solved_before_the_rename_answers(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        objective = _read_objective(runner, run_id)

        # Assert
        assert objective == 1

    def test_a_run_naming_no_version_finds_the_one_it_authored_under_the_new_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        published = runner.worker.publish(solved.job_id, solved.attempt)
        runner.record_outcome(solved.job_id, published.outcome)
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        if not backend.keeps_every_version:
            with pytest.raises(UnknownResultError):
                runner.get_result(solved.run_id)
            return
        objective = _read_objective(runner, solved.run_id)

        # Assert
        assert objective == 1

    def test_chained_renames_answer_from_the_last_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")
        backend.warehouse.projects.rename("zenith", "apex")

        # Act
        objective = _read_objective(runner, run_id)

        # Assert
        assert objective == 1

    def test_a_reused_name_keeps_each_run_on_the_project_it_was_solved_in(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        old_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")
        new_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        objectives = (_read_objective(runner, old_run), _read_objective(runner, new_run))

        # Assert
        assert objectives == (1, 2)


class TestAPublishAfterARename:
    def test_the_version_lands_under_the_new_name_and_the_run_names_it(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        assert authored is not None
        read = backend.warehouse.networks.get_version(RENAMED, version_id=authored)
        assert read.network.metadata[OBJECTIVE] == 1

    def test_the_version_is_current_only_on_a_backend_keeping_no_history(
        self, runner: Runner, backend: _Backend
    ) -> None:
        """On git the rename commit moved the tip the run built on, so its version stays
        in history; on JSON the last write wins."""
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        current = backend.warehouse.networks.get_version(RENAMED).version.version_id
        assert authored is not None
        assert (current == authored) is not backend.keeps_every_version

    def test_a_reused_name_leaves_the_new_project_untouched(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")
        fresh = _store_the_baseline(backend.warehouse)

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        assert authored is not None
        read = backend.warehouse.networks.get_version(RENAMED, version_id=authored)
        assert read.network.metadata[OBJECTIVE] == 1
        reused = backend.warehouse.networks.get_version(NetworkKey(project="acme", name="baseline"))
        assert reused.version.version_id == fresh.version_id
        assert OBJECTIVE not in reused.network.metadata

    def test_a_publish_that_resolved_the_old_name_before_the_rename_retries_under_the_new(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        networks = backend.warehouse.networks
        update = networks.update
        renamed: list[bool] = []

        def rename_then_update(key: NetworkKey, *args: Any, **kwargs: Any) -> Any:
            if not renamed:
                renamed.append(True)
                backend.warehouse.projects.rename("acme", "zenith")
            return update(key, *args, **kwargs)

        monkeypatch.setattr(networks, "update", rename_then_update)

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        assert authored is not None
        read = networks.get_version(RENAMED, version_id=authored)
        assert read.network.metadata[OBJECTIVE] == 1


def _solve_while_renaming(
    runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
) -> _Solved:
    """Submits and solves inside the rename, after its alias is stamped and before the
    old name stops being readable."""
    network = _store_the_baseline(backend.warehouse)
    solved: list[_Solved] = []
    module, name = (
        (_git_rename, "_update_every_ref")
        if backend.keeps_every_version
        else (_json_rename, "hold_every_network_and_the_aliases")
    )
    step = getattr(module, name)

    def solve_then_step(*args: Any, **kwargs: Any) -> Any:
        if not solved:
            solved.append(_solve(runner, network))
        return step(*args, **kwargs)

    monkeypatch.setattr(module, name, solve_then_step)
    backend.warehouse.projects.rename("acme", "zenith")
    monkeypatch.undo()
    return solved[0]


class TestARunSubmittedWhileARenameIsUnderWay:
    def test_its_publish_lands_under_the_new_name(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        solved = _solve_while_renaming(runner, backend, monkeypatch)

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        assert authored is not None
        read = backend.warehouse.networks.get_version(RENAMED, version_id=authored)
        assert read.network.metadata[OBJECTIVE] == 1

    def test_its_result_answers(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        solved = _solve_while_renaming(runner, backend, monkeypatch)
        _publish(runner, solved)

        # Act
        objective = _read_objective(runner, solved.run_id)

        # Assert
        assert objective == 1

    def test_a_run_of_a_project_that_reused_the_name_does_not_follow_the_alias(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        _store_the_baseline(backend.warehouse)
        backend.warehouse.projects.rename("acme", "zenith")
        before = backend.warehouse.networks.get_version(RENAMED).version.version_id
        reused = _store_the_baseline(backend.warehouse)
        solved = _solve(runner, reused)
        backend.warehouse.networks.delete(NetworkKey(project="acme", name="baseline"))

        # Act
        _publish(runner, solved)

        # Assert
        assert runner.get_run(solved.run_id).output_version_id is None
        assert backend.warehouse.networks.get_version(RENAMED).version.version_id == before
