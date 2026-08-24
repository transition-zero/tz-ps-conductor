"""One warehouse root, both adapters: whatever the git adapter writes must
stay readable by the JSON adapter, so uninstalling git, reconfiguring, or
rolling back never strands a record.

Interoperability is one-way by design. The git adapter answers from git and
never reads the mirror back, so a write made through the JSON adapter while
git refs exist is invisible to the git adapter.
"""

from __future__ import annotations

from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import MAX_INLINE_SERIES_LENGTH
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


class TestGitWritesAreReadableByJson:
    def test_a_project_created_on_git_is_readable_on_json(self, tmp_path: Path) -> None:
        _git_pair(tmp_path).projects.create(ProjectModel(name="acme", description="kept"))

        assert _json_pair(tmp_path).projects.get("acme").description == "kept"

    def test_a_network_created_on_git_is_readable_on_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")

        assert _json_pair(tmp_path).networks.get_version(KEY).network.network_key == KEY

    def test_json_sees_the_current_version_after_a_git_update(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        git.networks.update(_network(components=(_bus("b1"),)), title="v2")

        stored = _json_pair(tmp_path).networks.get_version(KEY).network

        assert [component.name for component in stored.components] == ["b1"]

    def test_json_reports_a_fixed_version_number_regardless_of_git_history(
        self, tmp_path: Path
    ) -> None:
        # The mirror carries no version metadata: reading it through the JSON
        # adapter always reports version 1, no matter how many git updates landed.
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        git.networks.update(_network(), title="v2")

        history = _json_pair(tmp_path).networks.get_history(KEY)

        assert [info.version_number for info in history] == [1]

    def test_json_lists_networks_created_on_git(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")

        assert _json_pair(tmp_path).networks.list() == [KEY]

    def test_a_network_deleted_on_git_is_gone_from_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.projects.add_network(_network(), title="v1")
        git.networks.delete(KEY)

        assert _json_pair(tmp_path).networks.list() == []


class TestRoundTrip:
    def test_json_then_git_then_json_still_reads_the_network(self, tmp_path: Path) -> None:
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.projects.add_network(_network(components=(_bus("b1"),)), title="v1")

        _git_pair(tmp_path)

        stored = _json_pair(tmp_path).networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_json_then_git_then_json_still_reads_the_project(self, tmp_path: Path) -> None:
        _json_pair(tmp_path).projects.create(ProjectModel(name="acme", description="kept"))

        _git_pair(tmp_path)

        assert _json_pair(tmp_path).projects.get("acme").description == "kept"

    def test_work_done_while_on_git_survives_the_switch_back(self, tmp_path: Path) -> None:
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.projects.add_network(_network(), title="v1")

        git = _git_pair(tmp_path)
        git.networks.update(_network(components=(_bus("added-on-git"),)), title="v2")
        git.projects.add_network(
            NetworkModel(project_name="acme", name="second", framework_name="pypsa"), title="v1"
        )

        back = _json_pair(tmp_path)
        assert back.networks.list() == [KEY, NetworkKey(project="acme", name="second")]
        assert [
            component.name for component in back.networks.get_version(KEY).network.components
        ] == ["added-on-git"]


class TestALongSeriesSurvivesTheSwitchBack:
    """The mirror is what a switch back to NON_VERSIONED reads, so it has to carry the
    partitions as well as the document. Without them the numbers come back empty, which
    reads as a network that simply holds nothing rather than as a failure."""

    def _with_a_long_series(self) -> tuple[NetworkModel, tuple[float, ...]]:
        values = tuple(float(index) for index in range(MAX_INLINE_SERIES_LENGTH + 1))
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network, values

    def _read_back_on_json(self, root: Path) -> NetworkModel:
        return _json_pair(root).networks.get_version(KEY).network

    def test_the_numbers_come_back(self, tmp_path: Path) -> None:
        network, values = self._with_a_long_series()
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name=KEY.project))
        git.projects.add_network(network, title="create network")

        read = self._read_back_on_json(tmp_path)

        held = read.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == values

    def test_a_later_version_replaces_the_mirrored_partitions(self, tmp_path: Path) -> None:
        """The mirror holds the current version only, so a stale partition left behind
        would be read as part of a version that no longer references it."""
        network, _ = self._with_a_long_series()
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name=KEY.project))
        first = git.projects.add_network(network, title="create network")
        changed = tuple(value * 2 for value in range(MAX_INLINE_SERIES_LENGTH + 1))
        network.get(ComponentKey(name="gas", component_type="Generator")).set_parameter(  # type: ignore[union-attr]
            Parameter(attribute="p", values=changed), check_capability=False
        )
        git.networks.update(network, title="again", parent_version_id=first.version_id)

        read = self._read_back_on_json(tmp_path)

        held = read.get(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == changed
