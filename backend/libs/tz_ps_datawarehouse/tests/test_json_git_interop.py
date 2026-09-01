"""Records written for NON_VERSIONED, imported into git.

One direction only. A git warehouse writes nothing the JSON adapter reads, so going
the other way is ``conversion.convert_to_non_versioned`` and is covered there.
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
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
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
