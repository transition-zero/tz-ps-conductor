from __future__ import annotations

import json
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    ProjectModel,
)

from tz_ps_composer import Project
from tz_ps_composer.dependencies import get_warehouse

_RENAMING_FRAMEWORK = "renaming_fw"


class _RenamingFramework(Framework):
    """Declares a Load under the url token "demands", where pypsa says "loads"."""

    @property
    def name(self) -> str:
        return _RENAMING_FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(name="Bus", framework_name=self.name, url_token="buses"),
            ComponentType(name="Load", framework_name=self.name, url_token="demands"),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture
def renaming_framework() -> None:
    Framework.register(_RenamingFramework())


def _build_network(framework_name: str) -> NetworkModel:
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=framework_name, timesteps=("t0", "t1")
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    # Splatted: ComponentModel carries its attributes as extras.
    load: dict[str, Any] = {"component_type": "Load", "name": "demand", "bus": "zone_1"}
    network.add_or_replace(ComponentModel(**load))
    return network


def test_a_read_at_an_earlier_version_keys_its_series_by_that_versions_framework(
    renaming_framework: None,
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(tz_ps_pypsa.FRAMEWORK_NAME), "create network")
    body = json.dumps({"loads": {"p_set": {"demand": [1.0, 2.0]}}}).encode("utf-8")
    written = Project.get("acme").write_series("baseline", [body], title="update series")
    warehouse.networks.update(
        NetworkKey(project="acme", name="baseline"),
        _build_network(_RENAMING_FRAMEWORK),
        "change framework",
    )

    # Act
    read = Project.get("acme").read_series(
        "baseline", version_id=written.version_id, url_tokens=("loads",)
    )

    # Assert
    held = json.loads(b"".join(read.iterate_json()))
    assert held["series"] == {"loads": {"p_set": {"demand": [1.0, 2.0]}}}


def test_the_index_at_an_earlier_version_keys_its_series_by_that_versions_framework(
    renaming_framework: None,
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(tz_ps_pypsa.FRAMEWORK_NAME), "create network")
    body = json.dumps({"loads": {"p_set": {"demand": [1.0, 2.0]}}}).encode("utf-8")
    written = Project.get("acme").write_series("baseline", [body], title="update series")
    warehouse.networks.update(
        NetworkKey(project="acme", name="baseline"),
        _build_network(_RENAMING_FRAMEWORK),
        "change framework",
    )

    # Act
    index = Project.get("acme").get_series_index(
        "baseline", version_id=written.version_id, url_tokens=("loads",)
    )

    # Assert
    assert [(held.identity.identifier, held.length) for held in index.series] == [
        ("Load.demand.p_set", 2)
    ]


def test_the_index_is_read_at_the_version_whose_framework_built_the_filter(
    renaming_framework: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(tz_ps_pypsa.FRAMEWORK_NAME), "create network")
    body = json.dumps({"loads": {"p_set": {"demand": [1.0, 2.0]}}}).encode("utf-8")
    written = Project.get("acme").write_series("baseline", [body], title="update series")
    key = NetworkKey(project="acme", name="baseline")
    get_record = warehouse.networks.get_record

    def get_record_then_change_framework(*args: Any, **kwargs: Any) -> Any:
        record = get_record(*args, **kwargs)
        monkeypatch.setattr(warehouse.networks, "get_record", get_record)
        warehouse.networks.update(key, _build_network(_RENAMING_FRAMEWORK), "change framework")
        return record

    monkeypatch.setattr(warehouse.networks, "get_record", get_record_then_change_framework)

    # Act
    index = Project.get("acme").get_series_index("baseline", url_tokens=("loads",))

    # Assert
    assert index.record.version.version_id == written.version_id
