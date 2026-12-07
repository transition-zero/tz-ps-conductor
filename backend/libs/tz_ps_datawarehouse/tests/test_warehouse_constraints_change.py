"""A constraints change, against each adapter and the git adapter's JSON mirror.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import ConstraintsChange, NetworkWarehouse, ProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    CustomConstraint,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_testing.held_statements import set_duckdb_refusal_outside_held_statements

FRAMEWORK = "constrained_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p", "p_max_pu", "p_nom"})

LONG = 600

CONSTRAINTS = (CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 100"),)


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


def _solved_network(count: int, offset: float = 0.0) -> NetworkModel:
    """An input series, a constant, and one solve's output. The status and the metadata go
    on last: adding a component clears them."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=tuple(offset + i for i in range(count))),
        capable=CAPABLE,
    )
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(50.0,), value_kind=ValueKind.CONSTANT), capable=CAPABLE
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


def _series_of(network: NetworkModel, attribute: str) -> tuple[float, ...] | None:
    held = network.find_component(
        ComponentModel(name="gas", component_type="Generator").component_key
    )
    assert held is not None
    return {
        parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
    }.get(attribute)


def _replace(warehouse: NetworkWarehouse) -> NetworkModel:
    info = warehouse.update(KEY, ConstraintsChange(CONSTRAINTS), "replace constraints")
    return warehouse.get_version(KEY, version_id=info.version_id).network


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a constraints change touched a partition")


class TestAConstraintsChange:
    @pytest.mark.usefixtures("needs_series")
    def test_the_version_holds_the_constraints_and_every_input(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        replaced = _replace(warehouse)

        # Assert
        assert replaced.constraints == CONSTRAINTS
        assert _series_of(replaced, "p_max_pu") == tuple(float(i) for i in range(count))
        assert _series_of(replaced, "p_nom") == (50.0,)

    def test_it_drops_the_outputs_as_an_edit_does(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        replaced = _replace(warehouse)

        # Assert
        assert replaced.status is NetworkStatus.NOT_RUN
        assert replaced.metadata == {}
        assert _series_of(replaced, "p") is None

    @pytest.mark.usefixtures("needs_series")
    def test_it_reaches_where_non_versioned_reads_the_network(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path, writes_json_records: bool
    ) -> None:
        # Act
        _replace(warehouse)

        # Assert
        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert mirrored.constraints == CONSTRAINTS
        assert _series_of(mirrored, "p_max_pu") == tuple(float(i) for i in range(count))
        assert _series_of(mirrored, "p") is None

    def test_no_partition_is_read_or_written(
        self, warehouse: NetworkWarehouse, count: int, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Act
        with monkeypatch.context() as refusing:
            set_duckdb_refusal_outside_held_statements(refusing, _refuse)
            refusing.setattr(StoredSeries, "read", _refuse)
            refusing.setattr(StoredSeries, "write", _refuse)
            refusing.setattr(_git, "extract_series", _refuse)
            warehouse.update(KEY, ConstraintsChange(CONSTRAINTS), "replace constraints")

        # Assert
        assert warehouse.get_record(KEY).constraints == CONSTRAINTS

    def test_a_name_held_twice_is_refused_and_writes_nothing(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version.version_id
        twice = (*CONSTRAINTS, CustomConstraint(name="CAP", expression="1 <= 2"))

        # Act
        with pytest.raises(ValueError, match="not unique"):
            warehouse.update(KEY, ConstraintsChange(twice), "replace constraints")

        # Assert
        assert warehouse.get_record(KEY).version.version_id == before


def test_a_mirror_a_publish_left_behind_takes_the_whole_commit(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_solved_network(LONG), "create network")
    JsonNetworkWarehouse(tmp_path).update(KEY, _solved_network(LONG, offset=7.0), "mirror edit")

    # Act
    networks.update(KEY, ConstraintsChange(CONSTRAINTS), "replace constraints")

    # Assert
    mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
    assert mirrored.constraints == CONSTRAINTS
    assert _series_of(mirrored, "p_max_pu") == tuple(float(i) for i in range(LONG))
