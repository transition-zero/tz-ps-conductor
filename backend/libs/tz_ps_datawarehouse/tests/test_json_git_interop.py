"""Interop between the two backends: records written for NON_VERSIONED can be
imported into git (``TestTheImportLeavesItsSource``, one-shot, on first construction
- see ``test_git_migration.py``), and every git write that moves "current" mirrors
itself into the same JSON/parquet layout NON_VERSIONED reads
(``TestTheGitWarehouseWritesWhatJsonReads``), so switching ``warehouse_kind`` to
``NON_VERSIONED`` needs no separate step either way.
"""

from __future__ import annotations

from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    GitCommandError,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkSave,
    SolveOutput,
)
from tz_ps_datawarehouse.adapters.outbound import _git, json_network_warehouse
from tz_ps_datawarehouse.adapters.outbound._paths import (
    network_record,
    project_record,
    series_directories,
)
from tz_ps_datawarehouse.adapters.outbound.stored_network import StoredNetwork
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
)

KEY = NetworkKey(project="acme", name="baseline")


class Pair(NamedTuple):
    projects: JsonProjectWarehouse | GitJSONProjectWarehouse
    networks: JsonNetworkWarehouse | GitJSONNetworkWarehouse


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _json_pair(root: Path) -> Pair:
    networks = JsonNetworkWarehouse(root)
    return Pair(JsonProjectWarehouse(root, networks), networks)


def _git_pair(root: Path) -> Pair:
    networks = GitJSONNetworkWarehouse(root)
    return Pair(GitJSONProjectWarehouse(root, networks), networks)


def _network(*, components: tuple[ComponentModel, ...] = ()) -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.set_components(list(components))
    return network


def _bus(name: str) -> ComponentModel:
    return ComponentModel(name=name, component_type="Bus")


class TestTheImportLeavesItsSource:
    def test_the_network_it_imported_is_still_readable_on_json(self, tmp_path: Path) -> None:
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.projects.add_network(_network(components=(_bus("b1"),)), title="v1")

        _git_pair(tmp_path)

        stored = _json_pair(tmp_path).networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_the_project_it_imported_is_still_readable_on_json(self, tmp_path: Path) -> None:
        _json_pair(tmp_path).projects.create(ProjectModel(name="acme", description="kept"))

        _git_pair(tmp_path)

        assert _json_pair(tmp_path).projects.get("acme").description == "kept"


class TestTheGitWarehouseWritesWhatJsonReads:
    """The mirror: a write through the git adapters that moves "current" is
    immediately readable through the JSON adapters, with no conversion step."""

    def test_a_network_created_through_git_is_readable_on_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(components=(_bus("b1"),)), title="v1")

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_an_update_moves_what_json_reads(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")

        git.networks.update(NetworkSave(_network(components=(_bus("b1"),)), "v2"))

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_add_run_version_does_not_touch_the_json_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        created = git.projects.add_network(_network(), title="v1")
        before = JsonNetworkWarehouse(tmp_path).get_version(KEY).version.version_id

        git.networks.add_run_version(
            SolveOutput(
                network=_network(components=(_bus("solved"),)),
                title="run output",
                run_id="run-1",
                attempt_id="attempt-1",
                parent_version_id=created.version_id,
            )
        )

        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY)
        assert mirrored.network.components == ()
        assert mirrored.version.version_id == before

    def test_deleting_a_network_removes_its_json_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        record = network_record(tmp_path, KEY.project, KEY.name)
        assert record.exists()

        git.networks.delete(KEY)

        assert not record.exists()
        assert series_directories(record) == []

    def test_a_project_created_through_git_is_readable_on_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)

        git.projects.create(ProjectModel(name="acme", description="kept"))

        assert JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).get(
            "acme"
        ).description == ("kept")

    def test_updating_a_project_moves_what_json_reads(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="first"))

        git.projects.update(ProjectModel(name="acme", description="second"))

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert json_projects.get("acme").description == "second"

    def test_deleting_a_project_removes_its_json_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        git.projects.delete("acme")

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert not json_projects.exists("acme")

    def test_materializing_the_unassigned_project_writes_its_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)

        git.projects.get("")

        assert "" in [
            project.name
            for project in JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).list()
        ]

    def test_a_long_series_reaches_the_json_record_as_parquet(self, tmp_path: Path) -> None:
        values = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        git.projects.add_network(network, title="v1")

        record = network_record(tmp_path, KEY.project, KEY.name)
        assert len(series_directories(record)) == 1
        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        held = stored.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {each.attribute: each.values for each in held.parameters}["p"] == values

    def test_the_json_record_carries_gits_creation_time(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        created_at = git.networks.get_record(KEY).created_at

        git.networks.update(NetworkSave(_network(components=(_bus("b1"),)), "v2"))

        assert JsonNetworkWarehouse(tmp_path).get_record(KEY).created_at == created_at

    def test_a_rejected_ref_write_writes_no_json_record(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = GitJSONNetworkWarehouse(tmp_path)

        def rejected(root: Path, updates: list[_git.RefUpdate]) -> None:
            raise GitCommandError(["update-ref", "--stdin"], 1, "interrupted")

        monkeypatch.setattr(_git, "update_refs", rejected)

        with pytest.raises(GitCommandError):
            git._insert(_network(), title="v1")

        monkeypatch.undo()
        assert not network_record(tmp_path, KEY.project, KEY.name).exists()

    def test_a_failed_mirror_write_fails_the_call(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def fails(path: Path, text: str) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(json_network_warehouse, "atomic_write", fails)
        git = GitJSONNetworkWarehouse(tmp_path)

        with pytest.raises(RuntimeError):
            git._insert(_network(), title="v1")

        monkeypatch.undo()
        # Git already committed - the failure is the mirror's alone, and the caller
        # sees it rather than a silently stale mirror.
        assert git.exists(KEY)
        assert not network_record(tmp_path, KEY.project, KEY.name).exists()

    def test_updating_a_network_git_holds_without_a_json_record_writes_one(
        self, tmp_path: Path
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        JsonNetworkWarehouse(tmp_path).delete(KEY)
        assert not JsonNetworkWarehouse(tmp_path).exists(KEY)

        git.networks.update(NetworkSave(_network(components=(_bus("b1"),)), "v2"))

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_reconstructing_after_a_normal_update_finds_no_divergence(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # The live write path must record the same publish marker the migration
        # scan checks, or every reconstruction would mistake its own mirror for one
        # edited outside git and reconcile a phantom diff.
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        git.networks.update(NetworkSave(_network(components=(_bus("b1"),)), "v2"))

        def fails(*args: object, **kwargs: object) -> None:
            raise AssertionError("an unchanged mirror should not be reloaded")

        monkeypatch.setattr(StoredNetwork, "load", fails)

        reconstructed = GitJSONNetworkWarehouse(tmp_path)

        assert len(reconstructed.get_history(KEY)) == 2

    def test_a_failed_mirror_removal_leaves_the_network_undeleted(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        record = network_record(tmp_path, KEY.project, KEY.name)
        assert record.exists()

        def fails(self: JsonNetworkWarehouse, key: NetworkKey) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(JsonNetworkWarehouse, "delete", fails)
        with pytest.raises(RuntimeError):
            git.networks.delete(KEY)
        monkeypatch.undo()
        # The mirror removal is what failed, so git must not have moved either -
        # otherwise a loose file with no ref left behind would read as a brand
        # new record on the next construction, resurrecting what was deleted.
        assert git.networks.exists(KEY)
        assert record.exists()

        git.networks.delete(KEY)

        assert not git.networks.exists(KEY)
        assert not record.exists()

    def test_a_failed_mirror_removal_leaves_the_project_undeleted(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        record = project_record(tmp_path, "acme")
        assert record.exists()

        def fails(self: JsonProjectWarehouse, name: str) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(JsonProjectWarehouse, "delete", fails)
        with pytest.raises(RuntimeError):
            git.projects.delete("acme")
        monkeypatch.undo()
        assert git.projects.exists("acme")
        assert record.exists()

        git.projects.delete("acme")

        assert not git.projects.exists("acme")
        assert not record.exists()
