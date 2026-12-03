"""A network whose series are split over several stored files reads back whole.

Splitting a partition is a write-side decision, so every backend must answer the same
series before and after it, whether or not it stores parquet at all.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import duckdb
import numpy as np
import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound import _series_files
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    calculate_group,
    calculate_group_count,
    find_group_file,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _series_aggregates,
    json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    AggregatesBySeries,
)
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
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
    SeriesAggregate,
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueType,
    VersionId,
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


READ_GENERATOR = "Generator-3"

ANSWERED_GENERATOR = "Generator-1"
"""In another group than ``READ_GENERATOR``."""

_CHANGED_SEED = 100
"""Past every generator's own seed, so a changed series matches no other."""

MISPLACED_GENERATOR = "Generator-4"
"""The group after its own holds other generators, so a read that looks there opens a file
and counts its rows."""


@pytest.fixture()
def unstored_aggregates(monkeypatch: pytest.MonkeyPatch) -> None:
    """A save from now on stores no aggregates, so an aggregate read opens the files."""

    def _write_none(*_: object) -> bool:
        return False

    monkeypatch.setattr(json_network_warehouse, "write_stored_aggregates", _write_none)
    monkeypatch.setattr(_git, "write_stored_aggregates", _write_none)


def _calculate_group_of(component_name: str) -> int:
    count = calculate_group_count(GENERATOR_COUNT, GENERATOR_COUNT * TIMESTEP_COUNT)
    return calculate_group(component_name, count)


def _find_group_of(file: str) -> int | None:
    found = find_group_file(file)
    return found.group if found is not None else None


def _read_one_series(
    networks: NetworkWarehouse, component_name: str, version_id: VersionId | None = None
) -> list[float]:
    target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))
    networks.write_input_series(
        KEY,
        target,
        version_id=version_id,
        selection=SeriesSelection(component_names=frozenset({component_name})),
    )
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=target))
        rows = connection.execute(
            f"SELECT value FROM read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    return [float(value) for (value,) in rows]


def _read_one_mean(
    networks: NetworkWarehouse, component_name: str, version_id: VersionId | None = None
) -> float | None:
    return _read_means(networks, [component_name], version_id)[component_name]


def _read_means(
    networks: NetworkWarehouse, component_names: list[str], version_id: VersionId | None = None
) -> dict[str, float | None]:
    found = networks.read_series_aggregates(
        KEY,
        [SeriesAggregate.MEAN],
        version_id=version_id,
        selection=SeriesSelection(component_names=frozenset(component_names)),
    )
    return {
        name: found.aggregates[SeriesIdentity("Generator", name, ATTRIBUTE)][SeriesAggregate.MEAN]
        for name in component_names
    }


def _forget_the_stored_aggregates_of(monkeypatch: pytest.MonkeyPatch, component_name: str) -> None:
    """A read from now on finds no stored aggregate of the component, as for a series the
    write could not aggregate."""
    read = _series_aggregates.read_stored_aggregates

    def _read_without(*arguments: Any) -> AggregatesBySeries:
        found = read(*arguments)
        return {
            identity: values
            for identity, values in found.items()
            if identity.component_name != component_name
        }

    monkeypatch.setattr(_series_aggregates, "read_stored_aggregates", _read_without)


def test_a_read_of_one_series_opens_no_file_of_another_group(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    corrupt_every_file_of_another_group: Callable[[str, str], int],
    request: pytest.FixtureRequest,
) -> None:
    """A git read that takes the commit rather than the files on disk, as on Windows,
    extracts no file of another group either."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    assert corrupt_every_file_of_another_group(ATTRIBUTE, READ_GENERATOR)
    names = request.getfixturevalue("extracted")

    found = _read_one_series(warehouse, READ_GENERATOR)

    assert found == pytest.approx(_build_values(3).tolist())
    assert {_find_group_of(name) for name in names} <= {_calculate_group_of(READ_GENERATOR)}


def test_an_aggregate_of_one_series_opens_no_file_of_another_group(
    unstored_aggregates: None,
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    corrupt_every_file_of_another_group: Callable[[str, str], int],
    request: pytest.FixtureRequest,
) -> None:
    """A git read that takes the commit rather than the files on disk, as on Windows,
    extracts no file of another group either."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    assert corrupt_every_file_of_another_group(ATTRIBUTE, READ_GENERATOR)
    names = request.getfixturevalue("extracted")

    found = _read_one_mean(warehouse, READ_GENERATOR)

    assert found == pytest.approx(float(np.mean(_build_values(3))))
    assert {_find_group_of(name) for name in names} <= {_calculate_group_of(READ_GENERATOR)}


def _write_a_second_version(warehouse: NetworkWarehouse) -> VersionId:
    """Every series a test of the older version reads changes, so a read of the wrong
    version answers other values."""
    parent = warehouse.get_version(KEY).version.version_id
    changed = ["Generator-0", READ_GENERATOR, ANSWERED_GENERATOR, MISPLACED_GENERATOR]
    warehouse.write_series(
        KEY,
        _build_change(
            {
                SeriesIdentity("Generator", name, ATTRIBUTE): _build_values(_CHANGED_SEED + number)
                for number, name in enumerate(changed)
            }
        ),
        "change the series the tests read",
    )
    return parent


def test_a_read_of_an_older_version_extracts_the_files_of_one_group(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    request: pytest.FixtureRequest,
) -> None:
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    parent = _write_a_second_version(warehouse)
    names = request.getfixturevalue("extracted")

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            _read_one_series(warehouse, READ_GENERATOR, parent)
        return
    found = _read_one_series(warehouse, READ_GENERATOR, parent)

    assert found == pytest.approx(_build_values(3).tolist())
    assert names
    assert {_find_group_of(name) for name in names} == {_calculate_group_of(READ_GENERATOR)}


def test_an_aggregate_of_an_older_version_extracts_the_files_of_one_group(
    unstored_aggregates: None,
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    request: pytest.FixtureRequest,
) -> None:
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    parent = _write_a_second_version(warehouse)
    names = request.getfixturevalue("extracted")

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            _read_one_mean(warehouse, READ_GENERATOR, parent)
        return
    found = _read_one_mean(warehouse, READ_GENERATOR, parent)

    assert found == pytest.approx(float(np.mean(_build_values(3))))
    assert names
    assert {_find_group_of(name) for name in names} == {_calculate_group_of(READ_GENERATOR)}


def test_an_aggregate_of_an_older_version_extracts_only_what_no_stored_aggregate_answers(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    assert _calculate_group_of(ANSWERED_GENERATOR) != _calculate_group_of(READ_GENERATOR)
    parent = _write_a_second_version(warehouse)
    _forget_the_stored_aggregates_of(monkeypatch, READ_GENERATOR)
    names = request.getfixturevalue("extracted")
    wanted = [READ_GENERATOR, ANSWERED_GENERATOR]

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            _read_means(warehouse, wanted, parent)
        return
    found = _read_means(warehouse, wanted, parent)

    assert found == pytest.approx(
        {
            READ_GENERATOR: float(np.mean(_build_values(3))),
            ANSWERED_GENERATOR: float(np.mean(_build_values(1))),
        }
    )
    assert {_find_group_of(name) for name in names} == {_calculate_group_of(READ_GENERATOR)}


def test_an_aggregate_of_an_older_version_that_stored_aggregates_answer_extracts_no_file(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    request: pytest.FixtureRequest,
) -> None:
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    parent = _write_a_second_version(warehouse)
    names = request.getfixturevalue("extracted")

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            _read_one_mean(warehouse, READ_GENERATOR, parent)
        return
    found = _read_one_mean(warehouse, READ_GENERATOR, parent)

    assert found == pytest.approx(float(np.mean(_build_values(3))))
    assert names == []


@pytest.fixture()
def miscalculate_group(monkeypatch: pytest.MonkeyPatch) -> Callable[[], None]:
    """From the call on, a read looks for each series one group past the one it lies in,
    as it would in files no plan of this document wrote."""

    def _miscalculate() -> None:
        calculate = _series_files.calculate_group
        count = calculate_group_count(GENERATOR_COUNT, GENERATOR_COUNT * TIMESTEP_COUNT)
        occupied = {_calculate_group_of(f"Generator-{number}") for number in range(GENERATOR_COUNT)}
        assert (_calculate_group_of(MISPLACED_GENERATOR) + 1) % count in occupied

        def _calculate_the_next(component_name: str, group_count: int) -> int:
            return (calculate(component_name, group_count) + 1) % group_count

        monkeypatch.setattr(_series_files, "calculate_group", _calculate_the_next)

    return _miscalculate


def test_a_read_answers_the_whole_series_where_its_group_file_holds_another(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    miscalculate_group: Callable[[], None],
) -> None:
    miscalculate_group()

    found = _read_one_series(warehouse, MISPLACED_GENERATOR)

    assert found == pytest.approx(_build_values(4).tolist())


def test_an_aggregate_answers_the_whole_series_where_its_group_file_holds_another(
    unstored_aggregates: None,
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    miscalculate_group: Callable[[], None],
) -> None:
    miscalculate_group()

    found = _read_one_mean(warehouse, MISPLACED_GENERATOR)

    assert found == pytest.approx(float(np.mean(_build_values(4))))


def test_an_older_version_answers_the_whole_series_where_its_group_file_holds_another(
    one_file_for_each_generator: None,
    warehouse: NetworkWarehouse,
    keeps_every_version: bool,
    miscalculate_group: Callable[[], None],
) -> None:
    parent = _write_a_second_version(warehouse)
    miscalculate_group()

    if not keeps_every_version:
        with pytest.raises(VersionNotFoundError):
            _read_one_series(warehouse, MISPLACED_GENERATOR, parent)
        return
    found = _read_one_series(warehouse, MISPLACED_GENERATOR, parent)

    assert found == pytest.approx(_build_values(4).tolist())
