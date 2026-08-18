"""A write derived from a read must not discard a write committed in between.

Both adapters are run against the same scenarios, because the guard is part of the
NetworkWarehouse contract rather than of either implementation.
"""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import NamedTuple

import pytest
from filelock import FileLock, Timeout
from tz_ps_datawarehouse import (
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    ProjectWarehouse,
    VersionConflictError,
)
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel, VersionId

PROJECT = "acme"
NETWORK = "baseline"
KEY = NetworkKey(project=PROJECT, name=NETWORK)


class Warehouses(NamedTuple):
    projects: ProjectWarehouse
    networks: NetworkWarehouse


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture(params=["json", "git"])
def warehouses(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Warehouses]:
    if request.param == "json":
        json_networks = JsonNetworkWarehouse(tmp_path)
        yield Warehouses(JsonProjectWarehouse(tmp_path, json_networks), json_networks)
        return
    git_networks = GitJSONNetworkWarehouse(tmp_path)
    yield Warehouses(GitJSONProjectWarehouse(tmp_path, git_networks), git_networks)


def _network(*components: str) -> NetworkModel:
    model = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
    for name in components:
        model.add_or_replace(ComponentModel(component_type="Bus", name=name))
    return model


def _seeded(warehouses: Warehouses) -> VersionId:
    warehouses.projects.create(ProjectModel(name=PROJECT))
    return warehouses.projects.add_network(_network(), title="create network").version_id


def _add_a_bus(warehouses: Warehouses, held: VersionId, name: str) -> None:
    """One request's work: read, append a component, write at the version read."""
    stored = warehouses.networks.get_version(KEY).network
    stored.add_or_replace(ComponentModel(component_type="Bus", name=name))
    warehouses.networks.update(stored, title=f"add {name}", parent_version_id=held)


class TestConcurrentWriters:
    def test_no_write_reported_as_done_is_discarded(self, warehouses: Warehouses) -> None:
        """The invariant, not a count: however the four interleave, a component the
        warehouse said it wrote must still be there. Losing one is the whole finding.
        """
        held = _seeded(warehouses)
        names = [f"zone_{index}" for index in range(4)]

        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            outcomes = {name: pool.submit(_add_a_bus, warehouses, held, name) for name in names}
        written = {name for name, each in outcomes.items() if each.exception() is None}

        stored = warehouses.networks.get_version(KEY).network
        assert written <= {component.name for component in stored.components}

    def test_every_refusal_says_the_network_moved(self, warehouses: Warehouses) -> None:
        held = _seeded(warehouses)
        names = [f"zone_{index}" for index in range(4)]

        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            outcomes = [pool.submit(_add_a_bus, warehouses, held, name) for name in names]
        failures = [each.exception() for each in outcomes if each.exception() is not None]

        # Not "at least one was refused": how many race is up to the scheduler. The
        # deterministic tests below are what prove a refusal happens at all.
        assert all(isinstance(failure, VersionConflictError) for failure in failures)


class TestATipThatMovesDuringTheWrite:
    """The git adapter's window, forced open rather than raced for: another writer
    lands between reading the tip and pointing it at the new commit."""

    def test_the_write_is_refused(self, tmp_path: Path) -> None:
        networks = GitJSONNetworkWarehouse(tmp_path)
        warehouses = Warehouses(GitJSONProjectWarehouse(tmp_path, networks), networks)
        held = _seeded(warehouses)
        _let_another_writer_land_mid_commit(networks, warehouses, held)

        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_1")

    def test_the_other_writer_keeps_its_component(self, tmp_path: Path) -> None:
        networks = GitJSONNetworkWarehouse(tmp_path)
        warehouses = Warehouses(GitJSONProjectWarehouse(tmp_path, networks), networks)
        held = _seeded(warehouses)
        _let_another_writer_land_mid_commit(networks, warehouses, held)
        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_1")

        stored = warehouses.networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["zone_other"]


def _let_another_writer_land_mid_commit(
    networks: GitJSONNetworkWarehouse, warehouses: Warehouses, held: VersionId
) -> None:
    """Commit the caller's version, then write someone else's, once."""
    commit_network = networks._commit_network

    def commit_then_hand_over(name_segment: str, save: object) -> str:
        networks._commit_network = commit_network  # type: ignore[method-assign]
        commit_sha = commit_network(name_segment, save)  # type: ignore[arg-type]
        _add_a_bus(warehouses, held, "zone_other")
        return commit_sha

    networks._commit_network = commit_then_hand_over  # type: ignore[method-assign]


class TestAStaleParentOnTheNonVersionedAdapter:
    """The JSON adapter only. The git adapter keeps every version, so a parent that is
    no longer the tip is a branch it supports rather than a stale read."""

    @pytest.fixture
    def warehouses(self, tmp_path: Path) -> Warehouses:
        networks = JsonNetworkWarehouse(tmp_path)
        return Warehouses(JsonProjectWarehouse(tmp_path, networks), networks)

    def test_a_write_from_a_superseded_version_is_refused(self, warehouses: Warehouses) -> None:
        held = _seeded(warehouses)
        _add_a_bus(warehouses, held, "zone_1")

        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_2")

    def test_the_write_it_would_have_overwritten_survives(self, warehouses: Warehouses) -> None:
        held = _seeded(warehouses)
        _add_a_bus(warehouses, held, "zone_1")
        with pytest.raises(VersionConflictError):
            _add_a_bus(warehouses, held, "zone_2")

        stored = warehouses.networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["zone_1"]


_A_SECOND_PROCESS_HOLDING_THE_LOCK = """
import sys, time
from pathlib import Path
from tz_ps_datawarehouse.adapters.outbound._paths import record_lock

with record_lock(Path(sys.argv[1])):
    print("held", flush=True)
    time.sleep(float(sys.argv[2]))
"""

_HELD_BY_THE_CHILD_SECONDS = 3.0
_BLOCKED_SECONDS = 0.5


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
            assert child.stdout.readline().strip() == "held"

            with pytest.raises(Timeout):
                FileLock(str(path) + ".lock").acquire(timeout=_BLOCKED_SECONDS)
        finally:
            child.kill()
            child.wait()
