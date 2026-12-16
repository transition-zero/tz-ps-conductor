from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import (
    CorruptRecordError,
    DuckdbLimits,
    DurableRunStore,
    RunFilter,
    RunRequest,
    RunSubmission,
    StorageConfig,
    UnknownResultError,
    Warehouse,
    WarehouseKind,
    build_solved_network_writer,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _json_network_rename,
    _json_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_network_rename import (
    NetworkRenameIntent,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    list_network_record_paths,
)
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    OBJECTIVE,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    JobStatus,
    NetworkAlias,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    ProjectModel,
    Run,
    StoredVersionInput,
)
from tz_ps_ports import (
    Executor,
    NetworkHandover,
    SolveAttempt,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_testing.handover_keys import build_handover_keys
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover
from tz_ps_testing.warehouses import build_warehouse_dependencies

RENAMED = NetworkKey(project="zenith", name="baseline")
NETWORK_RENAMED = NetworkKey(project="acme", name="central")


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
    warehouse = build_warehouse(
        build_warehouse_dependencies(StorageConfig(root_path=str(tmp_path), warehouse_kind=kind))
    )
    return _Backend(warehouse, keeps_every_version=kind is WarehouseKind.GIT)


def _build_runner(
    warehouse: Warehouse,
    run_store: DurableRunStore,
    executor: Executor,
    space: HandoverSpace,
) -> Runner:
    solvers = SolverRegistry(SolverDependencies(object_store=space.object_store))
    solvers.add_solver(_CountingSolver())
    return Runner(
        run_store=run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=executor,
        handover=space,
        solvers=solvers,
    )


@pytest.fixture
def runner(
    backend: _Backend,
    run_store: DurableRunStore,
    runner_executor: Executor,
    handover_writer: SolvedNetworkWriter,
) -> Runner:
    space = HandoverSpace(InMemoryObjectStore(), handover_writer)
    return _build_runner(backend.warehouse, run_store, runner_executor, space)


class _Solved(NamedTuple):
    run_id: str
    job_id: str
    attempt: SolveAttempt


OLD_KEY = NetworkKey(project="acme", name="baseline")


def _store_the_baseline(warehouse: Warehouse, project: str = "acme") -> NetworkRef:
    warehouse.projects.create(ProjectModel(name=project))
    version = warehouse.networks.add(
        NetworkModel(project_name=project, name="baseline", framework_name="faux"),
        "create network",
    )
    return NetworkRef(project=project, name="baseline", version_id=version.version_id)


def _solve(runner: Runner, network: NetworkRef) -> _Solved:
    submission = runner.runs.submit(
        RunRequest(
            method="optimize", input=StoredVersionInput(network=network), target=NewVersionTarget()
        )
    )
    attempt = runner.worker.solve(
        SolveTask(submission.job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1)
    )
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
    def test_a_run_naming_no_version_finds_the_one_it_authored_under_the_new_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        published = runner.worker.publish(solved.job_id, solved.attempt)
        runner.record_outcome(solved.job_id, published.outcome)
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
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


class TestAResultReadAfterANetworkRename:
    def test_a_run_solved_before_the_rename_answers(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        objective = _read_objective(runner, run_id)

        # Assert
        assert objective == 1

    def test_a_network_rename_then_a_project_rename_answer_from_both_new_names(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        objective = _read_objective(runner, run_id)

        # Assert
        assert objective == 1

    def test_a_reused_name_keeps_each_run_on_the_network_it_was_solved_in(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        old_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        reused = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        new_run = _solve_and_publish(
            runner, NetworkRef(project="acme", name="baseline", version_id=reused.version_id)
        )

        # Act
        objectives = (_read_objective(runner, old_run), _read_objective(runner, new_run))

        # Assert
        assert objectives == (1, 2)


class TestASolveAcrossANetworkRename:
    def test_a_publish_after_the_rename_lands_under_the_new_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        _publish(runner, solved)

        # Assert
        authored = runner.get_run(solved.run_id).output_version_id
        assert authored is not None
        read = backend.warehouse.networks.get_version(NETWORK_RENAMED, version_id=authored)
        assert read.network.metadata[OBJECTIVE] == 1

    def test_a_solve_that_starts_after_the_rename_reads_the_renamed_network(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        network = _store_the_baseline(backend.warehouse)
        submission = runner.runs.submit(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=network),
                target=NewVersionTarget(),
            )
        )
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        attempt = runner.worker.solve(
            SolveTask(
                submission.job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1
            )
        )

        # Assert
        assert attempt.outcome.is_success


def _list_run_ids(runner: Runner, project: str, network: str | None = None) -> list[str]:
    listed = runner.list_runs(RunFilter(project=project, network=network))
    assert runner.read_run_count(RunFilter(project=project, network=network)) == len(listed)
    return [view.run.run_id for view in listed]


class TestAListingAfterARename:
    def test_a_network_s_earlier_runs_are_listed_under_its_new_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        listed = _list_run_ids(runner, "acme", "central")

        # Assert
        assert listed == [run_id]
        assert _list_run_ids(runner, "acme", "baseline") == []

    def test_a_project_s_earlier_runs_are_listed_under_its_new_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        by_network = _list_run_ids(runner, "zenith", "baseline")
        by_project = _list_run_ids(runner, "zenith")

        # Assert
        assert by_network == [run_id]
        assert by_project == [run_id]
        assert _list_run_ids(runner, "acme") == []

    def test_a_project_rename_after_a_network_rename_lists_under_both_new_names(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        listed = _list_run_ids(runner, "zenith", "central")

        # Assert
        assert listed == [run_id]

    def test_a_network_rename_after_a_project_rename_lists_under_both_new_names(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")
        backend.warehouse.networks.rename(RENAMED, "central")

        # Act
        listed = _list_run_ids(runner, "zenith", "central")

        # Assert
        assert listed == [run_id]

    def test_chained_network_renames_list_under_the_last_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.networks.rename(NETWORK_RENAMED, "apex")

        # Act
        listed = _list_run_ids(runner, "acme", "apex")

        # Assert
        assert listed == [run_id]
        assert _list_run_ids(runner, "acme", "central") == []

    def test_a_network_that_reuses_the_old_name_does_not_claim_the_earlier_runs(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        old_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        reused = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        new_run = _solve_and_publish(
            runner, NetworkRef(project="acme", name="baseline", version_id=reused.version_id)
        )

        # Act
        listed = (
            _list_run_ids(runner, "acme", "central"),
            _list_run_ids(runner, "acme", "baseline"),
        )

        # Assert
        assert listed == ([old_run], [new_run])

    def test_a_rename_and_its_reverse_list_every_run_under_the_first_name(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        first = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.networks.rename(NETWORK_RENAMED, "baseline")
        second = _solve_and_publish(
            runner,
            NetworkRef(
                project="acme",
                name="baseline",
                version_id=backend.warehouse.networks.get_record(OLD_KEY).version.version_id,
            ),
        )

        # Act
        listed = _list_run_ids(runner, "acme", "baseline")

        # Assert
        assert listed == [second, first]


def _wait_for_a_later_second() -> None:
    """A git warehouse dates a network's creation to the whole second, so a network made
    in the run's own second reads as created before it."""
    time.sleep(1.0 - time.time() % 1.0 + 0.01)


def _find_current_reference(runner: Runner, run_id: str) -> NetworkRef | None:
    run = runner.get_run(run_id)
    return runner.read_run_networks([run]).find_current_reference(run)


class TestTheNetworkARunNames:
    def test_a_project_rename_answers_the_new_project(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("zenith", "baseline")

    def test_a_network_rename_answers_the_new_network(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "central")

    def test_a_rename_of_each_answers_both_new_names(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.projects.rename("acme", "zenith")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("zenith", "central")

    def test_chained_renames_answer_the_last_name(self, runner: Runner, backend: _Backend) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.networks.rename(NETWORK_RENAMED, "peak")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "peak")

    def test_a_rename_keeps_the_version_the_run_read(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        network = _store_the_baseline(backend.warehouse)
        run_id = _solve_and_publish(runner, network)
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "central")
        assert named.version_id == network.version_id

    def test_no_rename_answers_the_name_the_run_was_submitted_under(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "baseline")

    def test_a_reused_name_leaves_each_run_naming_its_own_network(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        old_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        reused = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        new_run = _solve_and_publish(
            runner, NetworkRef(project="acme", name="baseline", version_id=reused.version_id)
        )

        # Act
        named = (_find_current_reference(runner, old_run), _find_current_reference(runner, new_run))

        # Assert
        assert [None if ref is None else (ref.project, ref.name) for ref in named] == [
            ("acme", "central"),
            ("acme", "baseline"),
        ]

    def test_a_name_a_new_network_took_from_a_deleted_one_is_not_followed(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.delete(OLD_KEY)
        _wait_for_a_later_second()
        reused = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        assert reused is not None
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "baseline")

    def test_a_name_an_older_network_was_renamed_into_is_not_followed(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        network = _store_the_baseline(backend.warehouse)
        # Older than the run, so the creation time of the name's holder says nothing.
        backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="spare", framework_name="faux"),
            "create network",
        )
        run_id = _solve_and_publish(runner, network)
        backend.warehouse.networks.delete(OLD_KEY)
        backend.warehouse.networks.rename(NetworkKey(project="acme", name="spare"), "baseline")
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "baseline")

    def test_a_network_renamed_and_then_deleted_answers_the_last_name_it_held(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")
        backend.warehouse.networks.delete(NETWORK_RENAMED)

        # Act
        named = _find_current_reference(runner, run_id)

        # Assert
        assert named is not None
        assert (named.project, named.name) == ("acme", "central")

    def test_a_run_of_a_handover_names_no_network(self, runner: Runner) -> None:
        # Arrange
        keys = HandoverKeys(
            topology=ObjectKey("handed/topology.parquet"), series=ObjectKey("handed/series.parquet")
        )
        run = Run(
            run_id="handed-over",
            input=HandoverInput(framework="faux", keys=keys),
            target=HandoverTarget(keys=keys),
            method="optimize",
            created_at=datetime.now(UTC),
        )

        # Act
        named = runner.read_run_networks([run]).find_current_reference(run)

        # Assert
        assert named is None


def _redeliver_without_its_version(runner: Runner, solved: _Solved) -> None:
    published = runner.worker.publish(solved.job_id, solved.attempt)
    runner.record_outcome(solved.job_id, published.outcome)


class TestARedeliveredCompletion:
    def test_it_answers_the_results_the_run_wrote(self, runner: Runner, backend: _Backend) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        _redeliver_without_its_version(runner, solved)

        # Act
        objective = _read_objective(runner, solved.run_id)

        # Assert
        assert runner.get_run(solved.run_id).output_version_id is None
        assert objective == 1

    def test_after_an_edit_it_answers_only_where_the_run_s_version_is_kept(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        solved = _solve(runner, _store_the_baseline(backend.warehouse))
        _redeliver_without_its_version(runner, solved)
        edit = NetworkModel(project_name="acme", name="baseline", framework_name="faux")
        backend.warehouse.networks.update(edit.network_key, edit, "an edit after the solve")

        # Act / Assert
        if backend.keeps_every_version:
            assert _read_objective(runner, solved.run_id) == 1
            return
        with pytest.raises(UnknownResultError):
            runner.get_result(solved.run_id)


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


_HELD_SECONDS = 10.0


@contextmanager
def _the_rename_paused_before_it_moves_the_networks(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[threading.Event]:
    """Both adapters list the old project's networks through ``_json_rename`` before
    moving them. JSON has not locked them yet; git is in its mirror step and already holds
    its own locks, but a git read takes none, so the old name stays readable on both.
    Released on exit, so a failed assertion leaves nothing waiting."""
    paused, release = threading.Event(), threading.Event()

    def pausing_listing(root: Path, project: str | None = None) -> list[Path]:
        if not paused.is_set():
            paused.set()
            release.wait(timeout=_HELD_SECONDS)
        return list_network_record_paths(root, project)

    monkeypatch.setattr(_json_rename, "list_network_record_paths", pausing_listing)
    try:
        yield paused
    finally:
        release.set()


class TestARunSubmittedWhileARenameIsUnderWay:
    def test_a_run_solved_under_the_old_name_before_the_rename_moved_it_still_publishes(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        network = _store_the_baseline(backend.warehouse)
        with (
            ThreadPoolExecutor(max_workers=1) as pool,
            _the_rename_paused_before_it_moves_the_networks(monkeypatch) as paused,
        ):
            renaming = pool.submit(backend.warehouse.projects.rename, "acme", "zenith")
            assert paused.wait(timeout=_HELD_SECONDS), "the rename never reached the pause"
            solved = _solve(runner, network)

        renaming.result(timeout=_HELD_SECONDS)

        # Act
        _publish(runner, solved)

        # Assert
        assert runner.get_run(solved.run_id).output_version_id is not None
        assert _read_objective(runner, solved.run_id) == 1


class TestARunSubmittedWhileAGitNetworkRenameIsUnderWay:
    """Submitted after the rename took its locks, on a key read before it: a git read
    takes no lock, so that read could equally have come during the rename."""

    def test_its_solve_reads_the_renamed_network(
        self,
        tmp_path: Path,
        run_store: DurableRunStore,
        runner_executor: Executor,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        config = StorageConfig(root_path=str(tmp_path), warehouse_kind=WarehouseKind.GIT)
        warehouse = build_warehouse(build_warehouse_dependencies(config))
        space = HandoverSpace(InMemoryObjectStore(), build_solved_network_writer(config))
        runner = _build_runner(warehouse, run_store, runner_executor, space)
        network = _store_the_baseline(warehouse)
        write_intent = _json_network_rename.write_intent
        submitted: list[RunSubmission] = []

        def submit_then_write_intent(root: Path, intent: NetworkRenameIntent) -> None:
            submitted.append(
                runner.runs.submit(
                    RunRequest(
                        method="optimize",
                        input=StoredVersionInput(network=network),
                        target=NewVersionTarget(),
                    )
                )
            )
            write_intent(root, intent)

        monkeypatch.setattr(_json_network_rename, "write_intent", submit_then_write_intent)
        warehouse.networks.rename(OLD_KEY, "central")
        [submission] = submitted

        # Act
        attempt = runner.worker.solve(
            SolveTask(
                submission.job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1
            )
        )

        # Assert
        assert attempt.outcome.is_success


def _refuse(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


class TestAGitRenameStoppedBeforeItsRestamp:
    def test_a_run_solved_under_the_old_name_during_it_publishes_after_a_reopen(
        self,
        tmp_path: Path,
        run_store: DurableRunStore,
        runner_executor: Executor,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        config = StorageConfig(root_path=str(tmp_path), warehouse_kind=WarehouseKind.GIT)
        warehouse = build_warehouse(build_warehouse_dependencies(config))
        network = _store_the_baseline(warehouse)
        handovers = HandoverSpace(
            InMemoryObjectStore(), SolvedNetworkWriter(DuckdbLimits.build_default(tmp_path))
        )
        monkeypatch.setattr(_json_rename, "replace_alias", _refuse)
        with (
            ThreadPoolExecutor(max_workers=1) as pool,
            _the_rename_paused_before_it_moves_the_networks(monkeypatch) as paused,
        ):
            renaming = pool.submit(warehouse.projects.rename, "acme", "zenith")
            assert paused.wait(timeout=_HELD_SECONDS), "the rename never reached the pause"
            solved = _solve(
                _build_runner(warehouse, run_store, runner_executor, handovers), network
            )

        with pytest.raises(OSError):
            renaming.result(timeout=_HELD_SECONDS)
        monkeypatch.undo()
        reopened = _build_runner(
            build_warehouse(build_warehouse_dependencies(config)),
            run_store,
            runner_executor,
            handovers,
        )

        # Act
        _publish(reopened, solved)

        # Assert
        assert reopened.get_run(solved.run_id).output_version_id is not None
        assert _read_objective(reopened, solved.run_id) == 1


def _read_absent_run_ids(runner: Runner, *run_ids: str) -> set[str]:
    runs = [runner.get_run(run_id) for run_id in run_ids]
    networks = runner.read_run_networks(runs)
    return {run.run_id for run in runs if networks.is_network_absent(run)}


def _store_another_network(warehouse: Warehouse, name: str, project: str = "acme") -> NetworkRef:
    version = warehouse.networks.add(
        NetworkModel(project_name=project, name=name, framework_name="faux"), "create network"
    )
    return NetworkRef(project=project, name=name, version_id=version.version_id)


class TestARunWhoseNetworkIsAbsent:
    def test_the_read_is_batched_and_reads_no_network_record(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A client polls a page of runs every few seconds, so a record read for each
        network would put a warehouse query for each row of the page on every poll."""
        # Arrange
        first = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        second = _solve_and_publish(runner, _store_another_network(backend.warehouse, "coastal"))
        runs = [runner.get_run(first), runner.get_run(second)]
        records_read = 0
        reading = runner.networks.get_record

        def _counted(key: NetworkKey, **keywords: Any) -> Any:
            nonlocal records_read
            records_read += 1
            return reading(key, **keywords)

        monkeypatch.setattr(runner.networks, "get_record", _counted)

        # Act
        networks = runner.read_run_networks(runs)

        # Assert
        assert [networks.is_network_absent(run) for run in runs] == [False, False]
        assert records_read == 0

    def test_a_run_of_a_stored_network_is_not_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        absent = _read_absent_run_ids(runner, run_id)

        # Assert
        assert absent == set()

    def test_a_run_of_a_deleted_network_is_absent(self, runner: Runner, backend: _Backend) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        backend.warehouse.networks.delete(OLD_KEY)

        # Assert
        assert _read_absent_run_ids(runner, run_id) == {run_id}

    def test_a_run_of_a_network_a_project_cascade_deleted_is_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        backend.warehouse.projects.delete("acme", cascade=True)

        # Assert
        assert _read_absent_run_ids(runner, run_id) == {run_id}

    def test_a_run_of_a_network_whose_project_was_renamed_is_not_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        backend.warehouse.projects.rename("acme", "zenith")

        # Assert
        assert _read_absent_run_ids(runner, run_id) == set()

    def test_a_rename_read_failure_leaves_the_run_as_it_was(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.delete(OLD_KEY)

        def refuse(*_: object, **__: object) -> list[NetworkAlias]:
            raise CorruptRecordError("the warehouse cannot read the aliases")

        monkeypatch.setattr(runner.networks, "list_aliases", refuse)

        # Act
        absent = _read_absent_run_ids(runner, run_id)

        # Assert
        assert absent == set()

    def test_a_second_rename_read_that_fails_leaves_a_deleted_network_absent(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.delete(OLD_KEY)
        read_the_aliases = runner.networks.list_aliases
        reads = 0

        def refuse_the_second_read(*args: object, **kwargs: object) -> list[NetworkAlias]:
            nonlocal reads
            reads += 1
            if reads > 1:
                raise CorruptRecordError("the warehouse cannot read the aliases")
            return list(read_the_aliases())

        monkeypatch.setattr(runner.networks, "list_aliases", refuse_the_second_read)

        # Act
        absent = _read_absent_run_ids(runner, run_id)

        # Assert
        assert absent == {run_id}

    def test_a_rename_that_lands_during_the_read_leaves_the_run_as_it_was(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # The aliases are read once for the whole page, so a rename that commits after
        # that read leaves the run's key with no record while the read still answers it.
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        stale = list(backend.warehouse.networks.list_aliases())
        backend.warehouse.networks.rename(OLD_KEY, "central")
        read_the_aliases = runner.networks.list_aliases
        reads = 0

        def answer_the_stale_aliases_first(*args: object, **kwargs: object) -> list[NetworkAlias]:
            nonlocal reads
            reads += 1
            return stale if reads == 1 else list(read_the_aliases())

        monkeypatch.setattr(runner.networks, "list_aliases", answer_the_stale_aliases_first)

        # Act
        absent = _read_absent_run_ids(runner, run_id)

        # Assert
        assert absent == set()

    def test_a_network_made_again_under_the_name_leaves_the_earlier_run_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        old_run = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.delete(OLD_KEY)
        time.sleep(1.1)  # git dates a commit to the whole second
        remade = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        new_run = _solve_and_publish(
            runner, NetworkRef(project="acme", name="baseline", version_id=remade.version_id)
        )

        # Act
        absent = _read_absent_run_ids(runner, old_run, new_run)

        # Assert
        assert absent == {old_run}

    def test_a_run_of_a_renamed_network_is_not_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        # Act
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Assert
        assert _read_absent_run_ids(runner, run_id) == set()

    def test_a_run_of_a_network_renamed_then_deleted_is_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))
        backend.warehouse.networks.rename(OLD_KEY, "central")

        # Act
        backend.warehouse.networks.delete(NETWORK_RENAMED)

        # Assert
        assert _read_absent_run_ids(runner, run_id) == {run_id}

    def test_a_run_that_reads_a_handover_is_never_absent(self, runner: Runner) -> None:
        # Arrange
        submission = runner.runs.submit(
            RunRequest(
                method="optimize",
                input=HandoverInput(framework="faux", keys=build_handover_keys("in/one")),
                target=HandoverTarget(keys=build_handover_keys("out/one")),
            )
        )

        # Act
        absent = _read_absent_run_ids(runner, submission.run_id)

        # Assert
        assert absent == set()

    def test_a_storage_failure_leaves_the_run_as_it_was(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        run_id = _solve_and_publish(runner, _store_the_baseline(backend.warehouse))

        def refuse(*_: object, **__: object) -> NetworkRecord:
            raise CorruptRecordError("the warehouse cannot read the record")

        monkeypatch.setattr(runner.networks, "get_record", refuse)

        # Act
        absent = _read_absent_run_ids(runner, run_id)

        # Assert
        assert absent == set()

    def test_a_network_renamed_into_a_freed_name_leaves_the_earlier_run_absent(
        self, runner: Runner, backend: _Backend
    ) -> None:
        # The replacement is made before the run, so its creation time alone says nothing:
        # only the window in which it held the name tells the two networks apart.
        # Arrange
        backend.warehouse.projects.create(ProjectModel(name="acme"))
        backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="central", framework_name="faux"),
            "create network",
        )
        version = backend.warehouse.networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
            "create network",
        )
        old_run = _solve_and_publish(
            runner, NetworkRef(project="acme", name="baseline", version_id=version.version_id)
        )
        backend.warehouse.networks.delete(OLD_KEY)

        # Act
        backend.warehouse.networks.rename(NetworkKey(project="acme", name="central"), "baseline")

        # Assert
        assert _read_absent_run_ids(runner, old_run) == {old_run}


class TestTheLatestRunOfEachListedNetwork:
    def test_the_read_is_batched_and_reads_no_network_record(
        self, runner: Runner, backend: _Backend, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A listing holds each network's creation date already, so a read for each one
        would put a warehouse query for each row on every poll of the page."""
        # Arrange
        network = _store_the_baseline(backend.warehouse)
        _solve_and_publish(runner, network)
        listed = runner.networks.list_summaries(limit=10).items
        records_read = 0
        reading = runner.networks.get_record

        def _counted(key: NetworkKey) -> Any:
            nonlocal records_read
            records_read += 1
            return reading(key)

        monkeypatch.setattr(runner.networks, "get_record", _counted)

        # Act
        statuses = runner.read_latest_run_statuses(listed)

        # Assert
        assert statuses == {OLD_KEY: JobStatus.SUCCEEDED}
        assert records_read == 0
