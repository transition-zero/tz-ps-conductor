"""What every NetworkWarehouse does with the run values a solve hands over."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ConstraintsChange,
    NetworkWarehouse,
    ProjectWarehouse,
    RunValuesNotKeptError,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_models import (
    RUN_VALUES_COLUMNS,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    RunAttempt,
    RunValueGroup,
    RunValueKind,
    RunValueName,
    RunValuesQuery,
    VersionId,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")

ROWS = [
    ("measure", "supply", "Generator", "gas", "north", None, 900.0),
    ("measure", "supply", "Generator", "gas", "north", 0, 500.0),
    ("measure", "supply", "Generator", "gas", "north", 1, 400.0),
    ("measure", "capex", "Generator", "gas", "north", None, 1000.0),
]

NAMES = [
    RunValueName(RunValueKind.MEASURE, "capex"),
    RunValueName(RunValueKind.MEASURE, "supply"),
]


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _solve(
    stored: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    run_values: list[tuple[Any, ...]] | None = ROWS,
    columns: tuple[str, ...] = RUN_VALUES_COLUMNS,
) -> VersionInfo:
    parent = stored.get_record(KEY).version.version_id
    solved = build_solved_handover(
        status=NetworkStatus.SUCCEEDED, run_values=run_values, run_values_columns=columns
    )
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
        "results",
        parent_version_id=parent,
    )


def test_the_warehouse_says_whether_it_keeps_run_values(
    networks: NetworkWarehouse, keeps_run_values: bool
) -> None:
    assert networks.keeps_run_values is keeps_run_values


class TestABackendThatKeepsNone:
    @pytest.fixture(autouse=True)
    def _only_without_run_values(self, keeps_run_values: bool) -> None:
        if keeps_run_values:
            pytest.skip("this backend keeps run values")

    def test_a_read_of_them_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(RunValuesNotKeptError):
            stored.list_run_value_names(KEY)


@pytest.mark.usefixtures("needs_series")
class TestABackendThatKeepsThem:
    @pytest.fixture(autouse=True)
    def _only_with_run_values(self, keeps_run_values: bool) -> None:
        if not keeps_run_values:
            pytest.skip("this backend keeps no run values")

    def test_a_solve_s_version_holds_the_names_it_handed_over(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == NAMES

    def test_the_current_version_is_read_by_default(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        _solve(stored, build_solved_handover)

        assert stored.list_run_value_names(KEY) == NAMES

    def test_a_version_no_solve_wrote_holds_none(self, stored: NetworkWarehouse) -> None:
        assert stored.list_run_value_names(KEY) == []

    def test_a_solve_whose_handover_holds_no_run_values_holds_none(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover, run_values=None)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == []

    @pytest.mark.parametrize(
        "content",
        [
            None,
            ConstraintsChange(()),
            NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        ],
        ids=["no-content", "constraints", "whole-model"],
    )
    def test_an_edit_after_the_solve_holds_none(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        content: ConstraintsChange | NetworkModel | None,
    ) -> None:
        _solve(stored, build_solved_handover)

        stored.update(KEY, content, "an edit", status=NetworkStatus.NOT_RUN)

        assert stored.list_run_value_names(KEY) == []

    def test_an_unknown_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.list_run_value_names(KEY, version_id=VersionId("0" * 40))

    def test_they_follow_the_network_through_a_rename(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        renames_networks: bool,
    ) -> None:
        if not renames_networks:
            pytest.skip("this backend renames no network")
        _solve(stored, build_solved_handover)

        stored.rename(KEY, "renamed")

        assert stored.list_run_value_names(NetworkKey(project="acme", name="renamed")) == NAMES

    def test_they_follow_the_network_through_its_project_s_rename(
        self,
        stored: NetworkWarehouse,
        projects: ProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        _solve(stored, build_solved_handover)

        projects.rename(KEY.project, "acme-renamed")

        assert stored.list_run_value_names(NetworkKey(project="acme-renamed", name=KEY.name)) == (
            NAMES
        )


class TestAVersionHistory:
    @pytest.fixture(autouse=True)
    def _only_with_history(self, keeps_every_version: bool, keeps_run_values: bool) -> None:
        if not (keeps_every_version and keeps_run_values):
            pytest.skip("this backend keeps one version or no run values")

    def test_the_solve_s_version_keeps_them_after_an_edit(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        stored.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == NAMES


MEASURED_ROWS = [
    ("measure", "supply", "Generator", "gas_north", "north", None, 40.0),
    ("measure", "supply", "Generator", "gas_north", "north", 0, 15.0),
    ("measure", "supply", "Generator", "gas_north", "north", 1, 25.0),
    ("measure", "supply", "Generator", "gas_south", "south", None, 6.0),
    ("measure", "supply", "Generator", "gas_south", "south", 0, 2.0),
    ("measure", "supply", "Generator", "gas_south", "south", 1, 4.0),
    ("measure", "supply", "Generator", "wind_north", "north", None, 10.0),
    ("measure", "supply", "Generator", "wind_north", "north", 0, 7.0),
    ("measure", "supply", "Generator", "wind_north", "north", 1, 3.0),
    ("measure", "supply", "Link", "north_south", "north", None, 0.4),
    ("measure", "supply", "Link", "north_south", "north", 0, 0.1),
    ("measure", "supply", "Link", "north_south", "north", 1, 0.3),
    ("measure", "supply", "Link", "north_south", "south", None, 0.6),
    ("measure", "supply", "Link", "north_south", "south", 0, 0.4),
    ("measure", "supply", "Link", "north_south", "south", 1, 0.2),
    ("measure", "capex", "Generator", "gas_north", "north", None, 100.0),
    ("measure", "capex", "Generator", "gas_south", "south", None, 50.0),
]

COLUMNS_WITHOUT_A_BUS = tuple(column for column in RUN_VALUES_COLUMNS if column != "bus")
"""As every solve on main before this column wrote them."""

COLUMNS_WITHOUT_COORDINATES = (
    "kind",
    "name",
    "component_type",
    "component_name",
    "bus",
    "timestep_index",
    "value",
)
"""As every solve wrote them before a row named its label."""

LABELLED_ROWS = [
    ("measure", "supply", "Generator", "gas_north", "north", None, 40.0, "scenario=low"),
    ("measure", "supply", "Generator", "gas_north", "north", 0, 15.0, "scenario=low"),
    ("measure", "supply", "Generator", "gas_north", "north", 1, 25.0, "scenario=low"),
    ("measure", "supply", "Generator", "gas_north", "north", None, 7.0, "scenario=high"),
    ("measure", "supply", "Generator", "gas_north", "north", 0, 3.0, "scenario=high"),
    ("measure", "supply", "Generator", "gas_north", "north", 1, 4.0, "scenario=high"),
    ("measure", "capex", "Generator", "gas_north", "north", None, 100.0, "scenario=low"),
    ("measure", "capex", "Generator", "gas_north", "north", None, 100.0, "scenario=high"),
]

ROWS_WITHOUT_A_BUS = [
    ("measure", "supply", "Generator", "gas_north", None, 40.0),
    ("measure", "supply", "Generator", "gas_south", None, 6.0),
    ("measure", "supply", "Link", "north_south", None, 1.0),
]


SPARSE_CELL_ROWS = [
    ("binding", "cap", "Generator", "gas_north", None, None, 1.0),
    ("binding", "cap", "Generator", "gas_north", None, 1, 1.0),
    ("binding", "cap", "Generator", "gas_south", None, None, 1.0),
    ("binding", "cap", "Generator", "gas_south", None, 0, 1.0),
    ("binding", "cap", "Generator", "gas_south", None, 1, 0.0),
    ("binding", "cap", "Generator", "wind_north", None, None, 1.0),
    ("binding", "cap", "Generator", "wind_north", None, 1, 1.0),
]


def _measured_network() -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.timesteps = ("t0", "t1")
    for name, carrier, bus in (
        ("gas_north", "gas", "north"),
        ("gas_south", "gas", "south"),
        ("wind_north", "wind", "north"),
    ):
        network.add_or_replace(
            ComponentModel.model_validate(
                {"component_type": "Generator", "name": name, "carrier": carrier, "bus": bus}
            )
        )
    network.add_or_replace(
        ComponentModel.model_validate(
            {"component_type": "Link", "name": "north_south", "bus0": "north", "bus1": "south"}
        )
    )
    return network


class _LocatedFramework(Framework):
    def __init__(self, location_key: str) -> None:
        self._location_key = location_key

    @property
    def name(self) -> str:
        return "pypsa"

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return ()

    @property
    def location_key(self) -> str:
        return self._location_key

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel.model_validate(data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.mark.usefixtures("needs_series")
class TestAReadOfTheRunValues:
    @pytest.fixture(autouse=True)
    def _located_at_a_bus(self, clear_registry: None, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(
            "tz_ps_models.framework._frameworks", {"pypsa": _LocatedFramework("bus")}
        )

    @pytest.fixture(autouse=True)
    def _only_with_run_values(self, keeps_run_values: bool) -> None:
        if not keeps_run_values:
            pytest.skip("this backend keeps no run values")

    @pytest.fixture()
    def measured(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> VersionInfo:
        stored.update(KEY, _measured_network(), "the input the solve read")
        return _solve(stored, build_solved_handover, MEASURED_ROWS)

    def test_by_default_each_component_is_a_group(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        table = stored.read_run_values(
            KEY, RunValuesQuery(names=frozenset({"capex"})), version_id=measured.version_id
        )

        assert table.groups == (
            RunValueGroup("capex", ("Generator", "gas_north"), 100.0, None),
            RunValueGroup("capex", ("Generator", "gas_south"), 50.0, None),
        )

    def test_a_group_by_carrier_and_bus_sums_its_components(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        query = RunValuesQuery(
            names=frozenset({"supply"}), group_by=("carrier", "bus"), is_over_time=True
        )

        table = stored.read_run_values(KEY, query, version_id=measured.version_id)

        assert table.groups == (
            RunValueGroup("supply", (None, "north"), 0.4, (0.1, 0.3)),
            RunValueGroup("supply", (None, "south"), 0.6, (0.4, 0.2)),
            RunValueGroup("supply", ("gas", "north"), 40.0, (15.0, 25.0)),
            RunValueGroup("supply", ("gas", "south"), 6.0, (2.0, 4.0)),
            RunValueGroup("supply", ("wind", "north"), 10.0, (7.0, 3.0)),
        )

    def test_a_branch_is_grouped_and_filtered_by_the_bus_of_each_port(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        query = RunValuesQuery(
            names=frozenset({"supply"}),
            filters={"bus": frozenset({"south"})},
            group_by=("component_type", "bus"),
        )

        table = stored.read_run_values(KEY, query, version_id=measured.version_id)

        assert table.groups == (
            RunValueGroup("supply", ("Generator", "south"), 6.0, None),
            RunValueGroup("supply", ("Link", "south"), 0.6, None),
        )

    def test_the_framework_names_the_key_that_reads_a_row_s_location(
        self, stored: NetworkWarehouse, measured: VersionInfo, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        monkeypatch.setattr(
            "tz_ps_models.framework._frameworks", {"pypsa": _LocatedFramework("zone")}
        )

        # Act
        by_zone, by_bus = (
            stored.read_run_values(
                KEY,
                RunValuesQuery(
                    names=frozenset({"supply"}),
                    filters={"component_type": frozenset({"Link"})},
                    group_by=(key,),
                ),
                version_id=measured.version_id,
            ).groups
            for key in ("zone", "bus")
        )

        # Assert
        assert by_zone == (
            RunValueGroup("supply", ("north",), 0.4, None),
            RunValueGroup("supply", ("south",), 0.6, None),
        )
        assert by_bus == (RunValueGroup("supply", (None,), 1.0, None),)

    def test_a_filter_on_the_framework_s_location_key_keeps_the_rows_at_that_place(
        self, stored: NetworkWarehouse, measured: VersionInfo, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        monkeypatch.setattr(
            "tz_ps_models.framework._frameworks", {"pypsa": _LocatedFramework("zone")}
        )

        # Act
        table = stored.read_run_values(
            KEY,
            RunValuesQuery(
                names=frozenset({"supply"}),
                filters={"component_type": frozenset({"Link"}), "zone": frozenset({"south"})},
                group_by=("component",),
            ),
            version_id=measured.version_id,
        )

        # Assert
        assert table.groups == (RunValueGroup("supply", ("north_south",), 0.6, None),)

    def test_a_branch_s_ports_sum_to_its_own_total(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        query = RunValuesQuery(
            names=frozenset({"supply"}),
            filters={"component_type": frozenset({"Link"})},
            is_over_time=True,
        )

        table = stored.read_run_values(KEY, query, version_id=measured.version_id)

        assert table.groups == (RunValueGroup("supply", ("Link", "north_south"), 1.0, (0.5, 0.5)),)

    def test_a_file_written_without_a_bus_column_reads_each_component_s_own_bus(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        stored.update(KEY, _measured_network(), "the input the solve read")
        solved = _solve(stored, build_solved_handover, ROWS_WITHOUT_A_BUS, COLUMNS_WITHOUT_A_BUS)
        query = RunValuesQuery(names=frozenset({"supply"}), group_by=("bus",))

        # Act
        table = stored.read_run_values(KEY, query, version_id=solved.version_id)

        # Assert
        assert table.groups == (
            RunValueGroup("supply", (None,), 1.0, None),
            RunValueGroup("supply", ("north",), 40.0, None),
            RunValueGroup("supply", ("south",), 6.0, None),
        )

    def test_a_file_written_without_a_coordinates_column_reads_as_it_did(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        stored.update(KEY, _measured_network(), "the input the solve read")
        solved = _solve(stored, build_solved_handover, MEASURED_ROWS, COLUMNS_WITHOUT_COORDINATES)
        query = RunValuesQuery(names=frozenset({"capex"}))

        # Act
        table = stored.read_run_values(KEY, query, version_id=solved.version_id)

        # Assert
        assert table.groups == (
            RunValueGroup("capex", ("Generator", "gas_north"), 100.0, None),
            RunValueGroup("capex", ("Generator", "gas_south"), 50.0, None),
        )

    @pytest.mark.parametrize(
        ("key", "supply"), [("low", (40.0, (15.0, 25.0))), ("high", (7.0, (3.0, 4.0)))]
    )
    def test_a_read_that_names_a_label_keeps_the_rows_of_that_label(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        key: str,
        supply: tuple[float, tuple[float, ...]],
    ) -> None:
        # Arrange
        stored.update(KEY, _measured_network(), "the input the solve read")
        solved = _solve(stored, build_solved_handover, LABELLED_ROWS)
        query = RunValuesQuery(group_by=(), is_over_time=True, coordinates={"scenario": key})

        # Act
        table = stored.read_run_values(KEY, query, version_id=solved.version_id)

        # Assert
        assert table.groups == (
            RunValueGroup("capex", (), 100.0, None),
            RunValueGroup("supply", (), *supply),
        )

    @pytest.mark.parametrize("coordinates", [{}, {"scenario": "medium"}, {"period": "low"}])
    def test_a_read_that_names_no_label_the_rows_hold_adds_no_label_s_rows(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        coordinates: dict[str, str],
    ) -> None:
        # Arrange
        stored.update(KEY, _measured_network(), "the input the solve read")
        solved = _solve(stored, build_solved_handover, LABELLED_ROWS)
        query = RunValuesQuery(group_by=(), coordinates=coordinates)

        # Act
        table = stored.read_run_values(KEY, query, version_id=solved.version_id)

        # Assert
        assert table.groups == ()

    def test_a_read_that_names_a_label_reads_no_row_that_names_none(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        query = RunValuesQuery(group_by=(), coordinates={"scenario": "low"})

        table = stored.read_run_values(KEY, query, version_id=measured.version_id)

        assert table.groups == ()

    def test_a_filter_keeps_the_components_holding_one_of_its_values(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        query = RunValuesQuery(
            names=frozenset({"supply"}),
            filters={"carrier": frozenset({"gas"}), "bus": frozenset({"north", "south"})},
            group_by=("carrier",),
        )

        table = stored.read_run_values(KEY, query, version_id=measured.version_id)

        assert table.groups == (RunValueGroup("supply", ("gas",), 46.0, None),)

    def test_it_answers_the_framework_and_the_time_axis(
        self, stored: NetworkWarehouse, measured: VersionInfo
    ) -> None:
        table = stored.read_run_values(KEY, RunValuesQuery(), version_id=measured.version_id)

        assert (table.framework_name, table.timesteps) == ("pypsa", ("t0", "t1"))

    def test_a_version_holding_none_answers_no_groups(self, stored: NetworkWarehouse) -> None:
        assert stored.read_run_values(KEY, RunValuesQuery()).groups == ()

    @pytest.fixture()
    def sparse(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> VersionInfo:
        stored.update(KEY, _measured_network(), "the input the solve read")
        return _solve(stored, build_solved_handover, SPARSE_CELL_ROWS)

    def test_a_timestep_a_component_holds_no_row_for_is_a_gap_in_its_place(
        self, stored: NetworkWarehouse, sparse: VersionInfo
    ) -> None:
        query = RunValuesQuery(kind=RunValueKind.BINDING, is_over_time=True)

        table = stored.read_run_values(KEY, query, version_id=sparse.version_id)

        assert table.groups == (
            RunValueGroup("cap", ("Generator", "gas_north"), 1.0, (None, 1.0)),
            RunValueGroup("cap", ("Generator", "gas_south"), 1.0, (1.0, 0.0)),
            RunValueGroup("cap", ("Generator", "wind_north"), 1.0, (None, 1.0)),
        )

    def test_a_group_sums_the_rows_its_components_hold_at_each_timestep(
        self, stored: NetworkWarehouse, sparse: VersionInfo
    ) -> None:
        query = RunValuesQuery(kind=RunValueKind.BINDING, group_by=("bus",), is_over_time=True)

        table = stored.read_run_values(KEY, query, version_id=sparse.version_id)

        assert table.groups == (
            RunValueGroup("cap", ("north",), 2.0, (None, 2.0)),
            RunValueGroup("cap", ("south",), 1.0, (1.0, 0.0)),
        )


class TestAReadWhereNoneAreKept:
    @pytest.fixture(autouse=True)
    def _only_without_run_values(self, keeps_run_values: bool) -> None:
        if keeps_run_values:
            pytest.skip("this backend keeps run values")

    def test_it_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(RunValuesNotKeptError):
            stored.read_run_values(KEY, RunValuesQuery())
