"""A read of a version's series that keeps its results, against each adapter.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound._series_codec import ParquetSeriesReader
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
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "result_series_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p", "p_max_pu"})

LONG = 600


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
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
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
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
    """Two generators, each with an input series and a solve's output series. The status
    goes on last: adding a component clears it."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    for name in ("gas", "wind"):
        generator = ComponentModel(name=name, component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(count))),
            capable=CAPABLE,
        )
        generator.set_parameter(
            Parameter(attribute="p", values=tuple(float(i) for i in range(count))),
            capable=CAPABLE,
        )
    network.status = NetworkStatus.SUCCEEDED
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


def _read_staged(
    warehouse: NetworkWarehouse, selection: SeriesSelection, tmp_path: Path
) -> dict[SeriesIdentity, int]:
    target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))
    warehouse.write_input_series(KEY, target, selection=selection)
    return ParquetSeriesReader(target, DuckdbLimits.build_default(tmp_path)).read_lengths()


def test_a_selection_that_includes_results_writes_the_solve_s_series(
    warehouse: NetworkWarehouse, count: int, tmp_path: Path
) -> None:
    # Arrange
    selection = SeriesSelection(component_names=frozenset({"wind"}), includes_results=True)

    # Act
    staged = _read_staged(warehouse, selection, tmp_path)

    # Assert
    assert staged == {
        SeriesIdentity("Generator", "wind", "p"): count,
        SeriesIdentity("Generator", "wind", "p_max_pu"): count,
    }


def test_a_selection_writes_no_result_by_default(
    warehouse: NetworkWarehouse, count: int, tmp_path: Path
) -> None:
    # Arrange
    selection = SeriesSelection(component_names=frozenset({"wind"}))

    # Act
    staged = _read_staged(warehouse, selection, tmp_path)

    # Assert
    assert staged == {SeriesIdentity("Generator", "wind", "p_max_pu"): count}
