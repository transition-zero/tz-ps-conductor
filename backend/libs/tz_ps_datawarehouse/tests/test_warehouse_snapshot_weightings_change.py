"""A snapshot weightings change, against each adapter and the git adapter's JSON mirror.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    SnapshotWeightingsChange,
    VersionNotFoundError,
)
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
    VersionId,
)
from tz_ps_models.expressions import AttributeKind

FRAMEWORK = "weighted_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p", "p_max_pu", "p_nom"})

LONG = 600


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


def _weigh(count: int, *, generators: float = 1.0) -> SnapshotWeightingsChange:
    return SnapshotWeightingsChange(
        {"objective": (3.0,) * count, "generators": (generators,) * count}
    )


def _replace(warehouse: NetworkWarehouse, count: int) -> NetworkModel:
    info = warehouse.update(KEY, _weigh(count), "replace snapshot weightings")
    return warehouse.get_version(KEY, version_id=info.version_id).network


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a snapshot weightings change touched a partition")


class TestASnapshotWeightingsChange:
    @pytest.mark.usefixtures("needs_series")
    def test_the_version_holds_the_weightings_and_every_input(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        replaced = _replace(warehouse, count)

        # Assert
        assert replaced.snapshot_weightings == {"objective": (3.0,) * count}
        assert _series_of(replaced, "p_max_pu") == tuple(float(i) for i in range(count))
        assert _series_of(replaced, "p_nom") == (50.0,)

    def test_it_drops_the_outputs_as_an_edit_does(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        replaced = _replace(warehouse, count)

        # Assert
        assert replaced.status is NetworkStatus.NOT_RUN
        assert replaced.metadata == {}
        assert _series_of(replaced, "p") is None

    def test_weightings_of_1_everywhere_store_none(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        warehouse.update(KEY, _weigh(count, generators=2.0), "weigh")

        # Act
        info = warehouse.update(
            KEY, SnapshotWeightingsChange({"objective": (1.0,) * count}), "unweigh"
        )

        # Assert
        assert (
            "snapshot_weightings"
            not in warehouse.get_document(KEY, version_id=info.version_id).document
        )

    def test_an_earlier_version_keeps_its_own_weightings(
        self, warehouse: NetworkWarehouse, count: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        earlier = warehouse.update(KEY, _weigh(count), "weigh")
        warehouse.update(KEY, _weigh(count, generators=2.0), "weigh again")

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                warehouse.get_document(KEY, version_id=earlier.version_id)
            return
        read = warehouse.get_document(KEY, version_id=earlier.version_id)

        # Assert
        assert read.document["snapshot_weightings"] == {"objective": [3.0] * count}

    @pytest.mark.usefixtures("needs_series")
    def test_it_reaches_where_non_versioned_reads_the_network(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path, writes_json_records: bool
    ) -> None:
        # Act
        _replace(warehouse, count)

        # Assert
        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert mirrored.snapshot_weightings == {"objective": (3.0,) * count}
        assert _series_of(mirrored, "p_max_pu") == tuple(float(i) for i in range(count))
        assert _series_of(mirrored, "p") is None

    def test_no_partition_is_read_or_written(
        self, warehouse: NetworkWarehouse, count: int, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Act
        with monkeypatch.context() as refusing:
            refusing.setattr(duckdb, "connect", _refuse)
            refusing.setattr(StoredSeries, "read", _refuse)
            refusing.setattr(StoredSeries, "write", _refuse)
            refusing.setattr(_git, "extract_series", _refuse)
            info = warehouse.update(KEY, _weigh(count), "replace snapshot weightings")

        # Assert
        held = warehouse.get_document(KEY, version_id=info.version_id).document[
            "snapshot_weightings"
        ]
        assert held == {"objective": [3.0] * count}


def test_a_mirror_a_publish_left_behind_takes_the_whole_commit(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_solved_network(LONG), "create network")
    JsonNetworkWarehouse(tmp_path).update(KEY, _solved_network(LONG, offset=7.0), "mirror edit")

    # Act
    networks.update(KEY, _weigh(LONG), "replace snapshot weightings")

    # Assert
    mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
    assert mirrored.snapshot_weightings == {"objective": (3.0,) * LONG}
    assert _series_of(mirrored, "p_max_pu") == tuple(float(i) for i in range(LONG))


class TestReadingTheWeightingsOfAVersion:
    """The read a page waits for before it asks for any chart, so it reads no component."""

    def test_it_answers_what_the_version_holds(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        info = warehouse.update(KEY, _weigh(count), "weigh")

        # Act, Assert
        held = warehouse.read_snapshot_weightings(KEY, version_id=info.version_id)
        assert held == {"objective": (3.0,) * count}

    def test_it_answers_nothing_for_a_version_that_holds_none(
        self, warehouse: NetworkWarehouse
    ) -> None:
        assert warehouse.read_snapshot_weightings(KEY) == {}

    def test_it_raises_for_an_unknown_version(self, warehouse: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            warehouse.read_snapshot_weightings(KEY, version_id=VersionId("unknown-version"))

    def test_it_raises_for_an_unknown_network(self, warehouse: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.read_snapshot_weightings(NetworkKey(project=KEY.project, name="absent"))
