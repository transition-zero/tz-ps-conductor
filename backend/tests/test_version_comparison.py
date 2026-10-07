from __future__ import annotations

import json
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_models import ComponentModel, NetworkModel, ProjectModel, VersionId

from tz_ps_composer import Project
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_composer.version_comparison import (
    ChangedComponent,
    ComponentTypeComparison,
    FieldChange,
    SeriesComparison,
)

_LONG = 600
"""Past the 512 values a stored version keeps in its document, so the series sits in
parquet."""


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(_LONG)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    attributes: dict[str, Any] = {"component_type": "Generator", "name": "gas", "bus": "zone_1"}
    network.add_or_replace(ComponentModel(**attributes))
    return network


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED], ids=lambda kind: kind.value
)
def project(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> Project:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": request.param.value}}))
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(), "create network")
    body = {"generators": {"p_max_pu": {"gas": [0.5] * _LONG}}}
    Project.get("acme").write_series(
        "baseline", [json.dumps(body).encode("utf-8")], title="update series"
    )
    return Project.get("acme")


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a comparison must build no model and read no series' values")


def test_a_comparison_builds_no_model_and_reads_no_parquet(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    current = project.get_network_record("baseline").version.version_id
    monkeypatch.setattr(NetworkModel, "model_validate", _refuse)
    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)

    # Act
    comparison = project.compare_versions("baseline", VersionId(current), VersionId(current))

    # Assert
    assert comparison.components == {}
    assert comparison.series == SeriesComparison(added=(), removed=(), changed=())


def test_extra_attributes_are_compared_as_json_values(monkeypatch: pytest.MonkeyPatch) -> None:
    """``1`` and ``true`` are equal to Python, and differ as the values a client reads."""
    # Arrange
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"warehouse_kind": WarehouseKind.GIT.value}})
    )
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    before = warehouse.networks.add(_build_bus_network(tag=1), "create network")
    after = warehouse.networks.update(
        _build_bus_network(tag=True, note="moved").network_key,
        _build_bus_network(tag=True, note="moved"),
        "retag",
    )

    # Act
    comparison = Project.get("acme").compare_versions(
        "baseline", before.version_id, after.version_id
    )

    # Assert
    assert comparison.components == {
        "buses": ComponentTypeComparison(
            added=(),
            removed=(),
            changed=(
                ChangedComponent(
                    "zone_1",
                    (FieldChange("note", None, "moved"), FieldChange("tag", 1, True)),
                ),
            ),
        )
    }


def _build_bus_network(**extra: Any) -> NetworkModel:
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=tz_ps_pypsa.FRAMEWORK_NAME
    )
    attributes: dict[str, Any] = {"component_type": "Bus", "name": "zone_1", **extra}
    network.set_components([ComponentModel(**attributes)])
    return network
