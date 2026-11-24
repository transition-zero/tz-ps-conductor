from __future__ import annotations

import json
import math
from collections.abc import Callable
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import ComponentModel, Framework, NetworkModel, ProjectModel, VersionId

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_conductor.version_comparison import (
    ChangedComponent,
    ComparedComponent,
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


def test_a_comparison_of_two_versions_builds_no_model_and_reads_no_parquet(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"warehouse_kind": WarehouseKind.GIT.value}})
    )
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    before = warehouse.networks.add(_build_network(), "create network").version_id
    body = {"generators": {"p_max_pu": {"gas": [0.5] * _LONG}}}
    after = (
        Project.get("acme")
        .write_series("baseline", [json.dumps(body).encode("utf-8")], title="update series")
        .version.version_id
    )
    monkeypatch.setattr(NetworkModel, "model_validate", _refuse)
    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)

    # Act
    comparison = Project.get("acme").compare_versions("baseline", before, after)

    # Assert
    (added,) = comparison.series.added
    assert (added.item.attribute, added.length) == ("p_max_pu", _LONG)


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


def test_each_version_is_read_through_its_own_framework(
    monkeypatch: pytest.MonkeyPatch, register_stub_framework: Callable[[str], Framework]
) -> None:
    """The stub framework declares no Load, so a pypsa version's load is only found
    through pypsa."""
    # Arrange
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"warehouse_kind": WarehouseKind.GIT.value}})
    )
    clear_dependencies()
    stub = register_stub_framework("stub-fw")
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    pypsa = NetworkModel(
        project_name="acme", name="baseline", framework_name=tz_ps_pypsa.FRAMEWORK_NAME
    )
    pypsa.set_components([ComponentModel(component_type="Load", name="demand")])
    before = warehouse.networks.add(pypsa, "create network")
    moved = NetworkModel(project_name="acme", name="baseline", framework_name=stub.name)
    after = warehouse.networks.update(moved.network_key, moved, "change framework")

    # Act
    comparison = Project.get("acme").compare_versions(
        "baseline", before.version_id, after.version_id
    )

    # Assert
    assert comparison.components == {
        "loads": ComponentTypeComparison(
            added=(), removed=(ComparedComponent("demand", {}),), changed=()
        )
    }


def _build_bus_network(**extra: Any) -> NetworkModel:
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=tz_ps_pypsa.FRAMEWORK_NAME
    )
    attributes: dict[str, Any] = {"component_type": "Bus", "name": "zone_1", **extra}
    network.set_components([ComponentModel(**attributes)])
    return network


def test_a_weighting_summary_lists_five_values_most_common_first_and_counts_the_rest(
    project: Project,
) -> None:
    # Arrange
    # Each value is first seen in the reverse of its frequency order, so an order of
    # first appearance cannot pass for most common first.
    objective = [6.0] + [5.0] * 2 + [4.0] * 3 + [3.0] * 4 + [2.0] * 5 + [1.0] * 585
    current = project.update_snapshot_weightings(
        "baseline", {"objective": objective}, title="weigh"
    ).version_id

    # Act
    comparison = project.compare_versions("baseline", current, current)

    # Assert
    compared = {entry.name: entry for entry in comparison.snapshot_weightings.weightings}
    summary = compared["objective"].to_summary
    assert [(entry.value, entry.snapshots) for entry in summary.values] == [
        (1.0, 585),
        (2.0, 5),
        (3.0, 4),
        (4.0, 3),
        (5.0, 2),
    ]
    assert summary.other_snapshots == 1


def _build_weighted_network(objective: list[float] | None = None) -> Network:
    network = Network("weighted", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1", "t2", "t3"]
    network.add_component("Bus", "electricity")
    if objective is not None:
        network.snapshot_weightings = {"objective": objective}
    return network


@pytest.mark.parametrize(
    "objective", [None, [1.0, 2.0, 3.0, 4.0]], ids=["every weighting 1", "a held weighting"]
)
def test_a_slice_changes_no_weighting_of_a_kept_snapshot(objective: list[float] | None) -> None:
    # Arrange
    created = Project.create("sliced")
    before = created.save_network(_build_weighted_network(objective), title="create").version_id
    after = created.slice_timesteps("weighted", ["t1", "t3"], title="slice").version.version_id

    # Act
    comparison = created.compare_versions("weighted", before, after)

    # Assert
    assert not comparison.snapshot_weightings.changed


def test_a_changed_weighting_at_a_kept_snapshot_is_changed() -> None:
    # Arrange
    created = Project.create("reweighted")
    network = _build_weighted_network([1.0, 2.0, 3.0, 4.0])
    before = created.save_network(network, title="create").version_id
    network.slice_timesteps(["t1", "t3"])
    network.snapshot_weightings = {"objective": [2.0, 5.0]}
    after = created.save_network(network, title="slice and reweigh").version_id

    # Act
    comparison = created.compare_versions("weighted", before, after)

    # Assert
    changed = [entry.name for entry in comparison.snapshot_weightings.weightings if entry.changed]
    assert changed == ["objective"]


def _compare_saves(name: str, before: Network, change: Callable[[Network], None]) -> Any:
    created = Project.create(name)
    before_id = created.save_network(before, title="create").version_id
    change(before)
    after_id = created.save_network(before, title="change").version_id
    return created.compare_versions(before.name, before_id, after_id).components


def test_a_curve_and_a_port_familys_member_are_compared_as_field_values() -> None:
    # Arrange
    network = Network("curves", tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "power")
    network.add_component("Bus", "heat")
    network.add_component("Generator", "gas", bus="power")
    network.get_component_handle("Generator", "gas").set_curve(capital_cost={0: 0.0, 500: 4.0})
    network.add_component("Link", "chp", bus0="power", bus1="heat")

    def change(held: Network) -> None:
        held.get_component_handle("Generator", "gas").set_curve(capital_cost={0: 0.0, 500: 5.0})
        held.update_component("Link", "chp", set={"bus2": "power", "efficiency2": 0.25})

    # Act
    components = _compare_saves("curves", network, change)

    # Assert
    assert components == {
        "generators": ComponentTypeComparison(
            added=(),
            removed=(),
            changed=(
                ChangedComponent(
                    "gas",
                    (
                        FieldChange(
                            "capital_cost", {"0.0": 0.0, "500.0": 4.0}, {"0.0": 0.0, "500.0": 5.0}
                        ),
                    ),
                ),
            ),
        ),
        "links": ComponentTypeComparison(
            added=(),
            removed=(),
            changed=(
                ChangedComponent(
                    "chp",
                    (FieldChange("bus2", None, "power"), FieldChange("efficiency2", None, 0.25)),
                ),
            ),
        ),
    }


def test_a_component_added_with_a_curve_shows_the_curve_in_its_body() -> None:
    # Arrange
    network = Network("added", tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "power")

    def change(held: Network) -> None:
        held.add_component("Generator", "gas", bus="power")
        held.get_component_handle("Generator", "gas").set_curve(capital_cost={0: 0.0, 500: 4.0})

    # Act
    components = _compare_saves("added", network, change)

    # Assert
    assert components == {
        "generators": ComponentTypeComparison(
            added=(
                ComparedComponent(
                    "gas", {"bus": "power", "capital_cost": {"0.0": 0.0, "500.0": 4.0}}
                ),
            ),
            removed=(),
            changed=(),
        )
    }


def test_a_non_finite_value_is_compared_as_the_sentinel_it_is_stored_as() -> None:
    # Arrange
    network = Network("bounds", tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "power")
    network.add_component("Generator", "gas", bus="power", p_nom_max=math.inf)
    network.add_component("Generator", "coal", bus="power", p_nom_max=math.inf)

    def change(held: Network) -> None:
        held.update_component("Generator", "gas", set={"p_nom_max": 500.0, "e_sum_min": -math.inf})

    # Act
    components = _compare_saves("bounds", network, change)

    # Assert
    assert components == {
        "generators": ComponentTypeComparison(
            added=(),
            removed=(),
            changed=(
                ChangedComponent(
                    "gas",
                    (
                        FieldChange("e_sum_min", None, "-Infinity"),
                        FieldChange("p_nom_max", "Infinity", 500.0),
                    ),
                ),
            ),
        )
    }


def _store_components(network: NetworkModel, types: list[str]) -> VersionId:
    network.set_components(
        [
            ComponentModel(component_type=component_type, name=f"c{index}")
            for index, component_type in enumerate(types)
        ]
    )
    return get_warehouse().networks.update(network.network_key, network, "save").version_id


@pytest.mark.parametrize(
    ("before", "after", "expected"),
    [
        (
            ["Bus", "bus"],
            ["BUS", "Bus", "Bus"],
            {
                "buses": ComponentTypeComparison(
                    added=(ComparedComponent("c2", {}),), removed=(), changed=()
                )
            },
        ),
        (["Bus", "Widget"], ["Bus", "Widget", "Widget"], {}),
    ],
    ids=["a type in another casing is the same type", "an undeclared type is left out"],
)
def test_a_stored_type_is_compared_through_the_framework_s_spelling(
    monkeypatch: pytest.MonkeyPatch,
    before: list[str],
    after: list[str],
    expected: dict[str, ComponentTypeComparison],
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"warehouse_kind": WarehouseKind.GIT.value}})
    )
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_bus_network(), "create network")
    before_id = _store_components(_build_bus_network(), before)
    after_id = _store_components(_build_bus_network(), after)

    # Act
    comparison = Project.get("acme").compare_versions("baseline", before_id, after_id)

    # Assert
    assert comparison.components == expected
