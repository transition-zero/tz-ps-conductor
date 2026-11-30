"""A series change written with a components change, as one version, against each adapter.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ComponentsChange,
    ComponentsChangeRefusedError,
    DuckdbLimits,
    NetworkWarehouse,
    ProjectWarehouse,
    PutComponent,
    SeriesChange,
    SeriesChangeRefusedError,
    SeriesWriteResult,
    VersionConflictError,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import ParquetSeriesReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    CustomConstraint,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "components_and_series_fw"

KEY = NetworkKey(project="acme", name="baseline")

GAS = ComponentKey(name="gas", component_type="Generator")

WIND = ComponentKey(name="wind", component_type="Generator")

SOLAR = ComponentKey(name="solar", component_type="Generator")

GAS2 = ComponentKey(name="gas2", component_type="Generator")

CAPABLE = frozenset({"p", "p_max_pu", "p_min_pu", "p_nom"})

LONG = 600

pytestmark = pytest.mark.usefixtures("needs_series")


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _GeneratorOnlyFramework(Framework):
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
                    _parameter_type("p", is_output=True, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_max_pu", is_output=False, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_min_pu", is_output=False, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_GeneratorOnlyFramework())


def _series(count: int, offset: float) -> tuple[float, ...]:
    return tuple(offset + index for index in range(count))


def _build_generator(key: ComponentKey, p_nom: float = 50.0) -> ComponentModel:
    generator = ComponentModel(name=key.name, component_type=key.component_type)
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(p_nom,), value_kind=ValueKind.CONSTANT),
        capable=CAPABLE,
    )
    return generator


def _solved_network(count: int) -> NetworkModel:
    """Two generators, each with an input series, a constant and one solve's output. The
    status and the metadata go on last: adding a component clears them."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    for offset, key in enumerate((GAS, WIND)):
        generator = _build_generator(key)
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=_series(count, 10.0 * offset)),
            capable=CAPABLE,
        )
        generator.set_parameter(
            Parameter(attribute="p", values=tuple(-1.0 for _ in range(count))), capable=CAPABLE
        )
    network.status = NetworkStatus.SUCCEEDED
    network.metadata = {"objective": 1234.5}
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
    networks.add(_solved_network(count), "create network")
    return networks


def _identity(key: ComponentKey, attribute: str = "p_max_pu") -> SeriesIdentity:
    return SeriesIdentity(key.component_type, key.name, attribute)


def _series_change(
    series: dict[SeriesIdentity, tuple[float, ...]],
    removed_series: frozenset[SeriesIdentity] = frozenset(),
) -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, series)
    return SeriesChange(parquet, removed_series)


def _rename_gas() -> ComponentsChange:
    put = PutComponent(_build_generator(GAS2), frozenset({_identity(GAS)}))
    return ComponentsChange(removed_components=frozenset({GAS}), put_components=(put,))


def _create_solar() -> ComponentsChange:
    return ComponentsChange(put_components=(PutComponent(_build_generator(SOLAR)),))


def _write(
    warehouse: NetworkWarehouse,
    series: SeriesChange,
    components: ComponentsChange | None,
    expected_version_id: VersionId | None = None,
) -> SeriesWriteResult:
    return warehouse.write_series(
        KEY,
        series,
        "save the draft",
        components_change=components,
        expected_version_id=expected_version_id,
    )


def _read(warehouse: NetworkWarehouse, written: SeriesWriteResult) -> NetworkModel:
    return warehouse.get_version(KEY, version_id=written.version.version_id).network


def _values_of(network: NetworkModel, key: ComponentKey) -> dict[str, Any]:
    held = network.find_component(key)
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}


def _count_versions(warehouse: NetworkWarehouse) -> int:
    return len(warehouse.list_versions(KEY))


def _read_handover_lengths(
    warehouse: NetworkWarehouse, version_id: VersionId, tmp_path: Path
) -> dict[SeriesIdentity, int]:
    """A handover copies every row of every partition a version holds."""
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/input/topology.json"),
        series=ObjectKey("handover/input/series.parquet"),
    )
    warehouse.write_handover(KEY, handover, version_id)
    return ParquetSeriesReader(handover.series, DuckdbLimits.build_default(tmp_path)).read_lengths()


class TestOneVersionHoldsTheComponentsAndTheirSeries:
    def test_a_created_component_holds_the_series_written_for_it(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        written = _write(
            warehouse, _series_change({_identity(SOLAR): _series(count, 5.0)}), _create_solar()
        )

        # Assert
        network = _read(warehouse, written)
        assert _values_of(network, SOLAR) == {"p_max_pu": _series(count, 5.0), "p_nom": (50.0,)}
        assert _values_of(network, WIND)["p_max_pu"] == _series(count, 10.0)
        assert (written.created, written.changed) == (True, frozenset({_identity(SOLAR)}))

    def test_the_write_makes_one_version(
        self, warehouse: NetworkWarehouse, count: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        before = _count_versions(warehouse)

        # Act
        _write(warehouse, _series_change({_identity(SOLAR): _series(count, 5.0)}), _create_solar())

        # Assert
        assert _count_versions(warehouse) == before + (1 if keeps_every_version else 0)

    def test_a_renamed_component_carries_its_series_beside_one_written_for_it(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        written = _write(
            warehouse,
            _series_change({_identity(GAS2, "p_min_pu"): _series(count, 3.0)}),
            _rename_gas(),
        )

        # Assert
        network = _read(warehouse, written)
        assert network.find_component(GAS) is None
        assert _values_of(network, GAS2) == {
            "p_max_pu": _series(count, 0.0),
            "p_min_pu": _series(count, 3.0),
            "p_nom": (50.0,),
        }

    def test_a_series_written_under_a_renamed_component_s_name_replaces_the_carried_one(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        # Act
        written = _write(
            warehouse, _series_change({_identity(GAS2): _series(count, 7.0)}), _rename_gas()
        )

        # Assert
        assert _values_of(_read(warehouse, written), GAS2)["p_max_pu"] == _series(count, 7.0)
        assert _read_handover_lengths(warehouse, written.version.version_id, tmp_path) == {
            _identity(GAS2): count,
            _identity(WIND): count,
        }

    def test_a_series_removed_under_a_renamed_component_s_name_is_gone(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        # Act
        written = _write(warehouse, _series_change({}, frozenset({_identity(GAS2)})), _rename_gas())

        # Assert
        assert _values_of(_read(warehouse, written), GAS2) == {"p_nom": (50.0,)}
        assert _read_handover_lengths(warehouse, written.version.version_id, tmp_path) == {
            _identity(WIND): count
        }

    def test_a_deleted_component_goes_while_another_takes_its_series(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        # Act
        written = _write(
            warehouse,
            _series_change({_identity(WIND): _series(count, 9.0)}),
            ComponentsChange(removed_components=frozenset({GAS})),
        )

        # Assert
        network = _read(warehouse, written)
        assert network.find_component(GAS) is None
        assert _values_of(network, WIND)["p_max_pu"] == _series(count, 9.0)
        assert _read_handover_lengths(warehouse, written.version.version_id, tmp_path) == {
            _identity(WIND): count
        }

    def test_the_version_drops_the_outputs_as_an_edit_does(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        written = _write(
            warehouse, _series_change({_identity(SOLAR): _series(count, 5.0)}), _create_solar()
        )

        # Assert
        network = _read(warehouse, written)
        assert (network.status, network.metadata) == (NetworkStatus.NOT_RUN, {})
        assert "p" not in _values_of(network, GAS)

    def test_it_reaches_where_non_versioned_reads_the_network(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path, writes_json_records: bool
    ) -> None:
        # Act
        _write(
            warehouse,
            _series_change({_identity(GAS2, "p_min_pu"): _series(count, 3.0)}),
            _rename_gas(),
        )

        # Assert
        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert _values_of(mirrored, GAS2)["p_max_pu"] == _series(count, 0.0)
        assert _values_of(mirrored, GAS2)["p_min_pu"] == _series(count, 3.0)


def _build_gas_holding(attribute: str, value: float, p_nom: float = 50.0) -> ComponentModel:
    gas = _build_generator(GAS, p_nom)
    setattr(gas, attribute, value)
    return gas


class TestARemovalAndAValueTheChangeSetsForTheSameAttribute:
    def test_the_version_holds_the_value_and_no_series(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        # Arrange
        put = PutComponent(
            _build_gas_holding("p_max_pu", 0.5), replaced_series=frozenset({"p_max_pu"})
        )

        # Act
        written = _write(
            warehouse,
            _series_change({}, frozenset({_identity(GAS)})),
            ComponentsChange(put_components=(put,)),
        )

        # Assert
        gas = _read(warehouse, written).find_component(GAS)
        assert gas is not None
        assert (gas.find_value("p_max_pu"), gas.find_parameter("p_max_pu")) == (0.5, None)
        assert _read_handover_lengths(warehouse, written.version.version_id, tmp_path) == {
            _identity(WIND): count
        }

    def test_a_value_the_change_carries_unchanged_goes_with_the_removal(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        holding = PutComponent(_build_gas_holding("p_min_pu", 0.2), frozenset({_identity(GAS)}))
        warehouse.update(KEY, ComponentsChange(put_components=(holding,)), "set p_min_pu")
        edited = PutComponent(
            _build_gas_holding("p_min_pu", 0.2, p_nom=60.0), frozenset({_identity(GAS)})
        )

        # Act
        written = _write(
            warehouse,
            _series_change({}, frozenset({_identity(GAS, "p_min_pu")})),
            ComponentsChange(put_components=(edited,)),
        )

        # Assert
        gas = _read(warehouse, written).find_component(GAS)
        assert gas is not None
        assert gas.find_value("p_min_pu") is None
        assert gas.find_value("p_nom") == 60.0

    def test_a_value_a_renamed_component_carries_goes_with_a_removal_under_its_new_name(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        holding = PutComponent(_build_gas_holding("p_min_pu", 0.2), frozenset({_identity(GAS)}))
        warehouse.update(KEY, ComponentsChange(put_components=(holding,)), "set p_min_pu")
        renamed = _build_generator(GAS2)
        renamed.p_min_pu = 0.2
        rename = ComponentsChange(
            removed_components=frozenset({GAS}),
            put_components=(PutComponent(renamed, frozenset({_identity(GAS)})),),
        )

        # Act
        written = _write(
            warehouse, _series_change({}, frozenset({_identity(GAS2, "p_min_pu")})), rename
        )

        # Assert
        gas2 = _read(warehouse, written).find_component(GAS2)
        assert gas2 is not None
        assert gas2.find_value("p_min_pu") is None

    def test_a_value_the_change_respells_goes_with_the_removal(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        holding = PutComponent(_build_gas_holding("p_min_pu", 1), frozenset({_identity(GAS)}))
        warehouse.update(KEY, ComponentsChange(put_components=(holding,)), "set p_min_pu")
        respelt = PutComponent(_build_gas_holding("p_min_pu", 1.0), frozenset({_identity(GAS)}))

        # Act
        written = _write(
            warehouse,
            _series_change({}, frozenset({_identity(GAS, "p_min_pu")})),
            ComponentsChange(put_components=(respelt,)),
        )

        # Assert
        gas = _read(warehouse, written).find_component(GAS)
        assert gas is not None
        assert gas.find_value("p_min_pu") is None


class TestTheSeriesAreComparedWithTheDocumentTheChangeMakes:
    def test_a_series_equal_to_the_one_a_renamed_component_carries_is_unchanged(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        written = _write(
            warehouse, _series_change({_identity(GAS2): _series(count, 0.0)}), _rename_gas()
        )

        # Assert
        assert (written.created, written.changed, written.unchanged) == (
            True,
            frozenset(),
            frozenset({_identity(GAS2)}),
        )
        assert _values_of(_read(warehouse, written), GAS2)["p_max_pu"] == _series(count, 0.0)

    def test_a_components_change_writes_a_version_though_no_series_changed(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        written = _write(
            warehouse, _series_change({_identity(WIND): _series(count, 10.0)}), _create_solar()
        )

        # Assert
        assert (written.created, written.unchanged) == (True, frozenset({_identity(WIND)}))
        assert written.version.version_id != before
        assert _read(warehouse, written).find_component(SOLAR) is not None

    def test_a_components_change_of_constraints_alone_writes_a_version_holding_them(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        cap = CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 500")

        # Act
        written = _write(
            warehouse,
            _series_change({_identity(WIND): _series(count, 10.0)}),
            ComponentsChange(constraints=(cap,)),
        )

        # Assert
        assert written.created
        assert _read(warehouse, written).constraints == (cap,)

    def test_an_empty_components_change_and_unchanged_series_write_no_version(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version

        # Act
        written = _write(
            warehouse, _series_change({_identity(WIND): _series(count, 10.0)}), ComponentsChange()
        )

        # Assert
        assert (written.created, written.version) == (False, before)
        assert warehouse.get_record(KEY).version == before


class TestAChangeThatDoesNotFitWritesNothing:
    def test_a_series_for_a_component_the_change_deletes_is_refused(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _write(
                warehouse,
                _series_change({_identity(GAS): _series(count, 9.0)}),
                ComponentsChange(removed_components=frozenset({GAS})),
            )

        # Assert
        assert [refused.identity for refused in raised.value.refused] == [_identity(GAS)]
        assert warehouse.get_record(KEY).version.version_id == before

    def test_a_series_under_a_renamed_component_s_old_name_is_refused(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _write(warehouse, _series_change({_identity(GAS): _series(count, 9.0)}), _rename_gas())

        # Assert
        assert [refused.identity for refused in raised.value.refused] == [_identity(GAS)]
        assert warehouse.get_record(KEY).version.version_id == before

    @pytest.mark.parametrize(
        ("put", "reason"),
        [
            pytest.param(
                PutComponent(
                    _build_generator(GAS),
                    frozenset({_identity(GAS)}),
                    replaced_series=frozenset({"p_max_pu"}),
                ),
                "replaces the series 'p_max_pu' and keeps it",
                id="kept",
            ),
            pytest.param(
                PutComponent(_build_generator(GAS), replaced_series=frozenset({"p_max_pu"})),
                "replaces the series 'p_max_pu' with no value of its own",
                id="no-value",
            ),
        ],
    )
    def test_a_put_that_replaces_a_series_it_keeps_or_holds_no_value_for_is_refused(
        self, warehouse: NetworkWarehouse, count: int, put: PutComponent, reason: str
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        with pytest.raises(ComponentsChangeRefusedError, match=reason):
            _write(
                warehouse,
                _series_change({}, frozenset({_identity(GAS)})),
                ComponentsChange(put_components=(put,)),
            )

        # Assert
        assert warehouse.get_record(KEY).version.version_id == before

    def test_a_series_for_a_component_the_network_lacks_after_the_change_is_refused(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id
        ghost = ComponentKey(name="ghost", component_type="Generator")

        # Act
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _write(
                warehouse,
                _series_change(
                    {_identity(SOLAR): _series(count, 5.0), _identity(ghost): _series(count, 1.0)}
                ),
                _create_solar(),
            )

        # Assert
        assert [refused.identity for refused in raised.value.refused] == [_identity(ghost)]
        assert warehouse.get_record(KEY).version.version_id == before

    def test_a_components_change_that_does_not_fit_is_refused(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id

        # Act
        with pytest.raises(ComponentsChangeRefusedError, match="solar' is removed"):
            _write(
                warehouse,
                _series_change({_identity(WIND): _series(count, 9.0)}),
                ComponentsChange(removed_components=frozenset({SOLAR})),
            )

        # Assert
        assert warehouse.get_record(KEY).version.version_id == before


class TestTheGuardCoversTheOneWrite:
    def test_a_stale_expected_version_refuses_the_whole_write(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        read = warehouse.get_record(KEY).version.version_id
        moved = warehouse.update(
            KEY, ComponentsChange(network_description="moved on"), "someone else's edit"
        )

        # Act
        with pytest.raises(VersionConflictError):
            _write(
                warehouse,
                _series_change({_identity(SOLAR): _series(count, 5.0)}),
                _create_solar(),
                expected_version_id=read,
            )

        # Assert
        current = warehouse.get_version(KEY)
        assert current.version.version_id == moved.version_id
        assert current.network.find_component(SOLAR) is None

    def test_a_stale_expected_version_refuses_a_components_change_whose_series_are_unchanged(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        read = warehouse.get_record(KEY).version.version_id
        warehouse.update(
            KEY, ComponentsChange(network_description="moved on"), "someone else's edit"
        )

        # Act / Assert
        with pytest.raises(VersionConflictError):
            _write(
                warehouse,
                _series_change({_identity(WIND): _series(count, 10.0)}),
                _create_solar(),
                expected_version_id=read,
            )

    def test_the_current_expected_version_lets_the_write_land_on_it(
        self, warehouse: NetworkWarehouse, count: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        read = warehouse.get_record(KEY).version.version_id

        # Act
        written = _write(
            warehouse,
            _series_change({_identity(SOLAR): _series(count, 5.0)}),
            _create_solar(),
            expected_version_id=read,
        )

        # Assert
        assert warehouse.get_record(KEY).version.version_id == written.version.version_id
        if keeps_every_version:
            assert written.version.parent_version_id == read
