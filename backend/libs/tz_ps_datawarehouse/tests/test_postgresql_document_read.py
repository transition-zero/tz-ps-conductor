"""PostgreSQL reads a stored document as git does, whatever kind of value a component holds."""

from __future__ import annotations

import json
import math
from collections.abc import Iterator, Mapping
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql import network_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import SCALAR_COLUMNS
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    build_document_from_scalar_groups,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    ComponentModel,
    ComponentSelection,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    ValueKind,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _build(config: StorageConfig) -> Iterator[Warehouse]:
    built = build_warehouse(build_warehouse_dependencies(config))
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        built.networks.add(_network(), "create network")
        yield built
    finally:
        built.stop()


@pytest.fixture()
def postgresql(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    yield from _build(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
            root_path=str(tmp_path / "postgresql"),
        )
    )


@pytest.fixture()
def git(tmp_path: Path) -> Iterator[Warehouse]:
    yield from _build(
        StorageConfig(warehouse_kind=WarehouseKind.GIT, root_path=str(tmp_path / "git"))
    )


def _network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name="pypsa", timesteps=("t0", "t1")
    )
    gas = ComponentModel.model_validate(
        {
            "name": "gas",
            "component_type": "Generator",
            "p_nom": 150.5,
            "p_nom_max": math.inf,
            "marginal_cost": math.nan,
            "committable": True,
            "min_up_time": 3,
            "carrier": "gas",
            "unmapped": {"zone": "north", "weight": 2.5, "rank": 4, "is_new": False},
        }
    )
    network.add_or_replace(gas)
    gas.set_parameter(Parameter(attribute="p_max_pu", values=(0.3, 0.7)), check_capability=False)
    gas.set_parameter(
        Parameter(attribute="efficiency", value_kind=ValueKind.CONSTANT, values=(0.4,)),
        check_capability=False,
    )
    gas.set_parameter(
        Parameter(
            attribute="capital_cost",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 500.0),
            values=(0.0, 400000.0),
        ),
        check_capability=False,
    )
    network.add_or_replace(
        ComponentModel.model_validate({"name": "b0", "component_type": "Bus", "v_nom": 380.0})
    )
    network.add_or_replace(ComponentModel(name="wind", component_type="Generator"))
    return network


def _dump(document: Mapping[str, Any]) -> tuple[str, str]:
    """As text, so an integer read back where git keeps a float is a difference. A series is
    left out, because git keeps a short one inline where PostgreSQL keeps its length."""
    parameters = sorted(
        (
            {key: value for key, value in parameter.items() if key != "form"}
            for parameter in document["parameters"]
            if parameter.get("value_kind") in (ValueKind.CONSTANT, ValueKind.CURVE)
        ),
        key=lambda parameter: (parameter["component_name"], parameter["attribute"]),
    )
    return (
        json.dumps(document["components"], sort_keys=True),
        json.dumps(parameters, sort_keys=True),
    )


def test_a_whole_read_holds_each_value_as_git_holds_it(
    postgresql: Warehouse, git: Warehouse
) -> None:
    # Act
    read = postgresql.networks.get_document(KEY)

    # Assert
    assert _dump(read.document) == _dump(git.networks.get_document(KEY).document)


@pytest.mark.parametrize(
    "components",
    [ComponentSelection("Generator"), ComponentSelection("Generator", limit=1)],
    ids=["whole-type", "first-page"],
)
def test_a_selected_read_holds_each_value_as_git_holds_it(
    postgresql: Warehouse, git: Warehouse, components: ComponentSelection
) -> None:
    # Act
    read = postgresql.networks.get_document(KEY, components=components)

    # Assert
    expected = git.networks.get_document(KEY, components=components)
    assert _dump(read.document) == _dump(expected.document)
    assert read.series == expected.series


def test_a_scalar_group_holds_the_lists_asyncpg_answered(
    postgresql: Warehouse, fetched_rows: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    groups: list[Any] = []

    def build_document(
        key: NetworkKey,
        version: Any,
        component_rows: Any,
        scalar_groups: list[Any],
        parameter_rows: Any,
    ) -> dict[str, Any]:
        groups.extend(scalar_groups)
        return build_document_from_scalar_groups(
            key, version, component_rows, scalar_groups, parameter_rows
        )

    monkeypatch.setattr(network_warehouse, "build_document_from_scalar_groups", build_document)
    fetched_rows.clear()

    # Act
    postgresql.networks.get_document(KEY)

    # Assert
    answered = {
        (row["component_type"], row["component_name"]): row
        for row in fetched_rows
        if isinstance(row.get("attribute"), list)
    }
    copied = [
        (group.component_name, column)
        for group in groups
        for column in SCALAR_COLUMNS
        if getattr(group, column)
        is not answered[group.component_type, group.component_name][column]
    ]
    assert {group.component_name for group in groups} == {"gas", "b0"}
    assert copied == []


def test_a_value_of_a_component_the_version_does_not_hold_is_refused() -> None:
    # Arrange
    version = SimpleNamespace(
        framework_name="pypsa",
        network_description="",
        status="not_run",
        metadata={},
        timesteps=[],
        constraints=[],
    )
    efficiency = SimpleNamespace(
        component_type="Generator",
        component_name="gone",
        attribute="efficiency",
        value_kind=ValueKind.CONSTANT.value,
        number_value=0.4,
        curve_values=None,
        length=None,
    )

    # Act / Assert
    with pytest.raises(KeyError):
        build_document_from_scalar_groups(KEY, cast(Any, version), [], [], [cast(Any, efficiency)])
