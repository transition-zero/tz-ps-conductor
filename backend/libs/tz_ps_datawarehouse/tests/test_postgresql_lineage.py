"""The lineage tests of design section 12, against a real PostgreSQL server: what each
version reads back, and the rows each save writes, counted in the database itself."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    SolveResult,
    StorageConfig,
    VersionConflictError,
    VersionNotFoundError,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import (
    DEFAULT_KEYFRAME_INTERVAL,
    PostgresqlSettings,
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
from tz_ps_models.expressions import AttributeKind
from tz_ps_testing.warehouses import build_warehouse_dependencies

FRAMEWORK = "lineage_fw"
KEY = NetworkKey(project="acme", name="baseline")
RUN = "run-1"
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
CITY = ComponentKey(name="city", component_type="Load")
OUTPUT = "p_nom_opt"
LINEAGE_TABLES = ("version", "component", "component_removal", "value", "value_removal")
KEYFRAME_INTERVAL = 4
"""Two one-attribute saves: each removes one value row and adds one."""


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.NONE,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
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
def warehouse(
    postgresql_url: str, record_postgresql_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    yield from _open_warehouse(postgresql_url, DEFAULT_KEYFRAME_INTERVAL, record_postgresql_run)


@pytest.fixture()
def keyframed(
    postgresql_url: str, record_postgresql_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    """Writes a keyframe once a read would apply ``KEYFRAME_INTERVAL`` changed rows."""
    yield from _open_warehouse(postgresql_url, KEYFRAME_INTERVAL, record_postgresql_run)


def _open_warehouse(
    url: str, keyframe_interval: int, record_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=url, keyframe_interval=keyframe_interval),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        record_run(RUN)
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


Reader = Callable[..., list[Any]]


def _count_rows(read: Reader, url: str) -> dict[str, int]:
    return {table: read(url, f"SELECT count(*) FROM {table}")[0][0] for table in LINEAGE_TABLES}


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
        assert [_read_p_nom(warehouse, version_id) for version_id in (root, edited, removed)] == [
            100.0,
            200.0,
            100.0,
        ]
        assert [_holds_city(warehouse, version_id) for version_id in (root, edited, removed)] == [
            True,
            True,
            False,
        ]

    def test_the_same_row_removed_on_two_branches(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        root = warehouse.networks.add(_network(), "create network").version_id
        first = warehouse.networks.update(KEY, _network(has_city=False), "remove city")

        # Act
        second = warehouse.networks.update(
            KEY, _network(has_city=False), "remove city again", parent_version_id=root
        )

        # Assert
        removals = read_postgresql(
            postgresql_url,
            "SELECT r.removed_in FROM component_removal r JOIN component c USING (row_id) "
            "WHERE c.name = 'city' ORDER BY r.removed_in",
        )
        assert [row[0] for row in removals] == [first.version_number, second.version_number]
        assert [
            _holds_city(warehouse, version_id)
            for version_id in (root, first.version_id, second.version_id)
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
            sorted(key.name for key in _list_component_keys(version.network)) for version in read
        ] == [
            ["city", "gas", "wind"],
            ["city", "coal", "gas", "wind"],
        ]


def _list_component_keys(network: NetworkModel) -> list[ComponentKey]:
    return [component.component_key for component in network.components]


class TestASaveWritesOnlyWhatChanged:
    def test_a_one_attribute_save_writes_exactly_three_rows(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")
        before = _count_rows(read_postgresql, postgresql_url)

        # Act
        warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")

        # Assert
        after = _count_rows(read_postgresql, postgresql_url)
        written = {table: after[table] - before[table] for table in LINEAGE_TABLES}
        assert written == {
            "version": 1,
            "component": 0,
            "component_removal": 0,
            "value": 1,
            "value_removal": 1,
        }

    def test_an_unedited_copy_of_a_solved_version_writes_one_version_row(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        warehouse.networks.add(_solved(_network()), "create network")
        before = _count_rows(read_postgresql, postgresql_url)

        # Act
        copied = warehouse.networks.update(KEY, _solved(_network()), "copy").version_id

        # Assert
        after = _count_rows(read_postgresql, postgresql_url)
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
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        parent = warehouse.networks.add(_solved(_network()), "create network").version_id
        before = _count_rows(read_postgresql, postgresql_url)

        # Act
        written = warehouse.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1")),
            "a failed attempt",
            status=NetworkStatus.FAILED,
            parent_version_id=parent,
        )

        # Assert
        after = _count_rows(read_postgresql, postgresql_url)
        assert after["value_removal"] - before["value_removal"] == 2
        held = warehouse.networks.get_version(KEY, version_id=written.version_id).network
        gas = held.find_component(GAS)
        assert gas is not None
        assert getattr(gas, OUTPUT, None) is None

    def test_a_refused_guarded_save_leaves_no_row_behind(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        read = warehouse.networks.add(_network(), "create network").version_id
        warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "displacing")
        rows_before = _count_rows(read_postgresql, postgresql_url)
        versions_before = warehouse.networks.list_versions(KEY)

        # Act
        with pytest.raises(VersionConflictError):
            warehouse.networks.update(
                KEY, _network(has_city=False), "stale", expected_version_id=read
            )

        # Assert
        assert _count_rows(read_postgresql, postgresql_url) == rows_before
        assert warehouse.networks.list_versions(KEY) == versions_before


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
        SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1")),
        "results",
        status=NetworkStatus.FAILED,
        parent_version_id=VersionId("1"),
    )


def _save_a_run_that_lost_the_race(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(gas_p_nom=200.0), "edit")
    warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1")),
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


def _read_rows(read: Reader, url: str, statement: str, table: str) -> set[tuple[int, ...]]:
    return {tuple(row) for row in read(url, statement.format(table=table))}


def _read_row_ids(read: Reader, url: str, statement: str, table: str) -> set[int]:
    return {row[0] for row in read(url, statement.format(table=table))}


_FIRST_KEYFRAME_ROWS = """
SELECT s.row_id FROM keyframe_{table} s
JOIN version v ON v.keyframe_id = s.keyframe_id
WHERE v.version_number = 1
"""

_FIRST_VERSION_ROWS = """
SELECT row_id FROM {table} WHERE added_in = 1
"""


def test_the_first_keyframe_lists_every_row_in_the_first_version(
    warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
) -> None:
    # Act
    warehouse.networks.add(_solved(_network()), "create network")

    # Assert
    for table in ("component", "value"):
        in_version = _read_row_ids(
            read_postgresql, postgresql_url, _ROWS_IN_THE_CURRENT_VERSION, table
        )
        keyframe = _read_row_ids(read_postgresql, postgresql_url, _FIRST_KEYFRAME_ROWS, table)
        assert keyframe == in_version != set()


@pytest.mark.parametrize(
    "save",
    [
        _save_an_edit,
        _save_a_removal,
        _save_onto_an_older_version,
        _save_a_run_that_advances,
        _save_a_run_that_lost_the_race,
        _save_no_content,
    ],
)
def test_the_first_keyframe_is_unchanged_by_a_later_save(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Reader,
    save: Callable[[Warehouse], None],
) -> None:
    # Arrange
    warehouse.networks.add(_solved(_network()), "create network")

    # Act
    save(warehouse)

    # Assert
    for table in ("component", "value"):
        first = _read_row_ids(read_postgresql, postgresql_url, _FIRST_VERSION_ROWS, table)
        found = _read_row_ids(read_postgresql, postgresql_url, _FIRST_KEYFRAME_ROWS, table)
        assert found == first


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
    assert [
        summary.component_counts for summary in warehouse.networks.list_summaries(limit=10).items
    ] == [counts]


def test_a_record_counts_each_typed_component_its_version_holds(warehouse: Warehouse) -> None:
    # Arrange
    network = _network()
    network.add_or_replace(ComponentModel(name="untyped", component_type=""))

    # Act
    warehouse.networks.add(network, "create network")

    # Assert
    counts = {"Generator": 2, "Load": 1}
    assert warehouse.networks.get_record(KEY).component_counts == counts
    assert [
        summary.component_counts for summary in warehouse.networks.list_summaries(limit=10).items
    ] == [counts]


_KEYFRAMES = """
SELECT s.version_number, s.keyframe_id FROM keyframe s ORDER BY s.version_number
"""

_ROWS_OF_KEYFRAME = "SELECT row_id FROM keyframe_{table} WHERE keyframe_id = :keyframe_id"

_LINEAGE_ROWS_OF_VERSION = """
SELECT x.row_id FROM {table} x
JOIN version v ON v.network_id = x.network_id AND v.version_number = :version_number
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""

_KEYFRAME_OF_VERSION = """
SELECT keyframe_id, changes_since_keyframe FROM version WHERE version_number = :number
"""


def _read_keyframes(read: Reader, url: str) -> dict[int, int]:
    """Each keyframe's id, by the version it is exact for."""
    return {row.version_number: row.keyframe_id for row in read(url, _KEYFRAMES)}


def _read_keyframe_rows(read: Reader, url: str, table: str, keyframe_id: int) -> set[int]:
    statement = _ROWS_OF_KEYFRAME.format(table=table)
    return {row[0] for row in read(url, statement, {"keyframe_id": keyframe_id})}


def _read_lineage_rows(read: Reader, url: str, table: str, version_number: int) -> set[int]:
    """The rows in a version, from its whole ancestor list and no keyframe."""
    statement = _LINEAGE_ROWS_OF_VERSION.format(table=table)
    return {row[0] for row in read(url, statement, {"version_number": version_number})}


def _save_p_nom(warehouse: Warehouse, p_nom: float, parent: VersionId = VersionId.LATEST) -> int:
    edited = _network(gas_p_nom=p_nom)
    return warehouse.networks.update(
        KEY, edited, f"p_nom {p_nom}", parent_version_id=parent
    ).version_number


class TestKeyframes:
    def test_a_save_that_reaches_the_interval_writes_its_lineage_as_a_keyframe(
        self, keyframed: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        # Arrange
        keyframed.networks.add(_network(), "create network")
        _save_p_nom(keyframed, 200.0)

        # Act
        reached = _save_p_nom(keyframed, 300.0)

        # Assert
        keyframes = _read_keyframes(read_postgresql, postgresql_url)
        assert list(keyframes) == [1, reached]
        for table in ("component", "value"):
            lineage = _read_lineage_rows(read_postgresql, postgresql_url, table, reached)
            written = _read_keyframe_rows(
                read_postgresql, postgresql_url, table, keyframes[reached]
            )
            assert written == lineage != set()
        assert read_postgresql(postgresql_url, _KEYFRAME_OF_VERSION, {"number": reached}) == [
            (keyframes[reached], 0)
        ]

    def test_the_versions_around_a_keyframe_read_as_they_were_saved(
        self, keyframed: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        """The keyframe falls on version 3; the versions after it remove ``city``."""
        # Arrange
        keyframed.networks.add(_network(), "create network")
        saved = {_save_p_nom(keyframed, p_nom): p_nom for p_nom in (200.0, 300.0)}
        for p_nom in (400.0, 500.0, 600.0):
            edited = _network(gas_p_nom=p_nom, has_city=False)
            saved[keyframed.networks.update(KEY, edited, "edit").version_number] = p_nom

        # Act
        read = {number: _read_p_nom(keyframed, VersionId(str(number))) for number in saved}
        holds_city = [_holds_city(keyframed, VersionId(str(number))) for number in saved]

        # Assert
        assert 3 in _read_keyframes(read_postgresql, postgresql_url)
        assert read == saved
        assert holds_city == [True, True, False, False, False]

    def test_a_run_that_lost_the_race_gets_a_keyframe_too(
        self, keyframed: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        """Version 2 edits one value and keeps both outputs; the run on it removes them,
        which brings its count to the interval, while version 3 is current."""
        # Arrange
        keyframed.networks.add(_solved(_network()), "create network")
        keyframed.networks.update(KEY, _solved(_network(gas_p_nom=200.0)), "edit")
        keyframed.networks.update(KEY, _network(gas_p_nom=300.0), "edit")

        # Act
        lost = keyframed.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1")),
            "results",
            status=NetworkStatus.FAILED,
            parent_version_id=VersionId("2"),
        )

        # Assert
        keyframes = _read_keyframes(read_postgresql, postgresql_url)
        assert keyframed.networks.get_record(KEY).version.version_number == 3
        assert read_postgresql(
            postgresql_url, _KEYFRAME_OF_VERSION, {"number": lost.version_number}
        ) == [(keyframes[lost.version_number], 0)]
        for table in ("component", "value"):
            lineage = _read_lineage_rows(
                read_postgresql, postgresql_url, table, lost.version_number
            )
            written = _read_keyframe_rows(
                read_postgresql, postgresql_url, table, keyframes[lost.version_number]
            )
            assert written == lineage

    def test_a_keyframe_never_changes_after_later_saves(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        """A run that lost its race and an older branch made current, each between two
        keyframes, then another lost run after the keyframe that follows the branch."""
        # Arrange
        warehouse.networks.add(_network(), "create network")

        # Act
        for index in range(1, _SAVES + 1):
            _save_the_next_version(warehouse, index)

        # Assert
        keyframes = _read_keyframes(read_postgresql, postgresql_url)
        assert len(keyframes) > _SAVES // DEFAULT_KEYFRAME_INTERVAL
        for number, keyframe_id in keyframes.items():
            for table in ("component", "value"):
                lineage = _read_lineage_rows(read_postgresql, postgresql_url, table, number)
                listed = _read_keyframe_rows(read_postgresql, postgresql_url, table, keyframe_id)
                assert listed == lineage, f"the keyframe of version {number} changed"
        person_saves = (
            "SELECT max(changes_since_keyframe) FROM version WHERE authoring_run_id IS NULL"
        )
        assert read_postgresql(postgresql_url, person_saves)[0][0] < DEFAULT_KEYFRAME_INTERVAL
        assert read_postgresql(postgresql_url, _A_KEYFRAME_OFF_ITS_VERSIONS_LINEAGE) == []


_A_KEYFRAME_OFF_ITS_VERSIONS_LINEAGE = """
SELECT v.version_number FROM version v
JOIN keyframe s ON s.keyframe_id = v.keyframe_id
WHERE s.version_number <> ALL(v.ancestors)
"""


_SAVES_PER_KEYFRAME = DEFAULT_KEYFRAME_INTERVAL // 2
"""A one-attribute save removes one value row and adds one."""

_CYCLE = 4 * _SAVES_PER_KEYFRAME
"""The last save of each cycle makes an older branch current, and the middle one is a run
that lost its race."""

_SAVES = _CYCLE + 2 * _SAVES_PER_KEYFRAME


def _save_the_next_version(warehouse: Warehouse, index: int) -> None:
    current = warehouse.networks.get_record(KEY).version.version_number
    if index % _CYCLE == 0:
        _save_p_nom(warehouse, float(index), parent=VersionId(str(current - 5)))
    elif index % _CYCLE == _CYCLE // 2:
        warehouse.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id=f"job-{index}")),
            "results",
            status=NetworkStatus.FAILED,
            parent_version_id=VersionId(str(current - 1)),
        )
    else:
        _save_p_nom(warehouse, float(index))


class TestDeleteVersion:
    def test_a_version_that_owns_a_keyframe_takes_it_with_it(
        self, keyframed: Warehouse, postgresql_url: str, read_postgresql: Reader
    ) -> None:
        """Versions 2 and 3 each change two values off version 1, so each has its own
        keyframe, and version 3 leaves version 2 behind with no child."""
        # Arrange
        keyframed.networks.add(_network(), "create network")
        abandoned = keyframed.networks.update(KEY, _network(gas_p_nom=200.0, has_city=False), "a")
        current = keyframed.networks.update(
            KEY,
            _network(gas_p_nom=300.0, has_city=False),
            "b",
            parent_version_id=VersionId("1"),
        )
        assert list(_read_keyframes(read_postgresql, postgresql_url)) == [1, 2, 3]

        # Act
        keyframed.networks.delete_version(KEY, abandoned.version_id)

        # Assert
        assert list(_read_keyframes(read_postgresql, postgresql_url)) == [1, 3]
        assert [_read_p_nom(keyframed, VersionId(each)) for each in ("1", "3")] == [100.0, 300.0]
        keyframes = _read_keyframes(read_postgresql, postgresql_url)
        for table in ("component", "value"):
            listed = _read_keyframe_rows(
                read_postgresql, postgresql_url, table, keyframes[current.version_number]
            )
            lineage = _read_lineage_rows(
                read_postgresql, postgresql_url, table, current.version_number
            )
            assert listed == lineage

    def test_a_deleted_version_number_is_never_given_again(self, warehouse: Warehouse) -> None:
        """The run's version is the highest number and not current, so it can go."""
        # Arrange
        warehouse.networks.add(_network(), "create network")
        _save_p_nom(warehouse, 200.0)
        lost = warehouse.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1")),
            "results",
            status=NetworkStatus.FAILED,
            parent_version_id=VersionId("1"),
        )
        warehouse.networks.delete_version(KEY, lost.version_id)

        # Act
        written = _save_p_nom(warehouse, 300.0)

        # Assert
        assert written == lost.version_number + 1
        with pytest.raises(VersionNotFoundError):
            warehouse.networks.get_record(KEY, version_id=lost.version_id)


class TestAPortFamilyPatternInPostgresql:
    """``TypeColumns.is_attribute_selected`` matches a declared pattern with ``re.match``,
    which anchors at the start, and PostgreSQL's ``~`` matches a substring, so the
    converted pattern must carry both anchors itself."""

    @pytest.mark.parametrize(
        ("pattern", "attribute", "matches"),
        [
            (r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "bus2", True),
            (r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "bus1", False),
            (r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "backup_bus2", False),
            # A declared pattern needs no leading caret, because re.match anchors it.
            (r"bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "bus2", True),
            (r"bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "backup_bus2", False),
            (r"bus(?:[2-9]|[1-9]\d+)(?![\s\S])", "bus2_spare", False),
            (r"^flow_cap\[[^\[\]]+\](?![\s\S])", "flow_cap[electricity]", True),
            (r"^flow_cap\[[^\[\]]+\](?![\s\S])", "net_flow_cap[electricity]", False),
        ],
    )
    def test_it_matches_the_names_the_python_selection_keeps(
        self,
        postgresql_url: str,
        read_postgresql: Reader,
        pattern: str,
        attribute: str,
        matches: bool,
    ) -> None:
        # Arrange
        from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
            _build_postgresql_pattern,
        )
        from tz_ps_models import TypeColumns

        selection = TypeColumns("Link", frozenset(), frozenset({pattern}))

        # Act
        found = read_postgresql(
            postgresql_url,
            "SELECT :attribute ~ :pattern",
            {"attribute": attribute, "pattern": _build_postgresql_pattern(pattern)},
        )

        # Assert
        assert selection.is_attribute_selected(attribute) is matches
        assert found[0][0] is matches
