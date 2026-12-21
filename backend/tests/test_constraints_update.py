from __future__ import annotations

import json
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig, VersionNotFoundError, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import ComponentModel, CustomConstraint, NetworkModel, ProjectModel
from tz_ps_testing.held_statements import set_duckdb_refusal_outside_held_statements

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_config, get_warehouse

_TIMESTEP_COUNTS = (3, 600)
"""600 is past the 512 values a stored version keeps in its document, so those series sit
in parquet, and 3 keeps them in the document."""

_CONSTRAINTS = (
    CustomConstraint(name="cap", expression='sum(Generator[bus="zone_1"].p_nom) <= 100'),
)


def _build_network(count: int) -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for name, extendable in (("gas", False), ("wind", True)):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": name,
            "bus": "zone_1",
            "p_nom_extendable": extendable,
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


@pytest.fixture(params=_TIMESTEP_COUNTS)
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED], ids=lambda kind: kind.value
)
def project(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch, count: int) -> Project:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": request.param.value}}))
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(count), "create network")
    body = {"generators": {"p_max_pu": {"gas": [0.5] * count, "wind": [0.25] * count}}}
    Project.get("acme").write_series(
        "baseline", [json.dumps(body).encode("utf-8")], title="update series"
    )
    return Project.get("acme")


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a constraints check or edit must read and write no series")


def _refuse_every_series_access(monkeypatch: pytest.MonkeyPatch) -> None:
    set_duckdb_refusal_outside_held_statements(monkeypatch, _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(StoredSeries, "write", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)
    monkeypatch.setattr(Network, "parse_model", _refuse)


def test_the_check_counts_matches_and_reads_no_series(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _refuse_every_series_access(monkeypatch)

    # Act
    check = project.check_constraints("baseline", _CONSTRAINTS)

    # Assert
    assert check.problems == ()
    assert [(each.variables, each.constants) for each in check.quantities] == [(1, 1)]


def test_the_check_reads_the_version_it_names(project: Project) -> None:
    # Arrange
    named = project.get_network_record("baseline").version.version_id
    network = project.get_network("baseline")
    network.remove_component("Generator", "gas")
    project.save_network(network, title="remove gas")

    # Act
    if get_config(StorageConfig).warehouse_kind == WarehouseKind.NON_VERSIONED:
        with pytest.raises(VersionNotFoundError):
            project.check_constraints("baseline", _CONSTRAINTS, version_id=named)
        return
    check = project.check_constraints("baseline", _CONSTRAINTS, version_id=named)

    # Assert
    assert [(count.variables, count.constants) for count in check.quantities] == [(1, 1)]


def _read_input_series(project: Project) -> dict[tuple[str, str], tuple[object, ...]]:
    return {
        (component.name, parameter.attribute): tuple(parameter.values.tolist())
        for component in project.get_network("baseline").model.list_components("Generator")
        for parameter in component.parameters
    }


def test_the_edit_carries_every_series_and_writes_none(
    project: Project, count: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Act
    with monkeypatch.context() as refusing:
        _refuse_every_series_access(refusing)
        project.update_constraints("baseline", _CONSTRAINTS, title="replace constraints")

    # Assert
    assert project.get_network_record("baseline").constraints == _CONSTRAINTS
    assert _read_input_series(project) == {
        ("gas", "p_max_pu"): (0.5,) * count,
        ("wind", "p_max_pu"): (0.25,) * count,
    }
