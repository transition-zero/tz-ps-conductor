"""The list of features a stored network requires, against each adapter."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ComponentsChange,
    ConstraintsChange,
    CorruptRecordError,
    DerivedValuesChange,
    NetworkWarehouse,
    ProjectWarehouse,
    PutComponent,
    SnapshotWeightingsChange,
    SolveResult,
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
    NetworkStatus,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesSupport,
    UnknownFeatureError,
    ValueKind,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind

FRAMEWORK = "stochastic_fw"

KEY = NetworkKey(project="acme", name="baseline")

_TIMESTEPS = ("t0", "t1", "t2")

# What each adapter answered for the network of ``_build_network()`` before the list
# existed. The key order is the adapter's own.
_DOCUMENT_WITH_NO_DIMENSION = {
    "document": (
        '{"name": "baseline", "framework_name": "stochastic_fw", "project_name": "acme", '
        '"description": "", "status": "not_run", "metadata": {}, '
        '"timesteps": ["t0", "t1", "t2"], "constraints": [], "derived_values": [], '
        '"components": [{"component_type": "Generator", "name": "gas"}], '
        '"parameters": [{"component_type": "Generator", "component_name": "gas", '
        '"attribute": "marginal_cost", "value_kind": "constant", "values": [50.0], '
        '"form": "inline"}]}'
    ),
    "rows": (
        '{"name": "baseline", "project_name": "acme", "framework_name": "stochastic_fw", '
        '"description": "", "status": "not_run", "metadata": {}, '
        '"timesteps": ["t0", "t1", "t2"], "constraints": [], "derived_values": [], '
        '"components": [{"component_type": "Generator", "name": "gas"}], '
        '"parameters": [{"component_type": "Generator", "component_name": "gas", '
        '"attribute": "marginal_cost", "value_kind": "constant", "values": [50.0]}]}'
    ),
}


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
                    ParameterType(
                        name="marginal_cost",
                        framework_name=FRAMEWORK,
                        value_type=ValueType.FLOAT,
                        series_support=SeriesSupport.OPTIONAL,
                        display_name="marginal_cost",
                        is_output_field=False,
                        kind=AttributeKind.INPUT,
                    ),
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


_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(
        DimensionLabel(key="low", name="Low gas price"),
        DimensionLabel(key="high", name="High gas price"),
    ),
    data={"weight": (0.4, 0.6)},
)


def _build_network(*dimensions: NetworkDimension) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=FRAMEWORK, timesteps=_TIMESTEPS
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="marginal_cost", values=(50.0,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    network.set_dimensions(dimensions)
    return network


@pytest.fixture()
def empty_warehouse(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    return networks


@pytest.fixture()
def warehouse(empty_warehouse: NetworkWarehouse) -> NetworkWarehouse:
    empty_warehouse.add(_build_network(_SCENARIOS), "create network")
    return empty_warehouse


@pytest.fixture()
def save_as_a_newer_build(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[Callable[[NetworkWarehouse, tuple[str, ...]], None]]:
    """Saves the network as a build that knows more features would: the list it writes
    names them."""

    def save(warehouse: NetworkWarehouse, requires: tuple[str, ...]) -> None:
        with monkeypatch.context() as newer_build:
            newer_build.setattr(NetworkModel, "requires", property(lambda self: requires))
            warehouse.update(KEY, _build_network(_SCENARIOS), "saved by a newer build")

    yield save


def _read_requires(warehouse: NetworkWarehouse, **arguments: Any) -> object:
    return warehouse.get_document(KEY, **arguments).document.get("requires")


class TestAStoredNetworkWithDimensions:
    def test_the_document_requires_dimensions(self, warehouse: NetworkWarehouse) -> None:
        assert _read_requires(warehouse) == ["dimensions"]

    def test_the_version_reads_with_its_dimensions(self, warehouse: NetworkWarehouse) -> None:
        assert warehouse.get_version(KEY).network == _build_network(_SCENARIOS)

    def test_a_whole_save_with_no_dimension_removes_the_list(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Act
        warehouse.update(KEY, _build_network(), "drop the scenarios")

        # Assert
        assert "requires" not in warehouse.get_document(KEY).document

    def test_a_whole_save_that_adds_a_dimension_adds_the_list(
        self, empty_warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        empty_warehouse.add(_build_network(), "create network")

        # Act
        empty_warehouse.update(KEY, _build_network(_SCENARIOS), "add the scenarios")

        # Assert
        assert _read_requires(empty_warehouse) == ["dimensions"]

    def test_an_earlier_version_keeps_its_own_list(
        self, warehouse: NetworkWarehouse, keeps_every_version: bool
    ) -> None:
        # Arrange
        earlier = warehouse.get_record(KEY).version
        warehouse.update(KEY, _build_network(), "drop the scenarios")

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                warehouse.get_document(KEY, version_id=earlier.version_id)
            return

        # Assert
        assert _read_requires(warehouse, version_id=earlier.version_id) == ["dimensions"]

    @pytest.mark.parametrize(
        "change",
        [
            SnapshotWeightingsChange({"objective": (3.0,) * len(_TIMESTEPS)}),
            ConstraintsChange(()),
            DerivedValuesChange(()),
            TimestepsChange((0, 2)),
            ComponentsChange(
                put_components=(
                    PutComponent(ComponentModel(name="coal", component_type="Generator")),
                )
            ),
        ],
        ids=["snapshot-weightings", "constraints", "derived-values", "timesteps", "components"],
    )
    def test_a_change_of_another_part_keeps_the_list(
        self, warehouse: NetworkWarehouse, change: Any
    ) -> None:
        # Act
        info = warehouse.update(KEY, change, "change another part")

        # Assert
        assert _read_requires(warehouse, version_id=info.version_id) == ["dimensions"]

    def test_a_run_s_version_keeps_the_list(
        self, warehouse: NetworkWarehouse, record_run: Callable[[str], None]
    ) -> None:
        # Arrange
        record_run("run-1")
        parent = warehouse.get_record(KEY).version.version_id

        # Act
        info = warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="attempt-1")),
            "a failed solve",
            status=NetworkStatus.FAILED,
            parent_version_id=parent,
        )

        # Assert
        assert _read_requires(warehouse, version_id=info.version_id) == ["dimensions"]


class TestAStoredNetworkWithNoDimension:
    def test_the_document_is_the_one_stored_before_the_list_existed(
        self, empty_warehouse: NetworkWarehouse, writes_json_records: bool
    ) -> None:
        # Act
        empty_warehouse.add(_build_network(), "create network")

        # Assert
        expected = _DOCUMENT_WITH_NO_DIMENSION["document" if writes_json_records else "rows"]
        assert json.dumps(empty_warehouse.get_document(KEY).document) == expected


class TestAStoredNetworkThatRequiresAFeatureTheBuildLacks:
    def test_the_version_is_refused_and_the_refusal_names_the_feature(
        self,
        warehouse: NetworkWarehouse,
        save_as_a_newer_build: Callable[[NetworkWarehouse, tuple[str, ...]], None],
    ) -> None:
        # Arrange
        save_as_a_newer_build(warehouse, ("dimensions", "attachments"))

        # Act
        with pytest.raises(UnknownFeatureError) as refused:
            warehouse.get_version(KEY)

        # Assert
        assert refused.value.features == ("attachments",)
        assert str(refused.value) == (
            "network 'acme/baseline' needs the feature 'attachments', which this version of "
            "Conductor does not have. Open it with a newer version."
        )

    def test_every_feature_the_build_lacks_is_named(
        self,
        warehouse: NetworkWarehouse,
        save_as_a_newer_build: Callable[[NetworkWarehouse, tuple[str, ...]], None],
    ) -> None:
        # Arrange
        save_as_a_newer_build(warehouse, ("snapshot_periods", "dimensions", "attachments"))

        # Act
        with pytest.raises(UnknownFeatureError) as refused:
            warehouse.get_version(KEY)

        # Assert
        assert refused.value.features == ("snapshot_periods", "attachments")

    def test_the_document_and_the_record_still_answer(
        self,
        warehouse: NetworkWarehouse,
        save_as_a_newer_build: Callable[[NetworkWarehouse, tuple[str, ...]], None],
    ) -> None:
        # Arrange
        save_as_a_newer_build(warehouse, ("dimensions", "attachments"))

        # Assert
        assert _read_requires(warehouse) == ["dimensions", "attachments"]
        assert warehouse.get_record(KEY).key == KEY

    def test_an_earlier_version_the_build_can_read_still_loads(
        self,
        warehouse: NetworkWarehouse,
        save_as_a_newer_build: Callable[[NetworkWarehouse, tuple[str, ...]], None],
        keeps_every_version: bool,
    ) -> None:
        # Arrange
        earlier = warehouse.get_record(KEY).version
        save_as_a_newer_build(warehouse, ("dimensions", "attachments"))
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                warehouse.get_version(KEY, version_id=earlier.version_id)
            return

        # Act
        read = warehouse.get_version(KEY, version_id=earlier.version_id)

        # Assert
        assert read.network == _build_network(_SCENARIOS)

    def test_a_change_of_another_part_keeps_the_feature_the_build_lacks(
        self,
        warehouse: NetworkWarehouse,
        save_as_a_newer_build: Callable[[NetworkWarehouse, tuple[str, ...]], None],
    ) -> None:
        # Arrange
        save_as_a_newer_build(warehouse, ("dimensions", "attachments"))

        # Act
        warehouse.update(KEY, DerivedValuesChange(()), "change another part")

        # Assert
        assert _read_requires(warehouse) == ["dimensions", "attachments"]
        with pytest.raises(UnknownFeatureError):
            warehouse.get_version(KEY)


class TestAStoredDocumentWhoseListIsMalformed:
    @pytest.mark.parametrize(
        "held", ["attachments", [1], {"attachments": True}], ids=["text", "number", "mapping"]
    )
    def test_the_version_is_a_corrupt_record(
        self,
        warehouse: NetworkWarehouse,
        overwrite_a_network_document: Callable[[NetworkKey, Any], None],
        held: Any,
    ) -> None:
        # Arrange
        document = dict(warehouse.get_document(KEY).document)
        overwrite_a_network_document(KEY, {**document, "requires": held})

        # Act
        with pytest.raises(CorruptRecordError):
            warehouse.get_version(KEY)
