"""A network's dimensions and its members, against each adapter.

600 timesteps is past the 512 values a JSON document keeps, so the long network's series
members sit in parquet there and the short network's in the document.
"""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ConstraintsChange,
    DerivedValuesChange,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    SeriesChangeRefusedError,
    SnapshotWeightingsChange,
    TimestepsChange,
    VersionNotFoundError,
)
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    DimensionLabel,
    DimensionRole,
    DimensionType,
    Framework,
    NetworkDimension,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "stochastic_fw"

KEY = NetworkKey(project="acme", name="baseline")

LONG = 600

_GAS = ComponentModel(name="gas", component_type="Generator").component_key


def _parameter_type(name: str, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )


class _StochasticFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("marginal_cost", SeriesSupport.OPTIONAL),
                    _parameter_type("p_max_pu", SeriesSupport.OPTIONAL),
                ),
            ),
        )

    @property
    def dimension_types(self) -> tuple[DimensionType, ...]:
        return (DimensionType(name="scenario", role=DimensionRole.STOCHASTIC_SCENARIO),)

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return ("objective",)

    @property
    def supports_constraints(self) -> bool:
        return True

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_StochasticFramework())


def _build_scenarios(low: float = 0.4, high: float = 0.6) -> NetworkDimension:
    return NetworkDimension(
        name="scenario",
        labels=(
            DimensionLabel(key="low", name="Low gas price"),
            DimensionLabel(key="high", name="High gas price"),
        ),
        data={"weight": (low, high)},
    )


def _build_network(count: int, *dimensions: NetworkDimension) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="marginal_cost", values=(50.0,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    if dimensions:
        generator.set_parameter(
            Parameter(
                attribute="marginal_cost[scenario=high]",
                values=(100.0,),
                value_kind=ValueKind.CONSTANT,
            ),
            check_capability=False,
        )
        generator.set_parameter(
            Parameter(
                attribute="p_max_pu[scenario=low]",
                values=tuple(index / count for index in range(count)),
            ),
            check_capability=False,
        )
        network.set_dimensions(dimensions)
    return network


@pytest.fixture(params=[3, LONG], ids=["inline", "parquet"])
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture()
def warehouse(
    networks: NetworkWarehouse, projects: ProjectWarehouse, count: int
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(count, _build_scenarios()), "create network")
    return networks


def _values_of(network: NetworkModel) -> dict[str, tuple[float, ...]]:
    held = network.find_component(_GAS)
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}


class TestAStoredNetworkWithDimensions:
    @pytest.mark.usefixtures("needs_series")
    def test_the_version_holds_the_dimensions_and_each_member(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        stored = warehouse.get_version(KEY).network

        # Assert
        assert stored.dimensions == (_build_scenarios(),)
        assert _values_of(stored) == {
            "marginal_cost": (50.0,),
            "marginal_cost[scenario=high]": (100.0,),
            "p_max_pu[scenario=low]": tuple(index / count for index in range(count)),
        }
        assert stored == _build_network(count, _build_scenarios())
        stored.validate_values()

    def test_the_record_holds_the_dimensions(self, warehouse: NetworkWarehouse) -> None:
        assert warehouse.get_record(KEY).dimensions == (_build_scenarios(),)

    def test_the_record_of_each_version_holds_its_own_dimensions(
        self, warehouse: NetworkWarehouse, count: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        earlier = warehouse.get_record(KEY).version
        warehouse.update(KEY, _build_network(count, _build_scenarios(0.5, 0.5)), "reweigh")

        # Assert
        assert warehouse.get_record(KEY).dimensions == (_build_scenarios(0.5, 0.5),)
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                warehouse.get_record(KEY, version_id=earlier.version_id)
            return
        read = warehouse.get_record(KEY, version_id=earlier.version_id)
        assert read.dimensions == (_build_scenarios(),)

    def test_the_document_holds_each_label_and_each_weight(
        self, warehouse: NetworkWarehouse
    ) -> None:
        assert warehouse.get_document(KEY).document["dimensions"] == [
            {
                "name": "scenario",
                "labels": [
                    {"key": "low", "name": "Low gas price"},
                    {"key": "high", "name": "High gas price"},
                ],
                "data": {"weight": [0.4, 0.6]},
            }
        ]

    def test_a_whole_save_replaces_the_dimensions(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        warehouse.update(KEY, _build_network(count, _build_scenarios(0.25, 0.75)), "reweigh")

        # Assert
        assert warehouse.get_document(KEY).document["dimensions"][0]["data"] == {
            "weight": [0.25, 0.75]
        }

    def test_a_whole_save_with_no_dimension_stores_no_key(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        warehouse.update(KEY, _build_network(count), "drop the scenarios")

        # Assert
        assert "dimensions" not in warehouse.get_document(KEY).document
        assert warehouse.get_version(KEY).network.dimensions == ()

    def test_an_earlier_version_keeps_its_own_dimensions(
        self, warehouse: NetworkWarehouse, count: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        earlier = warehouse.get_record(KEY).version
        warehouse.update(KEY, _build_network(count, _build_scenarios(0.25, 0.75)), "reweigh")

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                warehouse.get_document(KEY, version_id=earlier.version_id)
            return
        read = warehouse.get_document(KEY, version_id=earlier.version_id)

        # Assert
        assert read.document["dimensions"][0]["data"] == {"weight": [0.4, 0.6]}

    @pytest.mark.parametrize(
        "change",
        [
            lambda count: SnapshotWeightingsChange({"objective": (3.0,) * count}),
            lambda count: ConstraintsChange(()),
            lambda count: DerivedValuesChange(()),
            lambda count: TimestepsChange((0, 2)),
        ],
        ids=["snapshot-weightings", "constraints", "derived-values", "timesteps"],
    )
    def test_a_change_of_another_part_keeps_the_dimensions_and_the_constant_members(
        self, warehouse: NetworkWarehouse, count: int, change: Any
    ) -> None:
        # Act
        info = warehouse.update(KEY, change(count), "change another part")

        # Assert
        document = warehouse.get_document(KEY, version_id=info.version_id).document
        assert document["dimensions"] == [_build_scenarios().model_dump(mode="json")]
        (generator,) = (
            parameter
            for parameter in document["parameters"]
            if parameter["attribute"] == "marginal_cost[scenario=high]"
        )
        assert generator["values"] == [100.0]


def _write_series(warehouse: NetworkWarehouse, attribute: str, count: int) -> None:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    series = {SeriesIdentity("Generator", "gas", attribute): tuple(float(i) for i in range(count))}
    write_series_parquet(parquet, series)
    warehouse.write_series(KEY, SeriesChange(parquet), "write a series")


class TestASeriesChangeThatWritesAMember:
    @pytest.mark.usefixtures("needs_series")
    def test_a_member_of_a_label_the_network_holds_is_written(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        _write_series(warehouse, "marginal_cost[scenario=high]", count)

        # Assert
        held = _values_of(warehouse.get_version(KEY).network)
        assert held["marginal_cost[scenario=high]"] == tuple(float(i) for i in range(count))

    @pytest.mark.parametrize(
        ("attribute", "reason"),
        [
            (
                "marginal_cost[scenario=nope]",
                "names the label 'nope', which the dimension 'scenario' does not hold",
            ),
            (
                "marginal_cost[scenario=low,scenario=high]",
                "is not a member name the network can hold",
            ),
            (
                "marginal_cost[scenario=low,region=north]",
                "is not a member name the network can hold",
            ),
        ],
        ids=["unknown-label", "dimension-twice", "unknown-dimension"],
    )
    def test_a_member_the_network_cannot_hold_is_refused_and_nothing_is_written(
        self, warehouse: NetworkWarehouse, count: int, attribute: str, reason: str
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _write_series(warehouse, attribute, count)

        # Assert
        assert [(refused.identifier, refused.reason) for refused in raised.value.refused] == [
            (f"Generator.gas.{attribute}", reason)
        ]
        assert warehouse.get_record(KEY).version.version_id == before

    def test_a_member_is_refused_while_the_network_holds_no_dimension(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        warehouse.update(KEY, _build_network(count), "drop the scenarios")

        # Act
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _write_series(warehouse, "marginal_cost[scenario=high]", count)

        # Assert
        assert raised.value.refused[0].reason == (
            "names the dimension 'scenario', which the network does not hold"
        )


def test_a_network_stored_with_no_dimension_reads_with_none(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(3), "create network")

    # Assert
    assert "dimensions" not in networks.get_document(KEY).document
    assert networks.get_version(KEY).network.dimensions == ()
    assert networks.get_record(KEY).dimensions == ()
