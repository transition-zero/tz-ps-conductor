"""Every name the models accept must round-trip through every warehouse
adapter, so this suite runs one name set against all of them.

The names here are the ones a storage layer is tempted to reject or
collapse: git-special characters, filesystem-special characters, and
case-only variants.

A project or network name must also fit in a URL path segment (see
``validate_addressable_name``), so "/", "?", "#", "." and ".." are absent
here: the models refuse them before an adapter ever sees one.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel

AWKWARD_NAMES = [
    "with space",
    "colon:name",
    "percent%name",
    "star*name",
    "tilde~name",
    "caret^name",
    "bracket[name",
    "back\\slash",
    "dot.name",
    "..leading.dots",
    "@{braces}",
    "trailing.lock",
    "café",
    "日本語",
    "CON",
    "PRN",
    "NUL",
    "COM1",
    "LPT1",
    "aux.txt",
    "x" * 300,
]

HOLDER = "holder"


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
    git_networks = GitJsonNetworkWarehouse(tmp_path)
    yield Warehouses(GitJsonProjectWarehouse(tmp_path, git_networks), git_networks)


def _network(project: str, name: str) -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


@pytest.mark.parametrize("name", AWKWARD_NAMES)
class TestAwkwardNames:
    def test_a_project_round_trips(self, warehouses: Warehouses, name: str) -> None:
        warehouses.projects.create(ProjectModel(name=name, description="kept"))

        assert warehouses.projects.exists(name)
        assert warehouses.projects.get(name).project.description == "kept"
        assert [record.project.name for record in warehouses.projects.list()] == ["", name]

    def test_a_network_round_trips(self, warehouses: Warehouses, name: str) -> None:
        warehouses.projects.create(ProjectModel(name=HOLDER))
        key = NetworkKey(project=HOLDER, name=name)

        warehouses.networks.add(_network(HOLDER, name), "v1")

        assert warehouses.networks.exists(key)
        assert warehouses.networks.get_version(key).network.name == name
        assert warehouses.networks.list() == [key]

    def test_a_network_round_trips_inside_an_awkwardly_named_project(
        self, warehouses: Warehouses, name: str
    ) -> None:
        warehouses.projects.create(ProjectModel(name=name))
        key = NetworkKey(project=name, name="baseline")

        warehouses.networks.add(_network(name, "baseline"), "v1")

        assert [record.key for record in warehouses.projects.list_network_records(name)] == [key]
        assert warehouses.networks.get_version(key).network.project_name == name


class TestReservedAndColliding:
    def test_case_only_project_names_stay_separate(self, warehouses: Warehouses) -> None:
        warehouses.projects.create(ProjectModel(name="acme", description="lower"))
        warehouses.projects.create(ProjectModel(name="Acme", description="upper"))

        assert warehouses.projects.get("acme").project.description == "lower"
        assert warehouses.projects.get("Acme").project.description == "upper"

    def test_case_only_network_names_stay_separate(self, warehouses: Warehouses) -> None:
        warehouses.projects.create(ProjectModel(name=HOLDER))
        warehouses.networks.add(_network(HOLDER, "baseline"), "v1")
        warehouses.networks.add(_network(HOLDER, "Baseline"), "v1")

        assert warehouses.networks.list(HOLDER) == [
            NetworkKey(project=HOLDER, name="Baseline"),
            NetworkKey(project=HOLDER, name="baseline"),
        ]
