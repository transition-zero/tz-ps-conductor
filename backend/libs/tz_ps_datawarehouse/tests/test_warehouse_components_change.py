"""A components change, against each adapter and the git adapter's JSON mirror.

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
    VersionConflictError,
)
from tz_ps_datawarehouse.adapters.outbound import _components_change
from tz_ps_datawarehouse.adapters.outbound._components_change import build_parent_holdings
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    StoredSeries,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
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
from tz_ps_ports import NetworkHandover
from tz_ps_testing.held_statements import set_duckdb_refusal_outside_held_statements
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "components_fw"

KEY = NetworkKey(project="acme", name="baseline")

GAS = ComponentKey(name="gas", component_type="Generator")

WIND = ComponentKey(name="wind", component_type="Generator")

CAPABLE = frozenset({"p", "p_max_pu", "p_nom"})

LONG = 600

CAP = CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 500")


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


def _build_generator(key: ComponentKey, p_nom: float = 50.0, **body: Any) -> ComponentModel:
    generator = ComponentModel(name=key.name, component_type=key.component_type, **body)
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(p_nom,), value_kind=ValueKind.CONSTANT),
        capable=CAPABLE,
    )
    return generator


def _solved_network(count: int) -> NetworkModel:
    """Two generators, each with an input series, a constant, a scalar and one solve's
    output. The status and the metadata go on last: adding a component clears them."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    for offset, key in enumerate((GAS, WIND)):
        generator = _build_generator(key, carrier=key.name)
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


def _held_series(key: ComponentKey, attribute: str = "p_max_pu") -> SeriesIdentity:
    return SeriesIdentity(key.component_type, key.name, attribute)


def _change(warehouse: NetworkWarehouse, change: ComponentsChange) -> NetworkModel:
    info = warehouse.update(KEY, change, "change components")
    return warehouse.get_version(KEY, version_id=info.version_id).network


def _values_of(network: NetworkModel, key: ComponentKey) -> dict[str, Any]:
    held = network.find_component(key)
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}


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


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a change that keeps every series in place touched a partition")


class TestAComponentsChange:
    @pytest.mark.usefixtures("needs_series")
    def test_a_put_component_takes_its_values_and_keeps_its_series(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        put = PutComponent(
            _build_generator(GAS, 70.0, carrier="coal"), frozenset({_held_series(GAS)})
        )

        # Act
        changed = _change(warehouse, ComponentsChange(put_components=(put,)))

        # Assert
        gas = changed.find_component(GAS)
        assert gas is not None
        assert (gas.model_extra or {})["carrier"] == "coal"
        assert _values_of(changed, GAS) == {"p_max_pu": _series(count, 0.0), "p_nom": (70.0,)}
        assert _values_of(changed, WIND) == {"p_max_pu": _series(count, 10.0), "p_nom": (50.0,)}

    def test_a_put_component_that_keeps_no_series_holds_none(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Act
        changed = _change(
            warehouse, ComponentsChange(put_components=(PutComponent(_build_generator(GAS)),))
        )

        # Assert
        assert _values_of(changed, GAS) == {"p_nom": (50.0,)}

    def test_a_new_component_is_added(self, warehouse: NetworkWarehouse) -> None:
        # Arrange
        solar = ComponentKey(name="solar", component_type="Generator")

        # Act
        changed = _change(
            warehouse, ComponentsChange(put_components=(PutComponent(_build_generator(solar)),))
        )

        # Assert
        assert [component.name for component in changed.components] == ["gas", "solar", "wind"]
        assert _values_of(changed, solar) == {"p_nom": (50.0,)}

    @pytest.mark.usefixtures("needs_series")
    def test_a_removed_component_goes_with_its_series(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        changed = _change(warehouse, ComponentsChange(removed_components=frozenset({WIND})))

        # Assert
        assert changed.find_component(WIND) is None
        assert _values_of(changed, GAS) == {"p_max_pu": _series(count, 0.0), "p_nom": (50.0,)}
        assert warehouse.get_series_index(KEY).series == ((_held_series(GAS), count),)

    @pytest.mark.usefixtures("needs_series")
    def test_a_removed_component_leaves_no_row_in_the_input_handover(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        """A handover copies every row of every partition it is given, so a row the
        version no longer names would reach a solve."""
        # Arrange
        info = warehouse.update(
            KEY, ComponentsChange(removed_components=frozenset({WIND})), "remove wind"
        )

        # Act
        lengths = _read_handover_lengths(warehouse, info.version_id, tmp_path)

        # Assert
        assert lengths == {_held_series(GAS): count}

    @pytest.mark.usefixtures("needs_series")
    def test_a_renamed_component_keeps_its_series_under_its_new_name(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        renamed = ComponentKey(name="gas2", component_type="Generator")
        put = PutComponent(_build_generator(renamed), frozenset({_held_series(GAS)}))

        # Act
        changed = _change(
            warehouse,
            ComponentsChange(removed_components=frozenset({GAS}), put_components=(put,)),
        )

        # Assert
        assert changed.find_component(GAS) is None
        assert _values_of(changed, renamed) == {
            "p_max_pu": _series(count, 0.0),
            "p_nom": (50.0,),
        }
        assert sorted(held.identity for held in warehouse.get_series_index(KEY).series) == [
            _held_series(renamed),
            _held_series(WIND),
        ]

    @pytest.mark.usefixtures("needs_series")
    def test_two_components_that_swap_their_series_each_hold_the_others(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        """Each name the change writes is one the parent holds, so only the sources show
        that the rows move."""
        # Arrange
        change = ComponentsChange(
            put_components=(
                PutComponent(_build_generator(GAS, 20.0), frozenset({_held_series(WIND)})),
                PutComponent(_build_generator(WIND, 10.0), frozenset({_held_series(GAS)})),
            )
        )

        # Act
        changed = _change(warehouse, change)

        # Assert
        assert _values_of(changed, GAS) == {"p_max_pu": _series(count, 10.0), "p_nom": (20.0,)}
        assert _values_of(changed, WIND) == {"p_max_pu": _series(count, 0.0), "p_nom": (10.0,)}

    @pytest.mark.usefixtures("needs_series")
    def test_a_removed_series_leaves_no_row_where_a_constant_names_its_partition(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        """A write keeps each partition that any parameter of its pair names."""
        # Arrange
        wind = _build_generator(WIND)
        wind.set_parameter(
            Parameter(attribute="p_max_pu", values=(0.5,), value_kind=ValueKind.CONSTANT),
            check_capability=False,
        )
        warehouse.update(
            KEY, ComponentsChange(put_components=(PutComponent(wind),)), "a constant on wind"
        )

        # Act
        info = warehouse.update(
            KEY, ComponentsChange(removed_components=frozenset({GAS})), "remove gas"
        )

        # Assert
        assert _read_handover_lengths(warehouse, info.version_id, tmp_path) == {}

    def test_it_drops_the_outputs_as_an_edit_does(self, warehouse: NetworkWarehouse) -> None:
        # Act
        changed = _change(warehouse, ComponentsChange(removed_components=frozenset({WIND})))

        # Assert
        assert changed.status is NetworkStatus.NOT_RUN
        assert changed.metadata == {}
        assert "p" not in _values_of(changed, GAS)

    def test_it_sets_the_network_description(self, warehouse: NetworkWarehouse) -> None:
        # Act
        changed = _change(warehouse, ComponentsChange(network_description="a new grid"))

        # Assert
        assert changed.description == "a new grid"
        assert warehouse.get_record(KEY).description == "a new grid"

    def test_it_replaces_the_constraints(self, warehouse: NetworkWarehouse) -> None:
        # Act
        changed = _change(warehouse, ComponentsChange(constraints=(CAP,)))

        # Assert
        assert changed.constraints == (CAP,)
        assert warehouse.get_record(KEY).constraints == (CAP,)

    def test_a_change_that_names_no_constraints_keeps_the_parent_s(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        warehouse.update(KEY, ComponentsChange(constraints=(CAP,)), "add a constraint")

        # Act
        changed = _change(warehouse, ComponentsChange(network_description="a new grid"))

        # Assert
        assert changed.constraints == (CAP,)

    def test_a_change_of_constraints_alone_writes_a_version(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        warehouse.update(KEY, ComponentsChange(constraints=(CAP,)), "add a constraint")
        before = warehouse.get_record(KEY).version.version_id

        # Act
        info = warehouse.update(KEY, ComponentsChange(constraints=()), "remove every constraint")

        # Assert
        assert info.version_id != before
        assert warehouse.get_record(KEY).constraints == ()
        assert warehouse.get_version(KEY, version_id=info.version_id).network.constraints == ()

    @pytest.mark.usefixtures("needs_series")
    def test_it_reaches_where_non_versioned_reads_the_network(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path, writes_json_records: bool
    ) -> None:
        # Arrange
        renamed = ComponentKey(name="gas2", component_type="Generator")
        put = PutComponent(_build_generator(renamed), frozenset({_held_series(GAS)}))

        # Act
        _change(
            warehouse,
            ComponentsChange(removed_components=frozenset({GAS}), put_components=(put,)),
        )

        # Assert
        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert _values_of(mirrored, renamed)["p_max_pu"] == _series(count, 0.0)
        assert mirrored.find_component(GAS) is None

    def test_a_change_that_keeps_every_series_in_place_touches_no_partition(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        put = PutComponent(_build_generator(GAS, 70.0), frozenset({_held_series(GAS)}))

        # Act
        with monkeypatch.context() as refusing:
            set_duckdb_refusal_outside_held_statements(refusing, _refuse)
            refusing.setattr(StoredSeries, "read", _refuse)
            refusing.setattr(StoredSeries, "write", _refuse)
            refusing.setattr(_git, "extract_series", _refuse)
            warehouse.update(KEY, ComponentsChange(put_components=(put,)), "change gas")

        # Assert
        assert _values_of(warehouse.get_version(KEY).network, GAS)["p_nom"] == (70.0,)

    def test_a_change_names_the_version_it_was_built_on(
        self, warehouse: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        read = warehouse.get_record(KEY).version.version_id
        warehouse.update(KEY, ComponentsChange(network_description="first"), "first edit")
        change = ComponentsChange(network_description="second")

        # Act / Assert
        if not keeps_every_version:
            with pytest.raises(VersionConflictError):
                warehouse.update(KEY, change, "second edit", parent_version_id=read)
            return
        info = warehouse.update(KEY, change, "second edit", parent_version_id=read)
        assert info.parent_version_id == read
        assert warehouse.get_record(KEY).version.version_id == info.version_id


def _remove_an_absent_component() -> ComponentsChange:
    return ComponentsChange(
        removed_components=frozenset({ComponentKey(name="solar", component_type="Generator")})
    )


def _put_a_component_twice() -> ComponentsChange:
    return ComponentsChange(
        put_components=(PutComponent(_build_generator(GAS)), PutComponent(_build_generator(GAS)))
    )


def _remove_and_put_one_component() -> ComponentsChange:
    return ComponentsChange(
        removed_components=frozenset({GAS}), put_components=(PutComponent(_build_generator(GAS)),)
    )


def _keep_a_series_the_parent_lacks() -> ComponentsChange:
    put = PutComponent(_build_generator(GAS), frozenset({_held_series(GAS, "p_min_pu")}))
    return ComponentsChange(put_components=(put,))


def _put_a_component_holding_a_series() -> ComponentsChange:
    generator = _build_generator(GAS)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(1.0,)), capable=CAPABLE)
    return ComponentsChange(put_components=(PutComponent(generator),))


def _keep_a_series_the_component_holds_itself() -> ComponentsChange:
    generator = ComponentModel(name=GAS.name, component_type=GAS.component_type)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(0.5,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    put = PutComponent(generator, frozenset({_held_series(GAS)}))
    return ComponentsChange(put_components=(put,))


@pytest.mark.parametrize(
    ("build_change", "reason"),
    [
        (_remove_an_absent_component, "solar' is removed, and the parent holds no such"),
        (_put_a_component_twice, "gas' is put twice"),
        (_remove_and_put_one_component, "gas' is both removed and put"),
        (_keep_a_series_the_parent_lacks, "which the parent does not hold"),
        (_put_a_component_holding_a_series, "holds the series 'p_max_pu'"),
        (_keep_a_series_the_component_holds_itself, "keeps the series 'p_max_pu' and holds it"),
    ],
    ids=[
        "absent-removal",
        "put-twice",
        "removed-and-put",
        "absent-series",
        "series-value",
        "held-itself",
    ],
)
def test_a_change_that_does_not_fit_is_refused_and_writes_nothing(
    warehouse: NetworkWarehouse, build_change: Any, reason: str
) -> None:
    # Arrange
    before = warehouse.get_record(KEY).version.version_id

    # Act
    with pytest.raises(ComponentsChangeRefusedError, match=reason):
        warehouse.update(KEY, build_change(), "change components")

    # Assert
    assert warehouse.get_record(KEY).version.version_id == before


def test_an_unknown_network_is_refused(networks: NetworkWarehouse) -> None:
    with pytest.raises(KeyError):
        networks.update(
            NetworkKey(project="acme", name="absent"),
            ComponentsChange(network_description="x"),
            "change components",
            parent_version_id=VersionId.LATEST,
        )


def test_the_parent_s_input_series_are_read_without_the_walk_over_its_components(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    document = _solved_network(3).model_dump(mode="json")

    def refuse(document: Any) -> None:
        raise AssertionError("the components were walked")

    monkeypatch.setattr(_components_change, "document_without_results", refuse)

    # Act
    holdings = build_parent_holdings(document)

    # Assert
    assert holdings.input_series == {_held_series(GAS), _held_series(WIND)}
