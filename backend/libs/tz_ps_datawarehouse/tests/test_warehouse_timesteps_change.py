"""A slice of the time axis, against each adapter and the git adapter's JSON mirror.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    TimestepsChange,
    VersionConflictError,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    StoredSeries,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "sliced_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p", "p_max_pu", "p_min_pu"})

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
                    _parameter_type("p_min_pu", is_output=False, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


pytestmark = pytest.mark.usefixtures("needs_series")


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_GeneratorOnlyFramework())


def _solved_network(count: int) -> NetworkModel:
    """Two input series that differ at every position, a constant, and one solve's
    output. The status and the metadata go on last: adding a component clears them."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_min_pu", values=tuple(float(i) for i in range(count))),
        capable=CAPABLE,
    )
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=tuple(1000.0 + i for i in range(count))),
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


def _kept(count: int) -> tuple[int, ...]:
    """The short network keeps its ends. The long one keeps more than 512 timesteps,
    skipping the first and one in the middle, so a renumbering that only shifts fails."""
    if count == 3:
        return (0, 2)
    return tuple(index for index in range(1, count) if index != 300)


def _series_of(network: NetworkModel, attribute: str) -> tuple[float, ...] | None:
    held = network.find_component(
        ComponentModel(name="gas", component_type="Generator").component_key
    )
    assert held is not None
    return {
        parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
    }.get(attribute)


def _slice(warehouse: NetworkWarehouse, count: int) -> NetworkModel:
    info = warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")
    return warehouse.get_version(KEY, version_id=info.version_id).network


class TestASliceCutsEverySeries:
    def test_the_axis_keeps_the_labels_at_the_kept_indexes(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        sliced = _slice(warehouse, count)

        assert sliced.timesteps == tuple(f"t{index}" for index in _kept(count))

    def test_each_input_series_keeps_the_values_at_the_kept_indexes(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        sliced = _slice(warehouse, count)

        assert _series_of(sliced, "p_min_pu") == tuple(float(i) for i in _kept(count))
        assert _series_of(sliced, "p_max_pu") == tuple(1000.0 + i for i in _kept(count))

    def test_a_constant_is_left_whole(self, warehouse: NetworkWarehouse, count: int) -> None:
        sliced = _slice(warehouse, count)

        assert _series_of(sliced, "p_nom") == (50.0,)

    def test_the_index_counts_the_cut_length(self, warehouse: NetworkWarehouse, count: int) -> None:
        warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")

        lengths = {held.length for held in warehouse.get_series_index(KEY).series}
        assert lengths == {len(_kept(count))}

    def test_every_kept_value_is_renumbered_from_zero(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path
    ) -> None:
        """A read sorts by index and ignores a gap, so only the indexes themselves show a
        copy that kept the parent's numbering."""
        warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")
        target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))

        warehouse.write_input_series(KEY, target)

        lengths = ParquetSeriesReader(target, DuckdbLimits.build_default(tmp_path)).read_lengths()
        assert set(lengths.values()) == {len(_kept(count))}

    def test_the_cut_reaches_where_non_versioned_reads_the_network(
        self, warehouse: NetworkWarehouse, count: int, tmp_path: Path, writes_json_records: bool
    ) -> None:
        warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")

        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert mirrored.timesteps == tuple(f"t{index}" for index in _kept(count))
        assert _series_of(mirrored, "p_min_pu") == tuple(float(i) for i in _kept(count))

    def test_no_stored_number_becomes_a_python_object(
        self, warehouse: NetworkWarehouse, count: int, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def _refuse(_: StoredSeries) -> Any:
            raise AssertionError("a slice decoded a partition")

        monkeypatch.setattr(StoredSeries, "read", _refuse)

        warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")


class TestASliceIsAnEdit:
    def test_it_reports_the_network_as_never_run(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        info = warehouse.update(KEY, TimestepsChange(_kept(count)), "slice timesteps")

        assert info.status is NetworkStatus.NOT_RUN

    def test_it_drops_the_outputs_and_the_metadata(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        sliced = _slice(warehouse, count)

        assert _series_of(sliced, "p") is None
        assert sliced.metadata == {}

    def test_a_stale_expected_version_is_refused(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        with pytest.raises(VersionConflictError):
            warehouse.update(
                KEY,
                TimestepsChange(_kept(count)),
                "slice timesteps",
                expected_version_id=VersionId("0" * 40),
            )


class TestIndexesNoSliceCanTake:
    @pytest.mark.parametrize(
        "kept",
        [(), (2, 0), (0, 0), (0, 3)],
        ids=["empty", "out-of-order", "repeated", "past-the-end"],
    )
    def test_they_are_refused_and_write_nothing(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, kept: tuple[int, ...]
    ) -> None:
        projects.create(ProjectModel(name=KEY.project))
        networks.add(_solved_network(3), "create network")
        before = networks.get_record(KEY).version.version_id

        with pytest.raises(ValueError, match="timestep"):
            networks.update(KEY, TimestepsChange(kept), "slice timesteps")

        assert networks.get_record(KEY).version.version_id == before
