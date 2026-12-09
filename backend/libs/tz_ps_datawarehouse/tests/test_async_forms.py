from __future__ import annotations

import asyncio
import concurrent.futures
import contextvars
import gc
import inspect
import threading
import warnings
from collections.abc import Callable, Coroutine
from contextlib import ExitStack, suppress
from pathlib import Path
from typing import Any, cast

import pytest
from tz_ps_datawarehouse import (
    AsyncDurableRunStore,
    AsyncExecutorHeartbeatStore,
    AsyncExportStore,
    AsyncImportStore,
    AsyncNetworkWarehouse,
    AsyncProjectWarehouse,
    AsyncViewWarehouse,
    AsyncWorkflowRunStore,
    AsyncWorkflowWarehouse,
    DurableRunStore,
    ExecutorHeartbeatStore,
    ExportStore,
    ImportStore,
    NetworkWarehouse,
    PostgresqlLimits,
    ProjectWarehouse,
    RunRequest,
    StorageConfig,
    StorageTimeoutError,
    ViewWarehouse,
    WarehouseKind,
    WorkflowRunStore,
    WorkflowWarehouse,
    build_async_run_store,
    build_async_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.postgresql import _engine as postgresql_engine_module
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_engine
from tz_ps_datawarehouse.adapters.outbound.postgresql.export_store import PostgresqlExportStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
    PostgresqlExecutorHeartbeatStore,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import PostgresqlImportStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import PostgresqlRunStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.adapters.outbound.postgresql.view_warehouse import (
    PostgresqlViewWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
    PostgresqlWorkflowRunStore,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncDurableRunStore,
    SyncExecutorHeartbeatStore,
    SyncExportStore,
    SyncImportStore,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
    SyncViewWarehouse,
    SyncWorkflowRunStore,
    SyncWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import (
    ThreadedDurableRunStore,
    ThreadedExportStore,
    ThreadedImportStore,
    ThreadedNetworkWarehouse,
    ThreadedProjectWarehouse,
    ThreadedViewWarehouse,
    ThreadedWorkflowWarehouse,
)
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    Outcome,
    ProjectModel,
    StoredVersionInput,
    VersionId,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")

_REQUEST = RunRequest(
    method="optimize",
    input=StoredVersionInput(
        network=NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
    ),
    target=NewVersionTarget(),
)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


class TestEachBackendAnswersThroughItsAsyncForm:
    @pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
    def test_a_network_saved_through_the_async_form_reads_back(
        self, tmp_path: Path, kind: WarehouseKind
    ) -> None:
        # Arrange
        warehouse = build_async_warehouse(
            build_warehouse_dependencies(
                StorageConfig(root_path=str(tmp_path), warehouse_kind=kind)
            )
        )
        network = NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw")

        async def save_then_read() -> tuple[str, list[NetworkKey]]:
            await warehouse.projects.create(ProjectModel(name="acme"))
            await warehouse.networks.add(network, "create network")
            version = await warehouse.networks.get_version(KEY)
            return version.network.name, await warehouse.networks.list("acme")

        # Act
        name, keys = asyncio.run(save_then_read())

        # Assert
        assert (name, keys) == ("baseline", [KEY])

    def test_a_network_saved_through_the_async_postgresql_form_is_listed(
        self, postgresql_url: str
    ) -> None:
        # Arrange
        warehouse = build_async_warehouse(
            build_warehouse_dependencies(
                StorageConfig(
                    warehouse_kind=WarehouseKind.POSTGRESQL,
                    warehouse_settings=PostgresqlSettings(url=postgresql_url),
                )
            )
        )
        network = NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw")

        async def save_then_read() -> tuple[str, list[NetworkKey]]:
            try:
                await warehouse.projects.create(ProjectModel(name="acme"))
                await warehouse.networks.add(network, "create network")
                project = await warehouse.projects.get("acme")
                return project.project.name, await warehouse.networks.list("acme")
            finally:
                await warehouse.stop()

        # Act
        name, keys = asyncio.run(save_then_read())

        # Assert
        assert (name, keys) == ("acme", [KEY])

    @pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.POSTGRESQL])
    def test_a_run_recorded_through_the_async_form_reads_back_finished(
        self, tmp_path: Path, kind: WarehouseKind, request: pytest.FixtureRequest
    ) -> None:
        # Arrange
        store = build_async_run_store(_build_storage(tmp_path, kind, request))

        async def submit_then_finish() -> bool:
            submission = await store.submit(_REQUEST)
            await store.mark_running(submission.job_id)
            await store.record_outcome(submission.job_id, Outcome.build_success())
            return (await store.get(submission.run_id)).finished_at is not None

        # Act
        is_finished = asyncio.run(submit_then_finish())

        # Assert
        assert is_finished

    def test_the_async_postgresql_run_store_leaves_no_event_loop_thread(
        self, postgresql_url: str
    ) -> None:
        """Its connections open on the caller's loop, so no call crosses to a thread."""
        # Arrange
        storage = StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
        before = _count_event_loop_threads()

        # Act
        build_async_run_store(storage)

        # Assert
        assert _count_event_loop_threads() == before


def _count_event_loop_threads() -> int:
    return sum(1 for thread in threading.enumerate() if thread.name == _LOOP_THREAD_NAME)


_LOOP_THREAD_NAME = "tz-ps-warehouse-loop"


def _build_storage(
    root: Path, kind: WarehouseKind, request: pytest.FixtureRequest
) -> StorageConfig:
    if kind is not WarehouseKind.POSTGRESQL:
        return StorageConfig(root_path=str(root), warehouse_kind=kind)
    url = request.getfixturevalue("postgresql_url")
    return StorageConfig(
        root_path=str(root), warehouse_kind=kind, warehouse_settings=PostgresqlSettings(url=url)
    )


class _LoopRecordingProjects:
    def __init__(self) -> None:
        self.loops: list[asyncio.AbstractEventLoop] = []

    async def exists(self, name: str) -> bool:
        self.loops.append(asyncio.get_running_loop())
        return True


class _LoopRecordingNetworks:
    def __init__(self, loops: list[asyncio.AbstractEventLoop]) -> None:
        self.loops = loops

    async def exists(self, key: NetworkKey) -> bool:
        self.loops.append(asyncio.get_running_loop())
        return True


def _sync_projects(inner: object, event_loop_thread: EventLoopThread) -> SyncProjectWarehouse:
    return SyncProjectWarehouse(cast(AsyncProjectWarehouse, inner), event_loop_thread)


def _build_blocking_caller(
    event_loop_thread: EventLoopThread, coroutine: Coroutine[Any, Any, None]
) -> threading.Thread:
    def call() -> None:
        with suppress(concurrent.futures.CancelledError):
            event_loop_thread.run_until_complete(coroutine)

    return threading.Thread(target=call, daemon=True)


class TestTheSyncWrapper:
    def test_every_call_of_one_warehouse_runs_on_one_event_loop(
        self, event_loop_thread: EventLoopThread
    ) -> None:
        # Arrange
        recording = _LoopRecordingProjects()
        projects = _sync_projects(recording, event_loop_thread)
        networks = SyncNetworkWarehouse(
            cast(AsyncNetworkWarehouse, _LoopRecordingNetworks(recording.loops)), event_loop_thread
        )

        # Act
        for _ in range(3):
            projects.exists("acme")
            networks.exists(KEY)

        # Assert
        assert len(recording.loops) == 6
        assert len(set(recording.loops)) == 1

    def test_a_caller_inside_a_running_event_loop_is_answered(
        self, event_loop_thread: EventLoopThread
    ) -> None:
        # Arrange
        projects = _sync_projects(_LoopRecordingProjects(), event_loop_thread)

        async def a_route_calling_the_sync_form() -> bool:
            return projects.exists("acme")

        # Act
        answer = asyncio.run(a_route_calling_the_sync_form())

        # Assert
        assert answer is True

    def test_the_callers_context_reaches_the_call(self, event_loop_thread: EventLoopThread) -> None:
        # Arrange
        correlation = contextvars.ContextVar[str]("correlation")
        seen: list[str] = []

        class Reading:
            async def exists(self, name: str) -> bool:
                seen.append(correlation.get("unset"))
                return True

        projects = _sync_projects(Reading(), event_loop_thread)
        correlation.set("request-7")

        # Act
        projects.exists("acme")

        # Assert
        assert seen == ["request-7"]

    def test_a_call_from_the_loops_own_thread_raises_rather_than_waiting_forever(
        self,
    ) -> None:
        # Arrange
        # Not the fixture: stopping a loop blocked by the hang this test catches would hang too.
        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread())
        raised: list[BaseException] = []

        class CallingBack:
            async def exists(self, name: str) -> bool:
                try:
                    projects.exists("again")
                except RuntimeError as error:
                    raised.append(error)
                return True

        projects = _sync_projects(CallingBack(), event_loop_thread)
        caller = threading.Thread(target=projects.exists, args=("acme",), daemon=True)

        # Act
        caller.start()
        caller.join(timeout=10)

        # Assert
        assert not caller.is_alive()
        assert len(raised) == 1
        running.close()

    @pytest.mark.parametrize("has_run", [False, True], ids=["before-the-block", "after-the-block"])
    def test_a_call_while_the_loop_is_not_running_raises_rather_than_waiting_forever(
        self, has_run: bool
    ) -> None:
        # Arrange
        event_loop_thread = EventLoopThread()
        if has_run:
            with event_loop_thread:
                pass
        projects = _sync_projects(_AnsweringProjects(), event_loop_thread)
        raised: list[BaseException] = []

        def call() -> None:
            try:
                projects.exists("acme")
            except RuntimeError as error:
                raised.append(error)

        caller = threading.Thread(target=call, daemon=True)

        # Act
        caller.start()
        caller.join(timeout=10)

        # Assert
        assert not caller.is_alive()
        assert [str(error) for error in raised] == [
            "a warehouse call outside the loop's with block would never finish"
        ]

    def test_the_end_of_the_block_returns_while_a_call_blocks_the_loop(self) -> None:
        # Arrange
        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread(stop_seconds=0.1))
        release = threading.Event()

        async def block_the_loop() -> None:
            release.wait(timeout=10)

        caller = _build_blocking_caller(event_loop_thread, block_the_loop())
        caller.start()
        stopping = threading.Thread(target=running.close, daemon=True)

        # Act
        stopping.start()
        stopping.join(timeout=5)

        # Assert
        has_returned = not stopping.is_alive()
        release.set()
        assert has_returned

    def test_the_caller_of_a_call_that_blocks_the_loop_is_cancelled_when_the_block_ends(
        self,
    ) -> None:
        # Arrange
        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread(stop_seconds=0.1))
        blocking, release = threading.Event(), threading.Event()
        raised: list[BaseException] = []

        async def block_the_loop() -> None:
            blocking.set()
            release.wait(timeout=10)

        def call() -> None:
            try:
                event_loop_thread.run_until_complete(block_the_loop())
            except concurrent.futures.CancelledError as error:
                raised.append(error)

        caller = threading.Thread(target=call, daemon=True)
        caller.start()
        assert blocking.wait(timeout=5)

        # Act
        running.close()
        caller.join(timeout=5)

        # Assert
        has_returned = not caller.is_alive()
        release.set()
        assert has_returned
        assert len(raised) == 1

    def test_a_call_after_the_block_ends_while_a_call_blocks_the_loop_raises(self) -> None:
        # Arrange
        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread(stop_seconds=0.1))
        blocking, release = threading.Event(), threading.Event()
        raised: list[BaseException] = []

        async def block_the_loop() -> None:
            blocking.set()
            release.wait(timeout=10)

        blocker = _build_blocking_caller(event_loop_thread, block_the_loop())
        blocker.start()
        assert blocking.wait(timeout=5)
        running.close()
        projects = _sync_projects(_AnsweringProjects(), event_loop_thread)

        def call() -> None:
            try:
                projects.exists("acme")
            except RuntimeError as error:
                raised.append(error)

        caller = threading.Thread(target=call, daemon=True)

        # Act
        caller.start()
        caller.join(timeout=5)

        # Assert
        has_returned = not caller.is_alive()
        release.set()
        assert has_returned
        assert [str(error) for error in raised] == [
            "a warehouse call outside the loop's with block would never finish"
        ]

    def test_the_postgresql_warehouse_disposes_of_its_engine_while_a_call_blocks_the_loop(
        self,
    ) -> None:
        # Arrange
        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread(stop_seconds=0.1))
        blocking, release = threading.Event(), threading.Event()

        async def block_the_loop() -> None:
            blocking.set()
            release.wait(timeout=10)

        caller = _build_blocking_caller(event_loop_thread, block_the_loop())
        caller.start()
        assert blocking.wait(timeout=5)
        engine = build_engine("postgresql+asyncpg://localhost/never-opened", PostgresqlLimits())
        dispose = postgresql_engine_module._dispose_on_the_loop_thread
        disposing = threading.Thread(target=dispose, args=(engine, event_loop_thread), daemon=True)

        # Act
        disposing.start()
        disposing.join(timeout=5)

        # Assert
        has_returned = not disposing.is_alive()
        running.close()
        release.set()
        assert has_returned

    def test_a_call_still_running_when_the_block_closes_is_cancelled(self) -> None:
        # Arrange
        is_sleeping = threading.Event()
        raised: list[BaseException] = []

        class Sleeping:
            async def exists(self, name: str) -> bool:
                is_sleeping.set()
                await asyncio.sleep(3600)
                return True

        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread())
        projects = _sync_projects(Sleeping(), event_loop_thread)

        def call() -> None:
            try:
                projects.exists("acme")
            except concurrent.futures.CancelledError as error:
                raised.append(error)

        caller = threading.Thread(target=call, daemon=True)
        caller.start()
        is_sleeping.wait(timeout=10)

        # Act
        running.close()
        caller.join(timeout=10)

        # Assert
        assert not caller.is_alive()
        assert len(raised) == 1

    def test_a_call_made_while_the_block_closes_raises_rather_than_waiting_forever(
        self,
    ) -> None:
        # Arrange
        is_writing, is_holding = threading.Event(), threading.Event()
        has_next_call_started, is_next_call_refused = threading.Event(), threading.Event()
        raised: list[BaseException] = []

        async def write() -> None:
            is_writing.set()
            await asyncio.sleep(3600)

        async def hold_the_close_once_cancelled() -> None:
            # A driver that rolls back a cancelled transaction keeps the loop from closing
            # while the cancelled writer makes its next call.
            try:
                is_holding.set()
                await asyncio.sleep(3600)
            except asyncio.CancelledError:
                for _ in range(1000):
                    if has_next_call_started.is_set() or is_next_call_refused.is_set():
                        break
                    await asyncio.sleep(0.01)
                raise

        async def read() -> None:
            has_next_call_started.set()
            await asyncio.sleep(3600)

        running = ExitStack()
        event_loop_thread = running.enter_context(EventLoopThread())

        def write_then_read() -> None:
            with suppress(concurrent.futures.CancelledError):
                event_loop_thread.run_until_complete(write())
            try:
                event_loop_thread.run_until_complete(read())
            except RuntimeError as error:
                raised.append(error)
                is_next_call_refused.set()

        holder = _build_blocking_caller(event_loop_thread, hold_the_close_once_cancelled())
        holder.start()
        assert is_holding.wait(timeout=5)
        caller = threading.Thread(target=write_then_read, daemon=True)
        caller.start()
        assert is_writing.wait(timeout=5)

        # Act
        running.close()
        caller.join(timeout=10)

        # Assert
        assert not caller.is_alive()
        assert [str(error) for error in raised] == [
            "a warehouse call outside the loop's with block would never finish"
        ]

    def test_a_call_longer_than_the_call_limit_raises_and_is_cancelled(self) -> None:
        # Arrange
        is_cancelled = threading.Event()

        class Sleeping:
            async def exists(self, name: str) -> bool:
                try:
                    await asyncio.sleep(10)
                except asyncio.CancelledError:
                    is_cancelled.set()
                    raise
                return True

        with EventLoopThread(call_seconds=0.1) as event_loop_thread:
            projects = _sync_projects(Sleeping(), event_loop_thread)

            # Act
            with pytest.raises(StorageTimeoutError):
                projects.exists("acme")

            # Assert
            assert is_cancelled.wait(timeout=5)

    @pytest.mark.parametrize("is_left_busy", [False, True], ids=["never-entered", "left-busy"])
    def test_no_event_loop_is_left_for_the_garbage_collector_to_close(
        self, is_left_busy: bool
    ) -> None:
        # Arrange
        before = set(threading.enumerate())
        event_loop_thread = EventLoopThread(stop_seconds=0.1)
        if is_left_busy:
            blocking, release = threading.Event(), threading.Event()

            async def block_the_loop() -> None:
                blocking.set()
                release.wait(timeout=10)

            caller = _build_blocking_caller(event_loop_thread, block_the_loop())
            with event_loop_thread:
                loop_threads = set(threading.enumerate()) - before
                caller.start()
                assert blocking.wait(timeout=5)
            release.set()
            caller.join(timeout=10)
            for loop_thread in loop_threads:
                loop_thread.join(timeout=10)
            assert not caller.is_alive()
            assert not any(loop_thread.is_alive() for loop_thread in loop_threads)

        # Act
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", ResourceWarning)
            del event_loop_thread
            gc.collect()

        # Assert
        assert [
            str(warning.message) for warning in caught if "event loop" in str(warning.message)
        ] == []


class _AnsweringProjects:
    async def exists(self, name: str) -> bool:
        return True


class TestTheThreadedWrapper:
    def test_two_calls_run_at_once_off_the_event_loop(self) -> None:
        # Arrange
        both_inside = threading.Barrier(2, timeout=10)

        class Waiting:
            def exists(self, name: str) -> bool:
                both_inside.wait()
                return True

        projects = ThreadedProjectWarehouse(cast(ProjectWarehouse, Waiting()))

        async def call_twice() -> list[bool]:
            return list(await asyncio.gather(projects.exists("a"), projects.exists("b")))

        # Act
        answers = asyncio.run(call_twice())

        # Assert
        assert answers == [True, True]


def _list_methods(port: type) -> dict[str, Callable[..., Any]]:
    methods: dict[str, Callable[..., Any]] = {}
    for base in reversed(port.__mro__):
        methods.update(
            (name, member)
            for name, member in vars(base).items()
            if callable(member) and not name.startswith("_")
        )
    return methods


def _list_properties(port: type) -> set[str]:
    return {
        name
        for base in port.__mro__
        for name, member in vars(base).items()
        if isinstance(member, property)
    }


def _list_signatures(port: type) -> dict[str, inspect.Signature]:
    return {name: inspect.signature(member) for name, member in _list_methods(port).items()}


def _list_shapes(port: type) -> dict[str, tuple[inspect.Signature, bool]]:
    return {
        name: (inspect.signature(member), inspect.iscoroutinefunction(member))
        for name, member in _list_methods(port).items()
    }


_SYNC_AND_ASYNC_PORTS: list[tuple[type, type]] = [
    (NetworkWarehouse, AsyncNetworkWarehouse),
    (ProjectWarehouse, AsyncProjectWarehouse),
    (WorkflowWarehouse, AsyncWorkflowWarehouse),
    (ViewWarehouse, AsyncViewWarehouse),
    (DurableRunStore, AsyncDurableRunStore),
    (WorkflowRunStore, AsyncWorkflowRunStore),
    (ExecutorHeartbeatStore, AsyncExecutorHeartbeatStore),
    (ImportStore, AsyncImportStore),
    (ExportStore, AsyncExportStore),
]

_WRAPPERS_AND_THEIR_PORTS: list[tuple[type, type]] = [
    (SyncNetworkWarehouse, NetworkWarehouse),
    (SyncProjectWarehouse, ProjectWarehouse),
    (SyncWorkflowWarehouse, WorkflowWarehouse),
    (SyncViewWarehouse, ViewWarehouse),
    (SyncDurableRunStore, DurableRunStore),
    (ThreadedNetworkWarehouse, AsyncNetworkWarehouse),
    (ThreadedProjectWarehouse, AsyncProjectWarehouse),
    (ThreadedWorkflowWarehouse, AsyncWorkflowWarehouse),
    (ThreadedViewWarehouse, AsyncViewWarehouse),
    (ThreadedDurableRunStore, AsyncDurableRunStore),
    (PostgresqlNetworkWarehouse, AsyncNetworkWarehouse),
    (PostgresqlProjectWarehouse, AsyncProjectWarehouse),
    (PostgresqlViewWarehouse, AsyncViewWarehouse),
    (PostgresqlRunStore, AsyncDurableRunStore),
    (SyncImportStore, ImportStore),
    (ThreadedImportStore, AsyncImportStore),
    (PostgresqlImportStore, AsyncImportStore),
    (SyncExportStore, ExportStore),
    (ThreadedExportStore, AsyncExportStore),
    (PostgresqlExportStore, AsyncExportStore),
    (SyncWorkflowRunStore, WorkflowRunStore),
    (PostgresqlWorkflowRunStore, AsyncWorkflowRunStore),
    (SyncExecutorHeartbeatStore, ExecutorHeartbeatStore),
    (PostgresqlExecutorHeartbeatStore, AsyncExecutorHeartbeatStore),
]


@pytest.mark.inspects_code
class TestNoPortMethodChangesItsSignature:
    @pytest.mark.parametrize(("sync_port", "async_port"), _SYNC_AND_ASYNC_PORTS)
    def test_the_async_form_has_every_method_of_the_sync_form(
        self, sync_port: type, async_port: type
    ) -> None:
        assert _list_signatures(async_port) == _list_signatures(sync_port)

    @pytest.mark.parametrize(("sync_port", "async_port"), _SYNC_AND_ASYNC_PORTS)
    def test_every_method_of_the_async_form_is_a_coroutine_and_none_of_the_sync_form(
        self, sync_port: type, async_port: type
    ) -> None:
        async_methods = _list_methods(async_port).values()
        sync_methods = _list_methods(sync_port).values()
        assert {inspect.iscoroutinefunction(method) for method in async_methods} == {True}
        assert {inspect.iscoroutinefunction(method) for method in sync_methods} == {False}

    @pytest.mark.parametrize(("wrapper", "port"), _WRAPPERS_AND_THEIR_PORTS)
    def test_each_wrapper_keeps_the_signatures_of_the_port_it_implements(
        self, wrapper: type, port: type
    ) -> None:
        assert _list_shapes(wrapper) == _list_shapes(port)

    @pytest.mark.parametrize(("form", "port"), _SYNC_AND_ASYNC_PORTS + _WRAPPERS_AND_THEIR_PORTS)
    def test_each_form_and_wrapper_has_the_properties_of_its_port(
        self, form: type, port: type
    ) -> None:
        assert _list_properties(form) == _list_properties(port)
