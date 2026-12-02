"""A network whose series are split over several stored files reads back whole.

Splitting a partition is a write-side decision, so every backend must answer the same
series before and after it, whether or not it stores parquet at all.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    VersionNotFoundError,
)
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "split_partition_fw"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEP_COUNT = 600
"""Longer than the inline limit, so every series goes to parquet."""

GENERATOR_COUNT = 8

ATTRIBUTE = "p_max_pu"

pytestmark = pytest.mark.usefixtures("needs_series")


class _SplitPartitionFramework(Framework):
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
                        name=ATTRIBUTE,
                        framework_name=FRAMEWORK,
                        value_type=ValueType.FLOAT,
                        series_support=SeriesSupport.OPTIONAL,
                        display_name=ATTRIBUTE,
                        is_output_field=False,
                        kind=AttributeKind.INPUT,
                    ),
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
    return Framework.register(_SplitPartitionFramework())


@pytest.fixture()
def one_file_for_each_generator(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test network is far below the real target size, so the target comes down to it."""
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES",
        TIMESTEP_COUNT * 8,
    )


def _build_values(seed: int) -> Any:
    return np.random.default_rng(seed).random(TIMESTEP_COUNT)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    for number in range(GENERATOR_COUNT):
        component = ComponentModel(name=f"Generator-{number}", component_type="Generator")
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute=ATTRIBUTE, values=_build_values(number)),
            capable=frozenset({ATTRIBUTE}),
        )
    return network


def _read_every_series(networks: NetworkWarehouse) -> dict[str, tuple[float, ...]]:
    network = networks.get_version(KEY).network
    return {
        component.name: tuple(component.parameters[0].values.tolist())
        for component in network.components
    }


def _assert_each_series_is(
    found: dict[str, tuple[float, ...]], expected: dict[str, tuple[float, ...]]
) -> None:
    assert set(found) == set(expected)
    for name, values in expected.items():
        assert found[name] == pytest.approx(values), name


def _build_change(series: dict[SeriesIdentity, Any]) -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, series)
    return SeriesChange(parquet)


@pytest.fixture()
def warehouse(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(), "import")
    return networks


def test_a_split_network_answers_the_series_it_was_given(
    one_file_for_each_generator: None, warehouse: NetworkWarehouse
) -> None:
    expected = {
        f"Generator-{number}": tuple(_build_values(number).tolist())
        for number in range(GENERATOR_COUNT)
    }

    _assert_each_series_is(_read_every_series(warehouse), expected)


def test_the_import_writes_a_partition_as_several_files(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    tmp_path: Path,
    writes_json_records: bool,
) -> None:
    """The split must happen, or every other test here passes over one file."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")

    directories = [path for path in tmp_path.rglob("attribute=*") if path.is_dir()]

    assert directories
    assert all(len(list(path.glob("*.parquet"))) > 1 for path in directories)


def test_a_split_network_answers_what_an_unsplit_one_answers(
    warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same network, written as one file for each partition, answers the same."""
    unsplit = _read_every_series(warehouse)
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES",
        TIMESTEP_COUNT * 8,
    )
    warehouse.write_series(
        KEY,
        _build_change({SeriesIdentity("Generator", "Generator-0", ATTRIBUTE): _build_values(99)}),
        "split the partition",
    )

    found = _read_every_series(warehouse)

    assert found["Generator-0"] == pytest.approx(tuple(_build_values(99).tolist()))
    _assert_each_series_is(
        {name: found[name] for name in found if name != "Generator-0"},
        {name: unsplit[name] for name in unsplit if name != "Generator-0"},
    )


def test_a_change_to_a_split_network_leaves_every_other_series_alone(
    one_file_for_each_generator: None, warehouse: NetworkWarehouse
) -> None:
    before = _read_every_series(warehouse)

    warehouse.write_series(
        KEY,
        _build_change({SeriesIdentity("Generator", "Generator-3", ATTRIBUTE): _build_values(99)}),
        "change one series",
    )

    found = _read_every_series(warehouse)
    assert found["Generator-3"] == pytest.approx(tuple(_build_values(99).tolist()))
    _assert_each_series_is(
        {name: found[name] for name in found if name != "Generator-3"},
        {name: before[name] for name in before if name != "Generator-3"},
    )


def test_an_older_version_of_a_split_network_still_reads_its_own_series(
    one_file_for_each_generator: None, warehouse: NetworkWarehouse, keeps_every_version: bool
) -> None:
    parent = warehouse.get_version(KEY).version.version_id
    before = _read_every_series(warehouse)

    warehouse.write_series(
        KEY,
        _build_change({SeriesIdentity("Generator", "Generator-3", ATTRIBUTE): _build_values(99)}),
        "change one series",
    )

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            warehouse.get_version(KEY, version_id=parent)
        return
    network = warehouse.get_version(KEY, version_id=parent).network
    held = {
        component.name: tuple(component.parameters[0].values.tolist())
        for component in network.components
    }
    _assert_each_series_is(held, before)
