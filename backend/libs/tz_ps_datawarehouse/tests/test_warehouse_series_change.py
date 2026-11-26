"""A person's series change, against each adapter.

The framework here declares one output attribute, one series-capable input and one
attribute that may only hold a constant, which is everything the checks need.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    SeriesChangeRefusedError,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_expressions import AttributeKind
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
    SeriesSupport,
    ValueType,
    VersionInfo,
)
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "generator_only_fw"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEPS = ("t0", "t1", "t2")

GAS_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

GAS_MIN = SeriesIdentity("Generator", "gas", "p_min_pu")

GAS_P = SeriesIdentity("Generator", "gas", "p")

GAS_NOM = SeriesIdentity("Generator", "gas", "p_nom")

CAPABLE = frozenset({"p", "p_max_pu", "p_min_pu"})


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
    """A registry of this module's own, so no test depends on what another module's
    import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_GeneratorOnlyFramework())


def _solved_network(inputs: tuple[float, ...] = (0.1, 0.2, 0.3)) -> NetworkModel:
    """A network that already holds one input series and one solve's output.

    The status and the metadata go on last: adding a component clears the results, and
    a document reading as never run has its outputs dropped when it is read back.
    """
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=TIMESTEPS,
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_min_pu", values=inputs), capable=CAPABLE)
    generator.set_parameter(Parameter(attribute="p", values=(7.0, 8.0, 9.0)), capable=CAPABLE)
    network.status = NetworkStatus.SUCCEEDED
    network.metadata = {"objective": 1234.5}
    return network


@pytest.fixture()
def warehouse_with_solved_network(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_solved_network(), "create network")
    return networks


def _build_parquet() -> StoredObject:
    return StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))


def _build_series_change(
    series: dict[SeriesIdentity, tuple[float, ...]],
    removed_series: frozenset[SeriesIdentity] = frozenset(),
) -> SeriesChange:
    parquet = _build_parquet()
    write_series_parquet(parquet, series)
    return SeriesChange(parquet, removed_series)


def _update_with_series(
    warehouse: NetworkWarehouse, series: dict[SeriesIdentity, tuple[float, ...]]
) -> VersionInfo:
    return warehouse.write_series(KEY, _build_series_change(series), "update series").version


def _series_of(network: NetworkModel, attribute: str) -> tuple[float, ...] | None:
    held = network.find_component(
        ComponentModel(name="gas", component_type="Generator").component_key
    )
    assert held is not None
    found = {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}
    return found.get(attribute)


def _read(warehouse_with_solved_network: NetworkWarehouse, info: VersionInfo) -> NetworkModel:
    return warehouse_with_solved_network.get_version(KEY, version_id=info.version_id).network


class TestASeriesChangeBecomesAVersion:
    def test_the_version_reports_the_written_series(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert _series_of(_read(warehouse_with_solved_network, info), "p_max_pu") == (0.4, 0.5, 0.6)

    def test_a_series_the_change_does_not_name_is_carried_forward(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert _series_of(_read(warehouse_with_solved_network, info), "p_min_pu") == (0.1, 0.2, 0.3)

    def test_a_change_replaces_the_series_of_the_same_name(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MIN: (0.7, 0.8, 0.9)})

        assert _series_of(_read(warehouse_with_solved_network, info), "p_min_pu") == (0.7, 0.8, 0.9)

    def test_the_timesteps_are_unchanged(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert _read(warehouse_with_solved_network, info).timesteps == TIMESTEPS


class TestASeriesChangeIsAnEdit:
    def test_it_drops_the_results_of_the_parent_version(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert _series_of(_read(warehouse_with_solved_network, info), "p") is None

    def test_it_reports_the_network_as_never_run(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert info.status is NetworkStatus.NOT_RUN

    def test_it_drops_the_metadata_the_solve_wrote(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        info = _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5, 0.6)})

        assert _read(warehouse_with_solved_network, info).metadata == {}


class TestASeriesChangeTheNetworkCannotTake:
    def test_an_absent_component_is_refused_by_name(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(
                warehouse_with_solved_network,
                {SeriesIdentity("Generator", "ghost", "p_max_pu"): (0.4, 0.5, 0.6)},
            )

        assert [refused.identifier for refused in raised.value.refused] == [
            "Generator.ghost.p_max_pu"
        ]
        assert "ghost" in raised.value.refused[0].reason

    def test_an_attribute_that_cannot_vary_is_refused_by_name(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(warehouse_with_solved_network, {GAS_NOM: (1.0, 2.0, 3.0)})

        assert "'p_nom'" in raised.value.refused[0].reason

    def test_an_output_attribute_is_refused(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        """A person writes inputs. A solve is the only writer of an output."""
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(warehouse_with_solved_network, {GAS_P: (1.0, 2.0, 3.0)})

        assert "'p'" in raised.value.refused[0].reason

    def test_an_attribute_holding_the_nul_character_is_refused(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(
                warehouse_with_solved_network,
                {SeriesIdentity("Generator", "gas", "p_max_pu\x00x"): (0.4, 0.5, 0.6)},
            )

        assert "NUL character" in raised.value.refused[0].reason

    def test_a_length_that_is_not_the_timestep_count_is_refused_naming_both(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5)})

        assert "2 value(s)" in raised.value.refused[0].reason
        assert "3 timestep(s)" in raised.value.refused[0].reason

    def test_every_failing_series_is_reported(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        with pytest.raises(SeriesChangeRefusedError) as raised:
            _update_with_series(
                warehouse_with_solved_network, {GAS_NOM: (1.0, 2.0, 3.0), GAS_P: (1.0, 2.0, 3.0)}
            )

        assert [refused.identity.attribute for refused in raised.value.refused] == ["p", "p_nom"]

    def test_a_refused_change_leaves_the_network_at_its_previous_version(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        before = warehouse_with_solved_network.get_version(KEY)

        with pytest.raises(SeriesChangeRefusedError):
            _update_with_series(warehouse_with_solved_network, {GAS_MAX: (0.4, 0.5)})

        after = warehouse_with_solved_network.get_version(KEY)
        assert after.version.version_id == before.version.version_id
        assert _series_of(after.network, "p") == (7.0, 8.0, 9.0)

    def test_a_removal_naming_an_absent_component_is_refused_by_name(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        ghost = SeriesIdentity("Generator", "ghost", "p_min_pu")
        change = _build_series_change({}, removed_series=frozenset({ghost}))

        with pytest.raises(SeriesChangeRefusedError) as raised:
            warehouse_with_solved_network.write_series(KEY, change, "remove a series")

        assert [refused.identity for refused in raised.value.refused] == [ghost]

    def test_a_series_both_written_and_removed_is_refused_by_name(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        change = _build_series_change(
            {GAS_MAX: (0.4, 0.5, 0.6)}, removed_series=frozenset({GAS_MAX})
        )

        with pytest.raises(SeriesChangeRefusedError) as raised:
            warehouse_with_solved_network.write_series(KEY, change, "update series")

        assert [refused.identity for refused in raised.value.refused] == [GAS_MAX]

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.write_series(
                KEY, _build_series_change({GAS_MAX: (0.4, 0.5, 0.6)}), "update series"
            )


class TestARemovedSeriesIsGone:
    def test_the_version_holds_no_removed_series(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        change = _build_series_change({}, removed_series=frozenset({GAS_MIN}))

        info = warehouse_with_solved_network.write_series(KEY, change, "remove a series").version

        assert _series_of(_read(warehouse_with_solved_network, info), "p_min_pu") is None

    def test_the_removal_reaches_where_non_versioned_reads_the_network(
        self,
        warehouse_with_solved_network: NetworkWarehouse,
        tmp_path: Path,
        writes_json_records: bool,
    ) -> None:
        """The git adapter publishes each version as a JSON mirror at the same root."""
        change = _build_series_change({}, removed_series=frozenset({GAS_MIN}))

        warehouse_with_solved_network.write_series(KEY, change, "remove a series")

        if not writes_json_records:
            assert not JsonNetworkWarehouse(tmp_path).exists(KEY)
            return
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert _series_of(mirrored, "p_min_pu") is None


class TestNoWrittenNumberBecomesAPythonObject:
    LENGTH = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1

    @pytest.fixture()
    def warehouse_with_long_network(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> NetworkWarehouse:
        projects.create(ProjectModel(name=KEY.project))
        network = NetworkModel(
            project_name=KEY.project,
            name=KEY.name,
            framework_name=FRAMEWORK,
            timesteps=tuple(f"t{index}" for index in range(self.LENGTH)),
        )
        network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
        networks.add(network, "create network")
        return networks

    def test_a_long_series_goes_from_parquet_to_parquet(
        self,
        warehouse_with_long_network: NetworkWarehouse,
        monkeypatch: pytest.MonkeyPatch,
        writes_json_records: bool,
    ) -> None:
        """The rows a version is written from are the numbers that passed through
        Python. A written series over the inline limit contributes none of them."""
        written: dict[str, Any] = {}
        original = StoredSeries.write

        def _capture(
            dataset: StoredSeries,
            rows: Any,
            copy_from_update: Any = None,
            copy_from_previous_version: Any = None,
        ) -> None:
            written["rows"] = list(rows)
            written["copy_from_update"] = copy_from_update
            original(dataset, rows, copy_from_update, copy_from_previous_version)

        monkeypatch.setattr(StoredSeries, "write", _capture)
        values = tuple(float(index) for index in range(self.LENGTH))

        info = warehouse_with_long_network.write_series(
            KEY, _build_series_change({GAS_MAX: values}), "update series"
        ).version

        assert _series_of(_read(warehouse_with_long_network, info), "p_max_pu") == values
        if not writes_json_records:
            assert written == {}
            return
        assert written["rows"] == []
        assert written["copy_from_update"].series == [GAS_MAX]


class TestAMisindexedSeriesIsRefused:
    def test_a_gap_in_the_timestep_indexes_is_refused(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        parquet = _build_parquet()
        _write_gapped_indexes(parquet)

        with pytest.raises(SeriesChangeRefusedError) as raised:
            warehouse_with_solved_network.write_series(KEY, SeriesChange(parquet), "update series")

        assert raised.value.refused[0].identity == GAS_MAX

    def test_every_misindexed_series_is_reported(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        parquet = _build_parquet()
        _write_gapped_indexes(parquet, "p_max_pu", "p_min_pu")

        with pytest.raises(SeriesChangeRefusedError) as raised:
            warehouse_with_solved_network.write_series(KEY, SeriesChange(parquet), "update series")

        assert [refused.identity for refused in raised.value.refused] == [GAS_MAX, GAS_MIN]

    def test_an_index_that_is_not_a_whole_number_is_refused(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        """0.5, 1.5 and 2.5 count and span as a dense 0 to 2 once rounded, so the check
        must compare the indexes themselves.

        The count matches the network's timesteps on purpose: a shorter series would be
        refused by the length check instead, and the test would pass without the
        indexing check it exists for.
        """
        parquet = _build_parquet()
        _write_fractional_indexes(parquet)

        with pytest.raises(SeriesChangeRefusedError) as raised:
            warehouse_with_solved_network.write_series(KEY, SeriesChange(parquet), "update series")

        assert "once each" in raised.value.refused[0].reason


def _write_fractional_indexes(parquet: StoredObject) -> None:
    """Three rows indexed 0.5, 1.5 and 2.5, as many as the network has timesteps."""
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem

    rows = [("Generator", "gas", "p_max_pu", index, 1.0) for index in (0.5, 1.5, 2.5)]
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index DOUBLE, value DOUBLE)"
        )
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY (SELECT * FROM held) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")


def _write_gapped_indexes(parquet: StoredObject, *attributes: str) -> None:
    """Three rows for each attribute over the indexes 0, 1 and 3, which index no dense
    series."""
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem

    rows = [
        ("Generator", "gas", attribute, index, 1.0)
        for attribute in attributes or ("p_max_pu",)
        for index in (0, 1, 3)
    ]
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY (SELECT * FROM held) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")


@pytest.fixture(params=[3, DEFAULT_MAX_INLINE_SERIES_LENGTH + 1], ids=["inline", "apart"])
def series_length(request: pytest.FixtureRequest) -> int:
    """Short enough to stay in the document, or long enough to be held apart in parquet."""
    length: int = request.param
    return length


def _build_values(length: int, *head: float) -> tuple[float, ...]:
    return (*head, *(float(index) / 7 for index in range(len(head), length)))


@pytest.fixture()
def warehouse_holding_two_series(
    networks: NetworkWarehouse, projects: ProjectWarehouse, series_length: int
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(series_length)),
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    held = _build_values(series_length, float("nan"), float("inf"), float("-inf"))
    generator.set_parameter(Parameter(attribute="p_max_pu", values=held), capable=CAPABLE)
    generator.set_parameter(
        Parameter(attribute="p_min_pu", values=_build_values(series_length, 0.3)),
        capable=CAPABLE,
    )
    networks.add(network, "create network")
    return networks


def _current_version(networks: NetworkWarehouse) -> VersionInfo:
    return networks.get_record(KEY).version


class TestASeriesChangeComparedWithWhatIsHeld:
    def test_the_values_held_make_no_version_and_are_each_unchanged(
        self, warehouse_holding_two_series: NetworkWarehouse, series_length: int
    ) -> None:
        # Arrange
        networks = warehouse_holding_two_series
        before = _current_version(networks)
        change = _build_series_change(
            {
                GAS_MAX: _build_values(series_length, float("nan"), float("inf"), float("-inf")),
                GAS_MIN: _build_values(series_length, 0.3),
            }
        )

        # Act
        written = networks.write_series(KEY, change, "write series")

        # Assert
        assert (written.created, written.version, written.changed, written.unchanged) == (
            False,
            before,
            frozenset(),
            frozenset({GAS_MAX, GAS_MIN}),
        )
        assert _current_version(networks) == before

    def test_a_value_differing_in_its_last_bit_is_changed(
        self, warehouse_holding_two_series: NetworkWarehouse, series_length: int
    ) -> None:
        # Arrange
        change = _build_series_change(
            {GAS_MIN: _build_values(series_length, float(np.nextafter(0.3, 1.0)))}
        )

        # Act
        written = warehouse_holding_two_series.write_series(KEY, change, "write series")

        # Assert
        assert (written.created, written.changed) == (True, frozenset({GAS_MIN}))

    def test_one_changed_series_of_two_makes_one_version_holding_both(
        self, warehouse_holding_two_series: NetworkWarehouse, series_length: int
    ) -> None:
        # Arrange
        networks = warehouse_holding_two_series
        before = _current_version(networks)
        changed = _build_values(series_length, 0.9)
        change = _build_series_change(
            {
                GAS_MAX: _build_values(series_length, float("nan"), float("inf"), float("-inf")),
                GAS_MIN: changed,
            }
        )

        # Act
        written = networks.write_series(KEY, change, "write series")

        # Assert
        assert (written.created, written.changed, written.unchanged) == (
            True,
            frozenset({GAS_MIN}),
            frozenset({GAS_MAX}),
        )
        assert written.version.parent_version_id in (before.version_id, None)
        network = _read(networks, written.version)
        assert _series_of(network, "p_min_pu") == changed
        carried = _series_of(network, "p_max_pu") or ()
        assert carried[3:] == _build_values(series_length, 0.0, 0.0, 0.0)[3:]

    def test_the_version_copies_in_only_the_changed_series(
        self,
        warehouse_holding_two_series: NetworkWarehouse,
        series_length: int,
        monkeypatch: pytest.MonkeyPatch,
        writes_json_records: bool,
    ) -> None:
        # Arrange
        if not writes_json_records:
            pytest.skip("the database moves only the changed rows, which no read can tell apart")
        copied: list[Any] = []
        original = StoredSeries.write

        def _capture(
            dataset: StoredSeries,
            rows: Any,
            copy_from_update: Any = None,
            copy_from_previous_version: Any = None,
        ) -> None:
            copied.append(copy_from_update.series if copy_from_update else [])
            original(dataset, rows, copy_from_update, copy_from_previous_version)

        monkeypatch.setattr(StoredSeries, "write", _capture)
        change = _build_series_change(
            {
                GAS_MAX: _build_values(series_length, float("nan"), float("inf"), float("-inf")),
                GAS_MIN: _build_values(series_length, 0.9),
            }
        )

        # Act
        warehouse_holding_two_series.write_series(KEY, change, "write series")

        # Assert
        expected = [GAS_MIN] if series_length > DEFAULT_MAX_INLINE_SERIES_LENGTH else []
        assert copied[-1] == expected

    def test_removing_a_series_the_component_does_not_hold_is_unchanged(
        self, warehouse_holding_two_series: NetworkWarehouse
    ) -> None:
        # Arrange
        networks = warehouse_holding_two_series
        before = _current_version(networks)
        change = _build_series_change({}, removed_series=frozenset({GAS_NOM}))

        # Act
        written = networks.write_series(KEY, change, "remove a series")

        # Assert
        assert (written.created, written.version, written.unchanged) == (
            False,
            before,
            frozenset({GAS_NOM}),
        )

    def test_removing_an_output_attribute_is_unchanged(
        self, warehouse_with_solved_network: NetworkWarehouse
    ) -> None:
        # Arrange
        networks = warehouse_with_solved_network
        before = _current_version(networks)
        change = _build_series_change({}, removed_series=frozenset({GAS_P}))

        # Act
        written = networks.write_series(KEY, change, "remove a series")

        # Assert
        assert (written.created, written.version, written.unchanged) == (
            False,
            before,
            frozenset({GAS_P}),
        )


@pytest.mark.usefixtures("needs_attachments")
def test_a_series_change_keeps_the_attachments(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name=KEY.project))
    network = _solved_network()
    network.attachments = {"notes/held.bin": b"\x00\x01\x02"}
    networks.add(network, "create network")

    # Act
    info = _update_with_series(networks, {GAS_MAX: (0.5, 0.6, 0.7)})

    # Assert
    assert dict(_read(networks, info).attachments) == {"notes/held.bin": b"\x00\x01\x02"}
