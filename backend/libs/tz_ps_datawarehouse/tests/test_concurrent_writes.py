"""A write derived from a read must not discard a write committed in between.

The git and PostgreSQL adapters guarantee this: they keep every version, so a stale
parent is detectable. The JSON (NON_VERSIONED) adapter stores no version
genealogy at all and is last-write-wins - see
TestAStaleParentOnTheNonVersionedAdapter for its own, weaker guarantee.
"""

from __future__ import annotations

import asyncio
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor, wait
from contextlib import AbstractContextManager, contextmanager
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from filelock import FileLock, Timeout
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectWarehouse,
    SolveResult,
    StorageConfig,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
    WarehouseKind,
    WorkflowChangedError,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound._stored_project import StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import GitWriter
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import (
    NetworkMirror,
    ProjectMirror,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    has_json_project,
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
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
    WorkflowKey,
    WorkflowSave,
)
from tz_ps_models.types import NetworkStatus
from tz_ps_testing.warehouses import build_warehouse_dependencies

PROJECT = "acme"
NETWORK = "baseline"
KEY = NetworkKey(project=PROJECT, name=NETWORK)
RUN = "run-1"


class Warehouses(NamedTuple):
    projects: ProjectWarehouse
    networks: NetworkWarehouse


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _network(*components: str) -> NetworkModel:
    model = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
    for name in components:
        model.add_or_replace(ComponentModel(component_type="Bus", name=name))
    return model


def _seeded(warehouses: Warehouses) -> VersionId:
    warehouses.projects.create(ProjectModel(name=PROJECT))
    return warehouses.networks.add(_network(), "create network").version_id


def _add_a_bus(warehouses: Warehouses, held: VersionId, name: str) -> VersionId:
    """One request's work: read, append a component, write at the version read."""
    stored = warehouses.networks.get_version(KEY).network
    stored.add_or_replace(ComponentModel(component_type="Bus", name=name))
    return warehouses.networks.update(
        stored.network_key, stored, f"add {name}", parent_version_id=held
    ).version_id


@contextmanager
def _contended_record_lock(
    monkeypatch: pytest.MonkeyPatch,
    mirror_class: type[NetworkMirror | ProjectMirror] = NetworkMirror,
) -> Iterator[threading.Event]:
    """An event set once a second thread reaches the record lock while another is
    inside it.

    A test that blocks one operation there and then releases it has to know the
    other operation is waiting on the lock and nothing else. Both of these reach it
    through several unlocked git reads, and a runner slow enough to still be in that
    prelude when the block lifts sees the record already gone - a different and
    equally legitimate error from the one under test. Waiting for arrival pins the
    interleaving; a duration only assumes it.

    Set on entry, not on acquisition: the holder does not release until the test
    lets it, so a signal after acquisition could never arrive. Entry is enough -
    every read whose result decides the error has already run by then, and the only
    thing left between the two is the lock itself.
    """
    real_held = mirror_class.hold
    inside: set[int] = set()
    guard = threading.Lock()
    contended = threading.Event()

    @contextmanager
    def signalling_held(mirror: Any, key: Any) -> Iterator[None]:
        with guard:
            inside.add(threading.get_ident())
            if len(inside) > 1:
                contended.set()
        try:
            with real_held(mirror, key):
                yield
        finally:
            with guard:
                inside.discard(threading.get_ident())

    monkeypatch.setattr(mirror_class, "hold", signalling_held)
    yield contended


class TestConcurrentWriters:
    """Each writer names the version it read as the one it expects, as an HTTP save
    does with ``If-Match``."""

    def test_no_write_reported_as_done_is_discarded(self, racing: _Racing) -> None:
        """The invariant, not a count: however the four interleave, a component the
        warehouse said it wrote must still be there. Losing one is the whole finding.
        """
        _seeded(racing.warehouses)
        names = [f"zone_{index}" for index in range(4)]

        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            outcomes = {
                name: pool.submit(_add_a_bus_to_what_was_read, racing.warehouses, name)
                for name in names
            }
        written = {name for name, outcome in outcomes.items() if outcome.exception() is None}

        stored = racing.warehouses.networks.get_version(KEY).network
        assert written <= {component.name for component in stored.components}

    def test_every_refusal_says_the_network_moved(self, racing: _Racing) -> None:
        _seeded(racing.warehouses)
        names = [f"zone_{index}" for index in range(4)]

        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            outcomes = [
                pool.submit(_add_a_bus_to_what_was_read, racing.warehouses, name) for name in names
            ]
        failures = [outcome.exception() for outcome in outcomes if outcome.exception() is not None]

        # Not "at least one was refused": how many race is up to the scheduler. The
        # deterministic tests below are what prove a refusal happens at all.
        assert all(isinstance(failure, VersionConflictError) for failure in failures), failures


def _add_a_bus_to_what_was_read(warehouses: Warehouses, name: str) -> VersionId:
    read = warehouses.networks.get_version(KEY)
    read.network.add_or_replace(ComponentModel(component_type="Bus", name=name))
    held = read.version.version_id
    return warehouses.networks.update(
        KEY, read.network, f"add {name}", parent_version_id=held, expected_version_id=held
    ).version_id


class TestARunAndAPersonRaceOnOneParent:
    """Design section 12: whichever writes second waits, and only the person's save can
    be refused."""

    def test_a_person_who_saves_second_is_refused(self, racing: _Racing) -> None:
        held = _seeded(racing.warehouses)

        with (
            racing.hold_the_first_write() as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            publishing = pool.submit(_publish_a_run, racing.warehouses, held, "attempt-1")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(publishing)
            saving = pool.submit(_save_onto, racing.warehouses, held, "zone_a")
            assert not wait([saving], timeout=_BLOCKED_SECONDS).done, (
                "the person's save proceeded while the run's save held the network"
            )
            blocked.release.set()
            published = publishing.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(VersionConflictError):
                saving.result(timeout=_HELD_WRITE_SECONDS)

        assert racing.warehouses.networks.get_record(KEY).version.version_id == published

    def test_a_run_that_saves_second_stays_in_the_history(self, racing: _Racing) -> None:
        held = _seeded(racing.warehouses)

        with (
            racing.hold_the_first_write() as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            saving = pool.submit(_save_onto, racing.warehouses, held, "zone_a")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(saving)
            publishing = pool.submit(_publish_a_run, racing.warehouses, held, "attempt-1")
            assert not wait([publishing], timeout=_BLOCKED_SECONDS).done, (
                "the run's save proceeded while the person's save held the network"
            )
            blocked.release.set()
            saved = saving.result(timeout=_HELD_WRITE_SECONDS)
            published = publishing.result(timeout=_HELD_WRITE_SECONDS)

        networks = racing.warehouses.networks
        assert networks.get_record(KEY).version.version_id == saved
        assert published in {version.version_id for version in networks.list_versions(KEY)}


class TestTwoSavesRaceForTheNextVersion:
    def test_each_takes_a_version_of_its_own(self, racing: _Racing) -> None:
        """Two runs, because a run's save never conflicts, so both must land."""
        held = _seeded(racing.warehouses)

        with (
            racing.hold_the_first_write() as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            first = pool.submit(_publish_a_run, racing.warehouses, held, "attempt-1")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(first)
            second = pool.submit(_publish_a_run, racing.warehouses, held, "attempt-2")
            assert not wait([second], timeout=_BLOCKED_SECONDS).done, (
                "the second save proceeded while the first held the network"
            )
            blocked.release.set()
            written = [each.result(timeout=_HELD_WRITE_SECONDS) for each in (first, second)]

        history = [version.version_id for version in racing.warehouses.networks.list_versions(KEY)]
        assert len(set(written)) == 2
        assert set(written) <= set(history)
        assert racing.warehouses.networks.get_record(KEY).version.version_id == written[0]


def _publish_a_run(warehouses: Warehouses, parent: VersionId, attempt_id: str) -> VersionId:
    return warehouses.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt_id)),
        "run output",
        status=NetworkStatus.FAILED,
        parent_version_id=parent,
    ).version_id


def _save_onto(warehouses: Warehouses, held: VersionId, name: str) -> VersionId:
    return warehouses.networks.update(
        KEY, _network(name), f"add {name}", parent_version_id=held, expected_version_id=held
    ).version_id


class TestAParentDeleteRacesAPublishOnPostgresql:
    """The publish and the delete each lock the network row for the whole of their
    transaction, so one waits for the other, whichever starts first."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path, request: pytest.FixtureRequest) -> Warehouses:
        return _postgresql_warehouses(tmp_path, request)

    def test_a_parent_delete_waits_for_a_publish_then_finds_its_child(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        parent = _a_deletable_parent(warehouses)

        with (
            _the_first_sql_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            publishing = pool.submit(_publish_a_run, warehouses, parent, "attempt-1")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(publishing)
            deleting = pool.submit(warehouses.networks.delete_version, KEY, parent)
            assert not wait([deleting], timeout=_BLOCKED_SECONDS).done, (
                "the delete proceeded while the publish held the network"
            )
            blocked.release.set()
            publishing.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(VersionHasDerivedVersionsError):
                deleting.result(timeout=_HELD_WRITE_SECONDS)

    def test_a_publish_waits_for_a_parent_delete_then_finds_it_gone(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        parent = _a_deletable_parent(warehouses)

        with (
            _the_first_sql_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            deleting = pool.submit(warehouses.networks.delete_version, KEY, parent)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(deleting)
            publishing = pool.submit(_publish_a_run, warehouses, parent, "attempt-1")
            assert not wait([publishing], timeout=_BLOCKED_SECONDS).done, (
                "the publish proceeded while the delete held the network"
            )
            blocked.release.set()
            deleting.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(VersionNotFoundError):
                publishing.result(timeout=_HELD_WRITE_SECONDS)

        history = warehouses.networks.list_versions(KEY)
        assert all(version.authoring_run_id is None for version in history)

    def test_a_parent_delete_waits_for_a_save_onto_it_then_finds_its_child(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        parent = _a_deletable_parent(warehouses)

        with (
            _the_first_sql_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            saving = pool.submit(_add_a_bus, warehouses, parent, "zone_c")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(saving)
            deleting = pool.submit(warehouses.networks.delete_version, KEY, parent)
            assert not wait([deleting], timeout=_BLOCKED_SECONDS).done, (
                "the delete proceeded while the save held the network"
            )
            blocked.release.set()
            saving.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(VersionHasDerivedVersionsError):
                deleting.result(timeout=_HELD_WRITE_SECONDS)


class TestADeleteRacesAWriteOnPostgresql:
    @pytest.fixture
    def warehouses(self, tmp_path: Path, request: pytest.FixtureRequest) -> Warehouses:
        return _postgresql_warehouses(tmp_path, request)

    @pytest.mark.parametrize("write", ["save", "publish"])
    def test_a_write_waits_for_the_delete_then_finds_the_network_gone(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses, write: str
    ) -> None:
        held = _seeded(warehouses)
        writes = {"save": _save_onto, "publish": _publish_a_run}

        with (
            _the_first_sql_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            deleting = pool.submit(warehouses.networks.delete, KEY)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(deleting)
            writing = pool.submit(writes[write], warehouses, held, "zone_a")
            assert not wait([writing], timeout=_BLOCKED_SECONDS).done, (
                "the write proceeded while the delete held the network"
            )
            blocked.release.set()
            deleting.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(NetworkNotFoundError):
                writing.result(timeout=_HELD_WRITE_SECONDS)

        assert not warehouses.networks.exists(KEY)


class TestTwoNetworksOfOneProjectOnPostgresql:
    """A network call shares its project's row with every other network call, and only a
    rename or a delete of the project takes it alone."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path, request: pytest.FixtureRequest) -> Warehouses:
        return _postgresql_warehouses(tmp_path, request)

    @pytest.mark.parametrize("call", ["read", "save"])
    def test_a_call_on_one_network_does_not_wait_for_a_save_of_another(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses, call: str
    ) -> None:
        held = _seeded(warehouses)
        other = NetworkKey(project=PROJECT, name="other")
        warehouses.networks.add(_network().model_copy(update={"name": other.name}), "create")
        calls = {
            "read": lambda: warehouses.networks.get_version(other),
            "save": lambda: warehouses.networks.update(other, None, "invalid", status=_INVALID),
        }

        with (
            _the_first_sql_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            saving = pool.submit(_save_onto, warehouses, held, "zone_a")
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(saving)
            calling = pool.submit(calls[call])
            has_waited = not wait([calling], timeout=_UNBLOCKED_SECONDS).done
            blocked.release.set()
            saving.result(timeout=_HELD_WRITE_SECONDS)
            calling.result(timeout=_HELD_WRITE_SECONDS)

        assert not has_waited, f"a {call} of another network waited for the save"


_INVALID = NetworkStatus.INVALID


def _a_deletable_parent(warehouses: Warehouses) -> VersionId:
    """A version that is neither current nor the parent of another: the second save
    onto the root takes the current version from the first."""
    root = _seeded(warehouses)
    parent = _add_a_bus(warehouses, root, "zone_a")
    _add_a_bus(warehouses, root, "zone_b")
    return parent


class _Racing(NamedTuple):
    warehouses: Warehouses
    hold_the_first_write: Callable[[], AbstractContextManager[_ABlockedWrite]]
    """Holds the first write where it holds the network's lock: git's ref transaction,
    or PostgreSQL's first SQL write, whose row locks stay held."""


def _git_racing(tmp_path: Path, request: pytest.FixtureRequest) -> _Racing:
    networks = GitJsonNetworkWarehouse(tmp_path)
    monkeypatch = request.getfixturevalue("monkeypatch")
    return _Racing(
        Warehouses(GitJsonProjectWarehouse(tmp_path, networks), networks),
        lambda: _every_ref_transaction_held(monkeypatch),
    )


def _postgresql_racing(tmp_path: Path, request: pytest.FixtureRequest) -> _Racing:
    monkeypatch = request.getfixturevalue("monkeypatch")
    return _Racing(
        _postgresql_warehouses(tmp_path, request),
        lambda: _the_first_sql_write_held(monkeypatch),
    )


def _postgresql_warehouses(tmp_path: Path, request: pytest.FixtureRequest) -> Warehouses:
    warehouse = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(
                    url=request.getfixturevalue("postgresql_url")
                ),
                root_path=str(tmp_path),
            )
        )
    )
    request.addfinalizer(warehouse.stop)
    request.getfixturevalue("record_postgresql_run")(RUN)
    return Warehouses(warehouse.projects, warehouse.networks)


@pytest.fixture(params=[_git_racing, _postgresql_racing], ids=["git", "postgresql"])
def racing(request: pytest.FixtureRequest, tmp_path: Path) -> _Racing:
    built: _Racing = request.param(tmp_path, request)
    return built


@contextmanager
def _the_first_sql_write_held(monkeypatch: pytest.MonkeyPatch) -> Iterator[_ABlockedWrite]:
    """Hold the first SQL write once it has run, so its row locks stay held. It waits off
    the event loop, which the other thread's call needs."""
    blocked = _ABlockedWrite(threading.Event(), threading.Event())
    real_execute = AsyncConnection.execute

    async def holding_after_a_write(
        self: AsyncConnection, statement: Any, *args: Any, **kwargs: Any
    ) -> Any:
        result = await real_execute(self, statement, *args, **kwargs)
        if getattr(statement, "is_dml", False) and not blocked.entered.is_set():
            blocked.entered.set()
            await asyncio.to_thread(blocked.release.wait, _HELD_WRITE_SECONDS)
        return result

    monkeypatch.setattr(AsyncConnection, "execute", holding_after_a_write)
    try:
        yield blocked
    finally:
        blocked.release.set()


class TestTheMirrorUnderConcurrentWriters:
    """Git only: the mirror is git's."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        git_networks = GitJsonNetworkWarehouse(tmp_path)
        return Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)

    def test_the_mirror_never_cites_an_older_version_than_the_tip(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses, tmp_path: Path
    ) -> None:
        """The ref transaction is lock-free to read, so a second writer can see the
        first writer's new tip before that first writer has published its mirror.
        The record lock held across both is what stops the second writer's own write
        from landing in between: it must wait for the first writer to finish
        publishing before it can even move the tip again, so the two publish in the
        same order git settled them in rather than racing to overwrite each other.
        """
        held = _seeded(warehouses)
        entered = threading.Event()
        release = threading.Event()
        real_put = NetworkMirror.save_network_over_partitions

        def blocking_put(
            mirror: NetworkMirror,
            key: NetworkKey,
            document: dict[str, Any],
            partitions: StoredSeries,
            **written: Any,
        ) -> int:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            return real_put(mirror, key, document, partitions, **written)

        monkeypatch.setattr(NetworkMirror, "save_network_over_partitions", blocking_put)

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(_add_a_bus, warehouses, held, "zone_a")
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), _why(first)

            # The ref transaction is not behind the mirror lock, so this already sees
            # the first writer's new tip even though its mirror write is still blocked.
            tip_after_first = warehouses.networks.get_record(KEY).version.version_id
            second = pool.submit(_add_a_bus, warehouses, tip_after_first, "zone_b")
            assert not wait([second], timeout=_BLOCKED_SECONDS).done, (
                "the second write did not wait for the first writer to finish publishing"
            )

            release.set()
            first.result(timeout=_HELD_WRITE_SECONDS)
            second.result(timeout=_HELD_WRITE_SECONDS)

        tip = warehouses.networks.get_version(KEY).network
        assert {component.name for component in tip.components} == {"zone_a", "zone_b"}
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert mirrored == tip

        history_length = len(warehouses.networks.list_versions(KEY))
        # A correctly recorded publish marker means a later construction reads this
        # as unchanged, not as a divergence to reconcile - pins that blocking_put
        # above really does return the mtime the real put() produced.
        GitJsonNetworkWarehouse(tmp_path)
        assert len(warehouses.networks.list_versions(KEY)) == history_length


class TestDeleteRacesAConcurrentWrite:
    """delete() must hold the same record lock update() does, across its own check,
    ref deletion and mirror removal - not just the mirror-removal step. Otherwise an
    update racing an in-flight delete can move current between the delete's read of
    which refs to remove and the delete actually removing them: the delete then
    deletes whatever current now points to - the write's own new version - taking a
    reported-successful update down with it."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        git_networks = GitJsonNetworkWarehouse(tmp_path)
        return Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)

    def test_delete_and_a_concurrent_update_serialize_instead_of_interleaving(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        held = _seeded(warehouses)
        entered = threading.Event()
        release = threading.Event()
        real_delete_refs = _git.delete_refs

        def blocking_delete_refs(
            root: Path, refs: list[str], *, writer: GitWriter | None = None
        ) -> None:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            real_delete_refs(root, refs, writer=writer)

        monkeypatch.setattr(_git, "delete_refs", blocking_delete_refs)

        with (
            _contended_record_lock(monkeypatch) as at_the_lock,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            deleting = pool.submit(warehouses.networks.delete, KEY)
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), (
                "delete did not reach its ref transaction"
            )

            writing = pool.submit(_add_a_bus, warehouses, held, "zone_a")
            assert at_the_lock.wait(timeout=_HELD_WRITE_SECONDS), (
                "the write did not reach the record lock"
            )
            assert not wait([writing], timeout=_BLOCKED_SECONDS).done, (
                "the write proceeded while delete held the record lock"
            )

            release.set()
            deleting.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(NetworkNotFoundError):
                writing.result(timeout=_HELD_WRITE_SECONDS)


class TestARunVersionRacesADelete:
    """A run-authored update writes a version ref and an attempt ref whether or not it
    also moves current, and those have to be settled against a delete either way.
    Unguarded, it passes its own existence check, then delete lists the refs to remove
    and removes them, and this write lands afterwards: version and attempt refs for a
    network that no longer has a current ref. Nothing reads them until a network of the
    same name is created again, which then reports a version authored by the incarnation
    that was deleted.
    """

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        git_networks = GitJsonNetworkWarehouse(tmp_path)
        return Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)

    def test_a_run_version_racing_a_delete_leaves_nothing_behind(
        self,
        monkeypatch: pytest.MonkeyPatch,
        warehouses: Warehouses,
        tmp_path: Path,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        held = _seeded(warehouses)
        entered = threading.Event()
        release = threading.Event()
        real_delete_refs = _git.delete_refs

        def blocking_delete_refs(
            root: Path, refs: list[str], *, writer: GitWriter | None = None
        ) -> None:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            real_delete_refs(root, refs, writer=writer)

        monkeypatch.setattr(_git, "delete_refs", blocking_delete_refs)

        with (
            _contended_record_lock(monkeypatch) as at_the_lock,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            deleting = pool.submit(warehouses.networks.delete, KEY)
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), (
                "delete did not reach its ref transaction"
            )

            publishing = pool.submit(
                warehouses.networks.update,
                KEY,
                SolveResult(
                    RunAttempt(run_id=RUN, attempt_id="attempt-1"),
                    build_solved_handover().handover,
                ),
                "run output",
                parent_version_id=held,
            )
            assert at_the_lock.wait(timeout=_HELD_WRITE_SECONDS), (
                "the run version did not reach the record lock"
            )
            assert not wait([publishing], timeout=_BLOCKED_SECONDS).done, (
                "the run version proceeded while delete held the record lock"
            )

            release.set()
            deleting.result(timeout=_HELD_WRITE_SECONDS)
            # Blocked until the delete finished and then rechecked under the lock, so
            # the network being gone is what it reports rather than writing refs for
            # a record that no longer exists.
            with pytest.raises(NetworkNotFoundError):
                publishing.result(timeout=_HELD_WRITE_SECONDS)

        monkeypatch.undo()
        project, name = encode_project_segment(PROJECT), encode_segment(NETWORK)
        assert (
            _git.list_refs(
                tmp_path, GitJsonNetworkWarehouse.build_network_versions_prefix(project, name)
            )
            == []
        )
        assert _git.list_refs(tmp_path, GitJsonNetworkWarehouse.build_attempt_refs_prefix()) == []


class TestARunVersionRacesAParentDelete:
    """The parent a run solved is resolved before the record lock is taken, and
    delete_version decides what derives from its target by reading the version refs
    already published. Unguarded, the two interleave into a version whose parent no ref
    names: the publish resolves the parent, delete_version sees nothing derived from it
    because the child is not published yet and removes it, and the child lands after.

    Both halves are needed, and each test below pins one. The recheck under the lock
    refuses a publish whose parent went first; delete_version taking the same lock is
    what stops it reading the derived versions of a publish that is mid-transaction.
    """

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        git_networks = GitJsonNetworkWarehouse(tmp_path)
        return Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)

    def test_a_publish_whose_parent_was_deleted_writes_nothing(
        self, warehouses: Warehouses, tmp_path: Path
    ) -> None:
        parent = _a_deletable_parent(warehouses)
        networks = warehouses.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)
        _let_the_parent_be_deleted_mid_commit(networks, KEY, parent)
        solved = _network("solved")
        solved.status = NetworkStatus.SUCCEEDED

        with pytest.raises(VersionNotFoundError):
            networks.update(
                solved.network_key,
                SolveResult(RunAttempt(run_id=RUN, attempt_id="attempt-1")),
                "run output",
                status=solved.status,
                parent_version_id=parent,
            )

        history = networks.list_versions(KEY)
        assert parent not in {info.version_id for info in history}
        assert all(info.parent_version_id != parent for info in history)
        assert _git.list_refs(tmp_path, GitJsonNetworkWarehouse.build_attempt_refs_prefix()) == []

    def test_a_parent_delete_waits_for_a_publish_holding_the_lock(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        parent = _a_deletable_parent(warehouses)
        solved = _network("solved")
        solved.status = NetworkStatus.SUCCEEDED

        with (
            _every_ref_transaction_held(monkeypatch) as blocked,
            _contended_record_lock(monkeypatch) as at_the_lock,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            publishing = pool.submit(
                warehouses.networks.update,
                KEY,
                SolveResult(RunAttempt(run_id=RUN, attempt_id="attempt-1")),
                "run output",
                status=solved.status,
                parent_version_id=parent,
            )
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(publishing)

            deleting = pool.submit(warehouses.networks.delete_version, KEY, parent)
            assert at_the_lock.wait(timeout=_HELD_WRITE_SECONDS), (
                "the delete did not reach the record lock"
            )
            assert not wait([deleting], timeout=_BLOCKED_SECONDS).done, (
                "the delete proceeded while the publish held the record lock"
            )

            blocked.release.set()
            publishing.result(timeout=_HELD_WRITE_SECONDS)
            # The run's version is published by the time the delete runs its checks, so
            # the parent has a derived version and is refused rather than orphaning it.
            with pytest.raises(VersionHasDerivedVersionsError):
                deleting.result(timeout=_HELD_WRITE_SECONDS)


def _let_the_parent_be_deleted_mid_commit(
    networks: GitJsonNetworkWarehouse, key: NetworkKey, version_id: VersionId
) -> None:
    """Delete ``version_id`` once the publish has resolved it as its parent and
    committed, and before the publish takes the record lock. Once, so the delete's own
    reads do not re-enter this."""
    commit_network = networks._commit_network

    def commit_then_delete_the_parent(
        name_segment: str, save: object, partitions: StoredSeries
    ) -> Any:
        networks._commit_network = commit_network  # type: ignore[method-assign]
        committed = commit_network(name_segment, save, partitions)  # type: ignore[arg-type]
        networks.delete_version(key, version_id)
        return committed

    networks._commit_network = commit_then_delete_the_parent  # type: ignore[method-assign]


class TestAddRacesAProjectDelete:
    """NetworkWarehouse.add validates the project and then writes the network; a
    project delete checks for remaining networks and then removes the project's ref.
    Neither guard sees the other unless both are held under the same project lock,
    and then they interleave into the one state ``add`` exists to refuse: the create
    sees the project, the delete sees no networks, and the network lands after the
    ref is gone.

    Project lock outside, network lock inside, which is the order `_paths` documents
    and `JsonProjectWarehouse.delete` already nests them in.
    """

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        git_networks = GitJsonNetworkWarehouse(tmp_path)
        return Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)

    def test_a_project_delete_waits_for_a_network_being_added(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        warehouses.projects.create(ProjectModel(name=PROJECT))
        entered = threading.Event()
        release = threading.Event()
        networks = warehouses.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)
        real_commit = networks._commit_network

        order: list[str] = []

        def blocking_commit(name_segment: str, save: Any, partitions: StoredSeries) -> Any:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            order.append("add-wrote")
            return real_commit(name_segment, save, partitions)

        monkeypatch.setattr(networks, "_commit_network", blocking_commit)

        with (
            ThreadPoolExecutor(max_workers=2) as pool,
            _watch_the_project_lock(monkeypatch, order) as attempting,
        ):
            adding = pool.submit(warehouses.networks.add, _network(), title="create")
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), _why(adding)

            deleting = pool.submit(warehouses.projects.delete, PROJECT)
            try:
                assert attempting.wait(timeout=_HELD_WRITE_SECONDS), _why(deleting)
            finally:
                release.set()
            adding.result(timeout=_HELD_WRITE_SECONDS)
            # The network landed first, so the delete now has a reason to refuse -
            # rather than removing the project from under it.
            with pytest.raises(ProjectHasNetworksError):
                deleting.result(timeout=_HELD_WRITE_SECONDS)

        assert order[:2] == ["add-wrote", "delete-locked"]
        assert warehouses.projects.exists(PROJECT)
        assert warehouses.networks.exists(KEY)


class TestWorkflowAddRacesAProjectDelete:
    """WorkflowWarehouse.add validates the project and then writes the workflow; a
    project delete checks for remaining workflows and then removes the project's
    record. Neither guard sees the other unless both are held under the same project
    lock, and then they interleave into the one state ``add`` exists to refuse: the add
    sees the project, the delete sees no workflows, and the workflow lands after the
    record is gone. ``_write`` recreates the directory, so the orphan is then readable,
    and a later project of the same name inherits it.

    Project lock outside, record lock inside, which is the order `_paths` documents and
    ``JsonProjectWarehouse.delete`` already nests them in. This is the workflow twin of
    TestAddRacesAProjectDelete above.
    """

    def test_a_project_delete_waits_for_a_workflow_being_added(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        networks = GitJsonNetworkWarehouse(tmp_path)
        workflows = GitJsonWorkflowWarehouse(
            tmp_path,
            partial(has_json_project, tmp_path),
            networks.rename_every_pending_project,
        )
        projects = GitJsonProjectWarehouse(tmp_path, networks, workflows)
        projects.create(ProjectModel(name=PROJECT))
        entered, release = threading.Event(), threading.Event()
        real_write = workflows._write
        order: list[str] = []

        def blocking_write(document: Any, code: str) -> None:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            order.append("add-wrote")
            real_write(document, code)

        monkeypatch.setattr(workflows, "_write", blocking_write)
        save = WorkflowSave(key=WorkflowKey(PROJECT, "raise-gas"), code="# plan\n", title="First")

        with (
            ThreadPoolExecutor(max_workers=2) as pool,
            _watch_the_project_lock(monkeypatch, order) as attempting,
        ):
            adding = pool.submit(workflows.add, save)
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), _why(adding)

            deleting = pool.submit(projects.delete, PROJECT)
            try:
                assert attempting.wait(timeout=_HELD_WRITE_SECONDS), _why(deleting)
            finally:
                release.set()
            adding.result(timeout=_HELD_WRITE_SECONDS)
            # The workflow landed first, so the delete now has a reason to refuse -
            # rather than removing the project from under it.
            with pytest.raises(ProjectHasWorkflowsError):
                deleting.result(timeout=_HELD_WRITE_SECONDS)

        assert order[:2] == ["add-wrote", "delete-locked"]
        assert projects.exists(PROJECT)
        assert workflows.exists(save.key)


class TestProjectUpdateRacesADelete:
    """ProjectWarehouse.update is deliberately unguarded - last-writer-wins between
    concurrent updates, matching the JSON adapter - so its existence check is the
    only thing standing between it and recreating a project a concurrent delete
    just removed. That check must be inside the same lock as the write: held for
    the whole of update's existence-check-then-write, a delete cannot land in
    between the two and can only run before or after update's entire critical
    section, never in the middle of it.
    """

    def test_update_and_a_concurrent_delete_serialize_instead_of_interleaving(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)
        projects.create(ProjectModel(name=PROJECT))

        entered = threading.Event()
        release = threading.Event()
        real_commit_project = GitJsonProjectWarehouse._commit_project

        def blocking_commit_project(
            self: GitJsonProjectWarehouse,
            project: ProjectModel,
            *,
            title: str,
            expected: str | None,
        ) -> StoredProject:
            entered.set()
            release.wait(timeout=_HELD_WRITE_SECONDS)
            return real_commit_project(self, project, title=title, expected=expected)

        monkeypatch.setattr(GitJsonProjectWarehouse, "_commit_project", blocking_commit_project)

        with ThreadPoolExecutor(max_workers=2) as pool:
            updating = pool.submit(projects.update, ProjectModel(name=PROJECT, description="v2"))
            assert entered.wait(timeout=_HELD_WRITE_SECONDS), "update did not reach its write"

            deleting = pool.submit(projects.delete, PROJECT)
            assert not wait([deleting], timeout=_BLOCKED_SECONDS).done, (
                "delete proceeded before update's existence check and write were atomic"
            )

            release.set()
            updating.result(timeout=_HELD_WRITE_SECONDS)
            deleting.result(timeout=_HELD_WRITE_SECONDS)

        # update ran first and held the lock for its whole check-then-write, so it
        # saw the project still there and succeeded; delete then removed it.
        assert not projects.exists(PROJECT)


class TestATipThatMovesDuringTheWrite:
    """The git adapter's window, forced open rather than raced for: another writer
    lands between reading the tip and pointing it at the new commit."""

    def test_the_write_is_refused(self, tmp_path: Path) -> None:
        networks = GitJsonNetworkWarehouse(tmp_path)
        warehouses = Warehouses(GitJsonProjectWarehouse(tmp_path, networks), networks)
        held = _seeded(warehouses)
        _let_another_writer_land_mid_commit(networks, warehouses, held)

        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_1")

    def test_the_other_writer_keeps_its_component(self, tmp_path: Path) -> None:
        networks = GitJsonNetworkWarehouse(tmp_path)
        warehouses = Warehouses(GitJsonProjectWarehouse(tmp_path, networks), networks)
        held = _seeded(warehouses)
        _let_another_writer_land_mid_commit(networks, warehouses, held)
        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_1")

        stored = warehouses.networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["zone_other"]


def _let_another_writer_land_mid_commit(
    networks: GitJsonNetworkWarehouse, warehouses: Warehouses, held: VersionId
) -> None:
    """Commit the caller's version, then write someone else's, once."""
    commit_network = networks._commit_network

    def commit_then_hand_over(name_segment: str, save: object, partitions: StoredSeries) -> Any:
        networks._commit_network = commit_network  # type: ignore[method-assign]
        committed = commit_network(name_segment, save, partitions)  # type: ignore[arg-type]
        _add_a_bus(warehouses, held, "zone_other")
        return committed

    networks._commit_network = commit_then_hand_over  # type: ignore[method-assign]


class TestACreateThatLosesTheRace:
    """A create asserts the record is absent, so losing the race is a duplicate rather
    than a lost update: the same answer the JSON adapter gives, and the one the HTTP
    problem vocabulary spells `network-exists` / `project-exists`.
    """

    def _git(self, root: Path) -> Warehouses:
        networks = GitJsonNetworkWarehouse(root)
        return Warehouses(GitJsonProjectWarehouse(root, networks), networks)

    def test_a_network_another_writer_created_is_a_duplicate(self, tmp_path: Path) -> None:
        warehouses = self._git(tmp_path)
        warehouses.projects.create(ProjectModel(name=PROJECT))
        _let_another_creator_land_mid_commit(warehouses)

        with pytest.raises(NetworkAlreadyExistsError):
            warehouses.networks.add(_network(), "create network")

    def test_a_project_another_writer_created_is_a_duplicate(self, tmp_path: Path) -> None:
        warehouses = self._git(tmp_path)
        _let_another_creator_land_mid_project_commit(warehouses)

        with pytest.raises(ProjectAlreadyExistsError):
            warehouses.projects.create(ProjectModel(name=PROJECT))

    def test_the_network_the_winner_created_survives(self, tmp_path: Path) -> None:
        warehouses = self._git(tmp_path)
        warehouses.projects.create(ProjectModel(name=PROJECT))
        _let_another_creator_land_mid_commit(warehouses)
        with pytest.raises(NetworkAlreadyExistsError):
            warehouses.networks.add(_network(), "create network")

        assert warehouses.networks.get_version(KEY).version.title == "the other create"

    def test_a_git_failure_that_is_not_a_race_still_escapes(self, tmp_path: Path) -> None:
        # The translation reads the ref back rather than git's message, so a failure
        # that left the ref alone must not be reported as a duplicate.
        warehouses = self._git(tmp_path)
        warehouses.projects.create(ProjectModel(name=PROJECT))
        networks = warehouses.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)

        def refuse(root: Path, updates: list[_git.RefUpdate], **_: object) -> None:
            raise GitCommandError(["update-ref", "--stdin"], 1, "interrupted")

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(_git, "update_refs", refuse)
            with pytest.raises(GitCommandError):
                warehouses.networks.add(_network(), "create network")


def _let_another_creator_land_mid_commit(warehouses: Warehouses) -> None:
    """Create the same network from another writer while this one is mid-commit."""
    networks = warehouses.networks
    assert isinstance(networks, GitJsonNetworkWarehouse)
    commit_network = networks._commit_network

    def commit_then_hand_over(name_segment: str, save: object, partitions: StoredSeries) -> Any:
        networks._commit_network = commit_network  # type: ignore[method-assign]
        committed = commit_network(name_segment, save, partitions)  # type: ignore[arg-type]
        warehouses.networks.add(_network(), "the other create")
        return committed

    networks._commit_network = commit_then_hand_over  # type: ignore[method-assign]


def _let_another_creator_land_mid_project_commit(warehouses: Warehouses) -> None:
    """Create the same project from another writer while this one is mid-commit."""
    projects = warehouses.projects
    assert isinstance(projects, GitJsonProjectWarehouse)
    commit_onto = projects._commit_project_onto

    def commit_then_hand_over(ref: str, tree_sha: str, title: str) -> str:
        projects._commit_project_onto = commit_onto  # type: ignore[method-assign]
        commit_sha = commit_onto(ref, tree_sha, title)
        projects.create(ProjectModel(name=PROJECT))
        return commit_sha

    projects._commit_project_onto = commit_then_hand_over  # type: ignore[method-assign]


class TestAStaleParentOnTheNonVersionedAdapter:
    """The JSON adapter only. It stores no version genealogy at all, so a
    parent_version_id naming a superseded version is not a conflict - it is
    simply ignored, and the write proceeds against whatever is on disk now."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        networks = JsonNetworkWarehouse(tmp_path)
        return Warehouses(JsonProjectWarehouse(tmp_path, networks), networks)

    def test_a_write_naming_a_superseded_parent_is_not_refused(
        self, warehouses: Warehouses
    ) -> None:
        held = _seeded(warehouses)
        _add_a_bus(warehouses, held, "zone_1")

        _add_a_bus(warehouses, held, "zone_2")  # does not raise

    def test_both_writes_are_kept(self, warehouses: Warehouses) -> None:
        # Each call reads the current file immediately before writing it, so
        # even with no conflict guard, a sequential caller loses nothing here -
        # unlike TestConcurrentWriters, where several callers read concurrently.
        held = _seeded(warehouses)
        _add_a_bus(warehouses, held, "zone_1")
        _add_a_bus(warehouses, held, "zone_2")

        stored = warehouses.networks.get_version(KEY).network
        assert {component.name for component in stored.components} == {"zone_1", "zone_2"}


_WRITES_IN_THE_RACE = 50

_HELD_WRITE_SECONDS = 30.0
"""Upper bound on how long a deliberately blocked writer stays inside write_text."""

_BLOCKED_SECONDS = 0.5
"""How long something blocked is given to prove it is blocked. Short on purpose: this
one has to expire on every run, so a generous value would only slow the suite."""

_UNBLOCKED_SECONDS = 10.0
"""How long a call that must not wait is given to finish. Below _HELD_WRITE_SECONDS, so a
blocked call cannot finish by the hold's own timeout."""


class _AGuardedRecord(NamedTuple):
    """One record kind's write and read, so the same scenario runs against both
    adapters rather than being copied per adapter."""

    write: Callable[[Warehouses, str], None]
    read: Callable[[Warehouses], str]


def _write_a_network(warehouses: Warehouses, marker: str) -> None:
    warehouses.networks.update(KEY, _network(marker), f"write {marker}")


def _read_a_network(warehouses: Warehouses) -> str:
    """The marker the last write left, or "" before the first of them."""
    components = warehouses.networks.get_version(KEY).network.components
    return components[0].name if components else ""


def _write_a_project(warehouses: Warehouses, marker: str) -> None:
    warehouses.projects.update(ProjectModel(name=PROJECT, description=marker))


def _read_a_project(warehouses: Warehouses) -> str:
    return warehouses.projects.get(PROJECT).project.description


_THE_TWO_RECORDS = {
    "network": _AGuardedRecord(_write_a_network, _read_a_network),
    "project": _AGuardedRecord(_write_a_project, _read_a_project),
}


@pytest.fixture(params=list(_THE_TWO_RECORDS))
def record(request: pytest.FixtureRequest) -> _AGuardedRecord:
    return _THE_TWO_RECORDS[str(request.param)]


class TestAReadDuringAWrite:
    """The JSON adapter only. atomic_write renames a .tmp file over the record, and on
    Windows an open of a delete-pending file fails while Path.exists answers False, so
    an unguarded read raises an OSError or reports the record as absent. The git
    adapter reads through git rather than the record file.

    Only Windows breaks that way, so the racing test below cannot fail on Linux or
    macOS; the first test asserts the exclusion itself and fails anywhere without it.

    Do not skip the racing test off Windows. A deadlock or a lost update introduced by
    the read lock fails it on any platform, and a skipif would drop that.
    """

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        networks = JsonNetworkWarehouse(tmp_path)
        return Warehouses(JsonProjectWarehouse(tmp_path, networks), networks)

    def test_a_read_waits_for_the_write_it_meets(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses, record: _AGuardedRecord
    ) -> None:
        _seeded(warehouses)

        with _every_write_held(monkeypatch) as blocked, ThreadPoolExecutor(max_workers=2) as pool:
            writing = pool.submit(record.write, warehouses, _THE_HELD_MARKER)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(writing)
            reading = pool.submit(record.read, warehouses)
            assert not wait([reading], timeout=_BLOCKED_SECONDS).done, "the read did not wait"
            blocked.release.set()
            assert reading.result(timeout=_HELD_WRITE_SECONDS) == _THE_HELD_MARKER

    def test_a_read_racing_a_write_never_fails(
        self, warehouses: Warehouses, record: _AGuardedRecord
    ) -> None:
        _seeded(warehouses)
        race = _ARace(threading.Event(), threading.Event())

        with ThreadPoolExecutor(max_workers=2) as pool:
            reading = pool.submit(_read_until_the_writer_is_done, record, warehouses, race)
            writing = pool.submit(_rewrite_the_record, record, warehouses, race)

        writing.result()
        # The reader waves the writer off, so a slow pool cannot end the race first.
        assert reading.result() > 0
        assert record.read(warehouses) == _marker_of(_WRITES_IN_THE_RACE - 1)


@contextmanager
def _watch_the_project_lock(
    monkeypatch: pytest.MonkeyPatch, order: list[str]
) -> Iterator[threading.Event]:
    """A project delete takes the project record's lock through ``ProjectMirror.hold``,
    where an add takes the same lock through ``_project_gate.project_lock``, so this
    catches the delete alone.

    The event fires as the delete arrives at that lock, and ``order`` records the moment
    the lock is granted. A test then proves exclusion by the order of its entries, rather
    than by waiting a timeout out: without the writer's project lock the delete is granted
    the lock while the writer is still blocked, so ``delete-locked`` comes first.
    """
    attempting = threading.Event()
    held = ProjectMirror.hold

    @contextmanager
    def hold(mirror: ProjectMirror, name: str) -> Iterator[None]:
        attempting.set()
        with held(mirror, name):
            order.append("delete-locked")
            yield

    monkeypatch.setattr(ProjectMirror, "hold", hold)
    yield attempting


def _why(writing: Future[Any]) -> str:
    """A writer that failed before write_text reports its own error rather than the
    "no writer arrived" the wait would otherwise time out into."""
    return f"no writer arrived: {writing.exception(timeout=0) if writing.done() else 'still busy'}"


class _ABlockedWrite(NamedTuple):
    entered: threading.Event
    release: threading.Event


_THE_HELD_MARKER = "zone_1"


@contextmanager
def _every_write_held(monkeypatch: pytest.MonkeyPatch) -> Iterator[_ABlockedWrite]:
    """Stop a writer inside atomic_write, where it holds the record lock. Released on
    the way out, so a failing assertion does not leave the writer waiting."""
    blocked = _ABlockedWrite(threading.Event(), threading.Event())
    real_write_text = Path.write_text

    def blocking_write_text(self: Path, data: str, *args: object, **kwargs: object) -> int:
        blocked.entered.set()
        blocked.release.wait(timeout=_HELD_WRITE_SECONDS)
        return real_write_text(self, data, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "write_text", blocking_write_text)
    try:
        yield blocked
    finally:
        blocked.release.set()


@contextmanager
def _every_ref_transaction_held(monkeypatch: pytest.MonkeyPatch) -> Iterator[_ABlockedWrite]:
    """Stop a writer inside the git ref transaction, where _write_version holds the
    record lock. Released on the way out, so a failing assertion does not leave the
    writer waiting out its whole timeout."""
    blocked = _ABlockedWrite(threading.Event(), threading.Event())
    real_update_refs = _git.update_refs

    def blocking_update_refs(
        root: Path, updates: list[_git.RefUpdate], *, writer: GitWriter | None = None
    ) -> None:
        blocked.entered.set()
        blocked.release.wait(timeout=_HELD_WRITE_SECONDS)
        real_update_refs(root, updates, writer=writer)

    monkeypatch.setattr(_git, "update_refs", blocking_update_refs)
    try:
        yield blocked
    finally:
        blocked.release.set()


class TestVersionIdMatchesTheModelItWasReadWith:
    """The JSON adapter only. version_id is read from the record file separately
    from the model - a caller must not see one write's model paired with the next
    write's version_id.
    """

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        networks = JsonNetworkWarehouse(tmp_path)
        return Warehouses(JsonProjectWarehouse(tmp_path, networks), networks)

    def test_get_version_is_not_raced_by_a_write(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        held = _seeded(warehouses)
        before = warehouses.networks.list_versions(KEY)[0].version_id

        with (
            _every_version_info_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            reading = pool.submit(warehouses.networks.get_version, KEY)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(reading)
            writing = pool.submit(_add_a_bus, warehouses, held, "zone_1")
            # An unguarded writer needs no lock here, so this is enough time for it to
            # land before the read's blocked stat resumes - reproducing the race this
            # guards against. A guarded writer stays blocked past this window instead.
            wait([writing], timeout=_BLOCKED_SECONDS)
            blocked.release.set()
            version = reading.result(timeout=_HELD_WRITE_SECONDS)
            writing.result(timeout=_HELD_WRITE_SECONDS)

        assert version.version.version_id == before
        assert version.network.components == ()

    def test_list_versions_is_not_raced_by_a_write(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        held = _seeded(warehouses)
        before = warehouses.networks.list_versions(KEY)[0].version_id

        with (
            _every_version_info_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            reading = pool.submit(warehouses.networks.list_versions, KEY)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(reading)
            writing = pool.submit(_add_a_bus, warehouses, held, "zone_1")
            # An unguarded writer needs no lock here, so this is enough time for it to
            # land before the read's blocked stat resumes - reproducing the race this
            # guards against. A guarded writer stays blocked past this window instead.
            wait([writing], timeout=_BLOCKED_SECONDS)
            blocked.release.set()
            history = reading.result(timeout=_HELD_WRITE_SECONDS)
            writing.result(timeout=_HELD_WRITE_SECONDS)

        assert history[0].version_id == before

    def test_list_summaries_is_not_raced_by_a_write(
        self, monkeypatch: pytest.MonkeyPatch, warehouses: Warehouses
    ) -> None:
        held = _seeded(warehouses)
        before = warehouses.networks.list_versions(KEY)[0].version_id

        with (
            _every_version_info_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            reading = pool.submit(warehouses.networks.list_summaries, limit=10)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(reading)
            writing = pool.submit(_add_a_bus, warehouses, held, "zone_1")
            # An unguarded writer needs no lock here, so this is enough time for it to
            # land before the read's blocked stat resumes - reproducing the race this
            # guards against. A guarded writer stays blocked past this window instead.
            wait([writing], timeout=_BLOCKED_SECONDS)
            blocked.release.set()
            page = reading.result(timeout=_HELD_WRITE_SECONDS)
            writing.result(timeout=_HELD_WRITE_SECONDS)

        assert page.items[0].version_id == before


@contextmanager
def _every_version_info_held(monkeypatch: pytest.MonkeyPatch) -> Iterator[_ABlockedWrite]:
    """Stop the first reader where it builds the version info, after its content read,
    since the version_id must come from that same read. Only the first call blocks, so
    the racing writer's own reads and writes proceed normally; released on the way out,
    so a failing assertion does not leave the reader waiting.

    Patches the function rather than Path.stat directly: Path.exists() (used by the
    lock acquisition every read and write starts with) calls Path.stat() too, so
    blocking there stops a caller before it ever takes the lock this is meant to
    check the scope of.
    """
    blocked = _ABlockedWrite(threading.Event(), threading.Event())
    real_version_info = json_network_warehouse._build_version_info_in

    def blocking_version_info(
        payload: dict[str, Any], path: Path, created_at: datetime, status: NetworkStatus
    ) -> VersionInfo:
        if not blocked.entered.is_set():
            blocked.entered.set()
            blocked.release.wait(timeout=_HELD_WRITE_SECONDS)
        return real_version_info(payload, path, created_at, status)

    monkeypatch.setattr(json_network_warehouse, "_build_version_info_in", blocking_version_info)
    try:
        yield blocked
    finally:
        blocked.release.set()


def _marker_of(index: int) -> str:
    return f"zone_{index}"


class _ARace(NamedTuple):
    """The writer starts only once the reader is in, so the reader cannot come away
    with nothing on a runner that starts the two far apart."""

    first_read: threading.Event
    writer_done: threading.Event


def _rewrite_the_record(record: _AGuardedRecord, warehouses: Warehouses, race: _ARace) -> None:
    try:
        assert race.first_read.wait(timeout=_HELD_WRITE_SECONDS), "no reader arrived"
        for index in range(_WRITES_IN_THE_RACE):
            record.write(warehouses, _marker_of(index))
    finally:
        # In a finally, or a write that fails leaves the reader looping for good.
        race.writer_done.set()


def _read_until_the_writer_is_done(
    record: _AGuardedRecord, warehouses: Warehouses, race: _ARace
) -> int:
    reads = 0
    while not race.writer_done.is_set():
        record.read(warehouses)
        reads += 1
        race.first_read.set()
    return reads


_A_SECOND_PROCESS_HOLDING_THE_LOCK = """
import sys, time
from pathlib import Path
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import record_lock

with record_lock(Path(sys.argv[1])):
    print("hold", flush=True)
    time.sleep(float(sys.argv[2]))
"""

_HELD_BY_THE_CHILD_SECONDS = 3.0


class TestASecondProcess:
    def test_a_record_another_process_holds_cannot_be_taken(self, tmp_path: Path) -> None:
        """A thread lock would not reach a second process, and two servers over one
        storage root is a deployment nobody has to rule out."""
        path = tmp_path / "networks" / "acme" / "baseline.json"
        path.parent.mkdir(parents=True)
        child = subprocess.Popen(
            [
                sys.executable,
                "-c",
                _A_SECOND_PROCESS_HOLDING_THE_LOCK,
                str(path),
                str(_HELD_BY_THE_CHILD_SECONDS),
            ],
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            assert child.stdout is not None
            assert child.stdout.readline().strip() == "hold"

            with pytest.raises(Timeout):
                FileLock(str(path) + ".lock").acquire(timeout=_BLOCKED_SECONDS)
        finally:
            child.kill()
            child.wait()


class TestTwoWorkflowSavesRaceForTheNextVersion:
    """Both writers name the same current version, so exactly one may append. The record
    lock is what decides it: without it the two read that version together, and the second
    write lands on top of the first rather than being refused.
    """

    @pytest.fixture
    def workflows(self, tmp_path: Path) -> JsonWorkflowWarehouse:
        networks = JsonNetworkWarehouse(tmp_path)
        projects = JsonProjectWarehouse(tmp_path, networks)
        projects.create(ProjectModel(name=PROJECT))
        return JsonWorkflowWarehouse(tmp_path, projects.exists, lambda project: None)

    def test_the_second_save_waits_at_the_lock_and_is_then_refused(
        self, workflows: JsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        current = workflows.add(_a_workflow_save("First")).version.version_id

        with (
            _every_write_held(monkeypatch) as blocked,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            saving = pool.submit(workflows.save, _a_workflow_save("A"), expected_version_id=current)
            assert blocked.entered.wait(timeout=_HELD_WRITE_SECONDS), _why(saving)
            waiting = pool.submit(
                workflows.save, _a_workflow_save("B"), expected_version_id=current
            )
            assert not wait([waiting], timeout=_BLOCKED_SECONDS).done, (
                "the second save proceeded while the first held the record lock"
            )

            blocked.release.set()
            saving.result(timeout=_HELD_WRITE_SECONDS)
            with pytest.raises(WorkflowChangedError):
                waiting.result(timeout=_HELD_WRITE_SECONDS)

        assert len(workflows.list_versions(_WORKFLOW_KEY)) == 2


_WORKFLOW_KEY = WorkflowKey(PROJECT, "raise-gas")


def _a_workflow_save(title: str) -> WorkflowSave:
    return WorkflowSave(key=_WORKFLOW_KEY, code=f"# {title}\nTARGET = 1\n", title=title)
