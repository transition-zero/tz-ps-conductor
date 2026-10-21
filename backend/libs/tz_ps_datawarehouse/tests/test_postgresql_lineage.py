"""The lineage tests of design section 12, against a real PostgreSQL server: what each
version reads back, and the rows each save writes, counted in the database itself."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    SolveResult,
    StorageConfig,
    VersionConflictError,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesSupport,
    ValueType,
    VersionId,
)

FRAMEWORK = "lineage_fw"
KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
CITY = ComponentKey(name="city", component_type="Load")
OUTPUT = "p_nom_opt"
LINEAGE_TABLES = ("version", "component", "component_removal", "value", "value_removal")


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.NONE,
        display_name=name,
        is_output_field=is_output,
    )


class _LineageFramework(Framework):
    """A generator with one input and one output, and a load with neither."""

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        generator = ComponentType(
            name="Generator",
            framework_name=FRAMEWORK,
            url_token="generators",
            parameter_types=(
                _parameter_type("p_nom", is_output=False),
                _parameter_type(OUTPUT, is_output=True),
            ),
        )
        load = ComponentType(
            name="Load", framework_name=FRAMEWORK, url_token="loads", parameter_types=()
        )
        return (generator, load)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_LineageFramework())


@pytest.fixture()
def warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        yield built
    finally:
        built.stop()


def _network(
    *, gas_p_nom: float = 100.0, has_city: bool = True, name: str = KEY.name
) -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=name, framework_name=FRAMEWORK)
    bodies = [
        {"name": "gas", "component_type": "Generator", "p_nom": gas_p_nom, "carrier": "gas"},
        {"name": "wind", "component_type": "Generator", "p_nom": 50.0},
    ]
    if has_city:
        bodies.append({"name": "city", "component_type": "Load", "p_set": 10.0})
    for body in bodies:
        network.add_or_replace(ComponentModel.model_validate(body))
    return network


def _solved(network: NetworkModel) -> NetworkModel:
    """The status and the outputs go on last: adding a component clears the results."""
    for key, optimum in ((GAS, 150.0), (WIND, 60.0)):
        held = network.find_component(key)
        assert held is not None
        setattr(held, OUTPUT, optimum)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _run_sql(url: str, statement: str, parameters: dict[str, Any] | None = None) -> list[Any]:
    async def run() -> list[Any]:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                return list((await connection.execute(text(statement), parameters or {})).all())
        finally:
            await engine.dispose()

    return asyncio.run(run())


def _count_rows(url: str) -> dict[str, int]:
    return {table: _run_sql(url, f"SELECT count(*) FROM {table}")[0][0] for table in LINEAGE_TABLES}


def _read_p_nom(warehouse: Warehouse, version_id: VersionId, key: NetworkKey = KEY) -> Any:
    held = warehouse.networks.get_version(key, version_id=version_id).network.find_component(GAS)
    assert held is not None
    return getattr(held, "p_nom", None)


def _holds_city(warehouse: Warehouse, version_id: VersionId) -> bool:
    read = warehouse.networks.get_version(KEY, version_id=version_id).network
    return read.find_component(CITY) is not None


class TestEachBranchReadsItsOwnLineage:
    def test_a_read_on_each_branch_after_a_removal_on_one(self, warehouse: Warehouse) -> None:
        # Arrange
        root = warehouse.networks.add(_network(), "create network").version_id
        edited = warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit").version_id

        # Act
        removed = warehouse.networks.update(
            KEY, _network(has_city=False), "remove city", parent_version_id=root
        ).version_id

        # Assert
        assert [_read_p_nom(warehouse, each) for each in (root, edited, removed)] == [
            100.0,
            200.0,
            100.0,
        ]
        assert [_holds_city(warehouse, each) for each in (root, edited, removed)] == [
            True,
            True,
            False,
        ]

    def test_the_same_row_removed_on_two_branches(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        root = warehouse.networks.add(_network(), "create network").version_id
        first = warehouse.networks.update(KEY, _network(has_city=False), "remove city")

        # Act
        second = warehouse.networks.update(
            KEY, _network(has_city=False), "remove city again", parent_version_id=root
        )

        # Assert
        removals = _run_sql(
            postgresql_url,
            "SELECT r.removed_in FROM component_removal r JOIN component c USING (row_id) "
            "WHERE c.name = 'city' ORDER BY r.removed_in",
        )
        assert [row[0] for row in removals] == [first.version_number, second.version_number]
        assert [
            _holds_city(warehouse, each) for each in (root, first.version_id, second.version_id)
        ] == [True, False, False]

    def test_two_networks_never_read_each_others_rows(self, warehouse: Warehouse) -> None:
        """Each network is read at version 2 while version 3 is current, so the read applies
        the rows version 2 added, and both networks have a version 2."""
        # Arrange
        other = NetworkKey(project=KEY.project, name="other")
        with_coal = _network(name=other.name)
        with_coal.add_or_replace(ComponentModel(name="coal", component_type="Generator"))
        for network in (_network(), _network(name=other.name)):
            warehouse.networks.add(network, "create network")
        for key, network in ((KEY, _network(gas_p_nom=200.0)), (other, with_coal)):
            warehouse.networks.update(key, network, "edit")
            warehouse.networks.update(key, _network(gas_p_nom=300.0, name=key.name), "edit")

        # Act
        read = [
            warehouse.networks.get_version(key, version_id=VersionId("2")) for key in (KEY, other)
        ]

        # Assert
        assert [
            sorted(key.name for key in _list_component_keys(each.network)) for each in read
        ] == [
            ["city", "gas", "wind"],
            ["city", "coal", "gas", "wind"],
        ]


def _list_component_keys(network: NetworkModel) -> list[ComponentKey]:
    return [component.component_key for component in network.components]


class TestASaveWritesOnlyWhatChanged:
    def test_a_one_attribute_save_writes_exactly_three_rows(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")
        before = _count_rows(postgresql_url)

        # Act
        warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")

        # Assert
        after = _count_rows(postgresql_url)
        written = {table: after[table] - before[table] for table in LINEAGE_TABLES}
        assert written == {
            "version": 1,
            "component": 0,
            "component_removal": 0,
            "value": 1,
            "value_removal": 1,
        }

    def test_an_unedited_copy_of_a_solved_version_writes_one_version_row(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        warehouse.networks.add(_solved(_network()), "create network")
        before = _count_rows(postgresql_url)

        # Act
        copied = warehouse.networks.update(KEY, _solved(_network()), "copy").version_id

        # Assert
        after = _count_rows(postgresql_url)
        assert {table: after[table] - before[table] for table in LINEAGE_TABLES} == {
            "version": 1,
            "component": 0,
            "component_removal": 0,
            "value": 0,
            "value_removal": 0,
        }
        read = warehouse.networks.get_version(KEY, version_id=copied).network
        held = read.find_component(GAS)
        assert held is not None
        assert (read.status, getattr(held, OUTPUT, None)) == (NetworkStatus.SUCCEEDED, 150.0)

    def test_a_solve_removes_each_output_of_its_parent(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        parent = warehouse.networks.add(_solved(_network()), "create network").version_id
        before = _count_rows(postgresql_url)

        # Act
        written = warehouse.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
            "a failed attempt",
            status=NetworkStatus.FAILED,
            parent_version_id=parent,
        )

        # Assert
        after = _count_rows(postgresql_url)
        assert after["value_removal"] - before["value_removal"] == 2
        held = warehouse.networks.get_version(KEY, version_id=written.version_id).network
        gas = held.find_component(GAS)
        assert gas is not None
        assert getattr(gas, OUTPUT, None) is None

    def test_a_refused_guarded_save_leaves_no_row_behind(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        read = warehouse.networks.add(_network(), "create network").version_id
        warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "displacing")
        rows_before = _count_rows(postgresql_url)
        versions_before = warehouse.networks.list_versions(KEY)

        # Act
        with pytest.raises(VersionConflictError):
            warehouse.networks.update(
                KEY, _network(has_city=False), "stale", expected_version_id=read
            )

        # Assert
        assert _count_rows(postgresql_url) == rows_before
        assert warehouse.networks.list_versions(KEY) == versions_before


def _save_nothing_more(warehouse: Warehouse) -> None:
    return None


def _save_an_edit(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")


def _save_a_removal(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(has_city=False), "remove city")


def _save_onto_an_older_version(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")
    warehouse.networks.update(
        KEY, _network(has_city=False), "remove city", parent_version_id=VersionId("1")
    )


def _save_a_run_that_advances(warehouse: Warehouse) -> None:
    warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results",
        status=NetworkStatus.FAILED,
        parent_version_id=VersionId("1"),
    )


def _save_a_run_that_lost_the_race(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")
    warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results",
        status=NetworkStatus.FAILED,
        parent_version_id=VersionId("1"),
    )


def _save_no_content(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, None, "invalid", status=NetworkStatus.INVALID)


_ROWS_IN_THE_CURRENT_VERSION = """
SELECT x.row_id FROM {table} x
JOIN network n ON n.network_id = x.network_id
JOIN version v ON v.network_id = n.network_id AND v.version_number = n.current_version_number
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""

_KEYFRAME_ROWS = """
SELECT s.keyframe_id, k.row_id FROM keyframe s JOIN keyframe_{table} k USING (keyframe_id)
"""

_KEYFRAME_LINEAGE_ROWS = """
SELECT s.keyframe_id, x.row_id FROM keyframe s
JOIN version v ON v.network_id = s.network_id AND v.version_number = s.version_number
JOIN {table} x ON x.network_id = s.network_id
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""


def _read_rows(url: str, statement: str, table: str) -> set[tuple[int, ...]]:
    return {tuple(row) for row in _run_sql(url, statement.format(table=table))}


def _read_row_ids(url: str, statement: str, table: str) -> set[int]:
    return {row[0] for row in _run_sql(url, statement.format(table=table))}


@pytest.mark.parametrize(
    "save",
    [
        _save_nothing_more,
        _save_an_edit,
        _save_a_removal,
        _save_onto_an_older_version,
        _save_a_run_that_advances,
        _save_a_run_that_lost_the_race,
        _save_no_content,
    ],
)
def test_every_keyframe_is_the_lineage_read_of_its_version(
    warehouse: Warehouse, postgresql_url: str, save: Callable[[Warehouse], None]
) -> None:
    # Arrange
    warehouse.networks.add(_solved(_network()), "create network")

    # Act
    save(warehouse)

    # Assert
    for table in ("component", "value"):
        lineage = _read_rows(postgresql_url, _KEYFRAME_LINEAGE_ROWS, table)
        assert _read_rows(postgresql_url, _KEYFRAME_ROWS, table) == lineage


_FIRST_KEYFRAME_ROWS = """
SELECT s.row_id FROM keyframe_{table} s
JOIN version v ON v.keyframe_id = s.keyframe_id
WHERE v.version_number = 1
"""

_FIRST_VERSION_ROWS = """
SELECT row_id FROM {table} WHERE added_in = 1
"""


def test_the_first_keyframe_lists_every_row_in_the_first_version(
    warehouse: Warehouse, postgresql_url: str
) -> None:
    # Act
    warehouse.networks.add(_solved(_network()), "create network")

    # Assert
    for table in ("component", "value"):
        in_version = _read_row_ids(postgresql_url, _ROWS_IN_THE_CURRENT_VERSION, table)
        keyframe = {row_id for _, row_id in _read_rows(postgresql_url, _KEYFRAME_ROWS, table)}
        assert keyframe == in_version != set()


def test_the_first_keyframe_is_unchanged_by_later_saves(
    warehouse: Warehouse, postgresql_url: str
) -> None:
    # Arrange
    warehouse.networks.add(_solved(_network()), "create network")

    # Act
    for save in (_save_an_edit, _save_onto_an_older_version, _save_a_run_that_lost_the_race):
        save(warehouse)

    # Assert
    for table in ("component", "value"):
        first = _read_row_ids(postgresql_url, _FIRST_VERSION_ROWS, table)
        assert _read_row_ids(postgresql_url, _FIRST_KEYFRAME_ROWS, table) == first


@pytest.mark.parametrize(
    ("save", "counts"),
    [
        (_save_a_removal, {"Generator": 2}),
        (_save_onto_an_older_version, {"Generator": 2}),
    ],
)
def test_a_listing_counts_the_components_the_current_version_holds(
    warehouse: Warehouse, save: Callable[[Warehouse], None], counts: dict[str, int]
) -> None:
    """The current version is not its own keyframe, so the count applies its segment."""
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    save(warehouse)

    # Assert
    assert [record.component_counts for record in warehouse.networks.list_records()] == [counts]


def test_a_record_counts_each_typed_component_its_version_holds(warehouse: Warehouse) -> None:
    # Arrange
    network = _network()
    network.add_or_replace(ComponentModel(name="untyped", component_type=""))

    # Act
    warehouse.networks.add(network, "create network")

    # Assert
    counts = {"Generator": 2, "Load": 1}
    assert warehouse.networks.get_record(KEY).component_counts == counts
    assert [each.component_counts for each in warehouse.networks.list_records()] == [counts]
