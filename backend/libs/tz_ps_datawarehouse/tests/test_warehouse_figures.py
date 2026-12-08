"""Each write stores the figures its framework provides, against each adapter (#2801).

These tests declare figures of their own over PyPSA's component types, so they hold the
hook's behaviour rather than the registry this repository happens to ship.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import duckdb
import numpy as np
import pytest
from tz_ps_datawarehouse import (
    AggregateCells,
    ComponentsChange,
    DerivedValuesChange,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    PutComponent,
    SeriesChange,
    SnapshotWeightingsChange,
    SolveResult,
    TimestepsChange,
    VersionNotFoundError,
    figure_metadata,
)
from tz_ps_datawarehouse.expression_cells import ReadCells
from tz_ps_expressions import (
    FigureRow,
    StoredFigure,
    build_figure_key,
    version_values,
)
from tz_ps_models import (
    Aggregate,
    ComponentKey,
    ComponentModel,
    Figure,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ProjectModel,
    RunAttempt,
    SeriesIdentity,
    ValueKind,
    VersionId,
)
from tz_ps_ports import StoredObject

# Registers the framework the components and the expressions below need.
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

CAPACITY = Figure(
    name="capacity",
    expression="sum(Generator.p_nom)",
    unit="MW",
    is_result_figure=False,
)
DISPATCH = Figure(
    name="dispatch",
    expression="sum(Generator.p)",
    unit="MWh",
    is_result_figure=True,
)
AVAILABILITY = Figure(
    name="availability",
    expression="sum(Generator.p_max_pu)",
    unit="p.u.",
    is_result_figure=False,
)
BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)

SUPPLIED = Figure(
    name="supplied",
    expression="sum(supply(Generator))",
    unit="MWh",
    is_result_figure=True,
)

DECLARED = (CAPACITY, DISPATCH, AVAILABILITY)


@pytest.fixture(autouse=True)
def declare(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """What the framework declares while a test runs, the three above by default. A
    figure is declared on the framework, so the patch goes on the class every lookup
    reads."""

    def declare(*held: Figure) -> None:
        monkeypatch.setattr(PyPSAFramework, "figures", property(lambda _: tuple(held)))

    declare(*DECLARED)
    return declare


def _build_network(*, count: int, is_solved: bool, capacity: float = 50.0) -> NetworkModel:
    """One generator, with an input series, a constant and a solve's output series."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    network.add_or_replace(ComponentModel(name="b0", component_type="Bus"))
    network.add_or_replace(ComponentModel(name="gas", component_type="Carrier"))
    generator = _build_generator()
    network.add_or_replace(generator)
    generator.set_parameter(
        # Not PyPSA's default of 1, so a figure over it answers another number when the
        # write reads no series and the engine falls back to that default.
        Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(count))),
        check_capability=False,
    )
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(capacity,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    if is_solved:
        generator.set_parameter(
            Parameter(attribute="p", values=tuple(2.0 for _ in range(count))),
            check_capability=False,
        )
        network.status = NetworkStatus.SUCCEEDED
    return network


@pytest.fixture(params=[3, 600], ids=["inline", "parquet"])
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture()
def warehouse(
    networks: NetworkWarehouse, projects: ProjectWarehouse, count: int
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(count=count, is_solved=True), "create network")
    return networks


def _read_figures(warehouse: NetworkWarehouse) -> dict[str, Any]:
    """Each stored figure of the current version, by its name, as a reader sees it."""
    metadata = warehouse.get_record(KEY).metadata
    return {
        key.removeprefix("figure:"): json.loads(str(value))
        for key, value in metadata.items()
        if key.startswith("figure:")
    }


def _read_metadata_keys(warehouse: NetworkWarehouse) -> list[str]:
    return sorted(warehouse.get_record(KEY).metadata)


@pytest.mark.usefixtures("needs_series")
class TestTheWriteThatStoresAFigure:
    def test_a_whole_network_stores_each_figure_the_framework_provides(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Act
        stored = _read_figures(warehouse)

        # Assert
        assert sorted(stored) == ["availability", "capacity", "dispatch"]
        assert stored["capacity"]["value"] == 50.0
        assert stored["dispatch"]["value"] == 2.0 * count
        assert stored["availability"]["value"] == 0.5 * count

    def test_a_figure_that_adds_two_sums_stores_their_total(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, declare: Callable[..., None]
    ) -> None:
        """Each sum reduces every axis, so the arithmetic over them is one number too."""
        # Arrange
        declare(
            Figure(
                name="doubled",
                expression="sum(Generator.p_nom) + sum(Generator.p_nom)",
                unit="MW",
                is_result_figure=False,
            )
        )
        projects.create(ProjectModel(name="other"))
        network = _build_network(count=1, is_solved=False)

        # Act
        networks.add(network.model_copy(update={"project_name": "other"}), "two sums")

        # Assert
        stored = json.loads(
            str(networks.get_record(NetworkKey("other", KEY.name)).metadata["figure:doubled"])
        )
        assert stored["value"] == 100.0

    def test_a_figure_that_adds_a_missing_objective_stores_no_value(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, declare: Callable[..., None]
    ) -> None:
        """An unsolved network holds no objective, so the sum has no cell to add it to."""
        # Arrange
        declare(
            Figure(
                name="priced",
                expression="sum(Generator.p_nom) + objective()",
                unit="MW",
                is_result_figure=False,
            )
        )
        projects.create(ProjectModel(name="other"))
        network = _build_network(count=1, is_solved=False)

        # Act
        networks.add(network.model_copy(update={"project_name": "other"}), "no objective")

        # Assert
        stored = json.loads(
            str(networks.get_record(NetworkKey("other", KEY.name)).metadata["figure:priced"])
        )
        assert stored["value"] is None

    def test_a_figure_carries_the_hash_of_the_expression_it_was_worked_out_from(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Act
        stored = _read_figures(warehouse)

        # Assert
        assert stored["capacity"]["hash"] == CAPACITY.hash_definition()
        assert stored["dispatch"]["hash"] == DISPATCH.hash_definition()

    def test_the_held_cell_count_is_the_grid_the_reduction_read(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        """One generator by every timestep for the series, and one cell for the constant,
        so an empty sum can be told from a true zero."""
        # Act
        stored = _read_figures(warehouse)

        # Assert
        assert stored["dispatch"]["held_cells"] == count
        assert stored["capacity"]["held_cells"] == 1

    def test_an_empty_sum_stores_no_held_cell_and_a_true_zero_stores_one(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name="other"))
        empty = NetworkModel(
            project_name="other", name="empty", framework_name=FRAMEWORK, timesteps=("t0",)
        )
        empty.add_or_replace(ComponentModel(name="b0", component_type="Bus"))
        networks.add(empty, "a network with no generator")
        zero = _build_network(count=1, is_solved=False, capacity=0.0)
        networks.add(zero.model_copy(update={"project_name": "other", "name": "zero"}), "zero")

        # Act
        held_of_empty = json.loads(
            str(networks.get_record(NetworkKey("other", "empty")).metadata["figure:capacity"])
        )
        held_of_zero = json.loads(
            str(networks.get_record(NetworkKey("other", "zero")).metadata["figure:capacity"])
        )

        # Assert
        assert (held_of_empty["value"], held_of_empty["held_cells"]) == (0.0, 0)
        assert (held_of_zero["value"], held_of_zero["held_cells"]) == (0.0, 1)

    def test_a_new_network_s_own_figure_metadata_is_worked_out_again(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        """A caller that copies a network it read still holds the figures of the version
        it read. The write works each one out from the document it stores, so the
        caller's number never reaches storage."""
        # Arrange
        projects.create(ProjectModel(name="other"))
        copied = _build_network(count=1, is_solved=False, capacity=7.0).model_copy(
            update={"project_name": "other", "name": "copied", "metadata": _build_stale_capacity()}
        )

        # Act
        networks.add(copied, "a network a caller copied")

        # Assert
        held = json.loads(
            str(networks.get_record(NetworkKey("other", "copied")).metadata["figure:capacity"])
        )
        assert held["value"] == 7.0

    def test_a_saved_network_s_own_figure_metadata_is_worked_out_again(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        """A caller reads a version, edits it and saves the whole network back, so its
        metadata still carries the figures the read answered."""
        # Arrange
        network = _build_network(count=count, is_solved=True, capacity=80.0).model_copy(
            update={"metadata": _build_stale_capacity()}
        )

        # Act
        warehouse.update(KEY, network, "save the whole network back")

        # Assert
        assert _read_figures(warehouse)["capacity"]["value"] == 80.0

    def test_an_edit_moves_the_figure_it_changes(self, warehouse: NetworkWarehouse) -> None:
        # Act
        warehouse.update(KEY, _build_capacity_change(80.0), "raise the capacity")

        # Assert
        assert _read_figures(warehouse)["capacity"]["value"] == 80.0

    def test_an_edit_that_drops_the_results_drops_every_result_figure(
        self, warehouse: NetworkWarehouse
    ) -> None:
        """A version never reports the solve before it as its own."""
        # Act
        warehouse.update(KEY, _build_capacity_change(80.0), "raise the capacity")

        # Assert
        assert warehouse.get_record(KEY).version.status is NetworkStatus.NOT_RUN
        assert sorted(_read_figures(warehouse)) == ["availability", "capacity"]

    def test_a_derived_values_change_keeps_the_result_figure_its_parent_held(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        """It keeps the parent's results and its partitions, so it keeps its figures."""
        # Act
        warehouse.update(KEY, DerivedValuesChange(()), "no derived values")

        # Assert
        assert _read_figures(warehouse)["dispatch"]["value"] == 2.0 * count

    def test_a_snapshot_weightings_change_leaves_a_figure_over_a_kept_series(
        self, warehouse: NetworkWarehouse
    ) -> None:
        """No write reads the series its version keeps in place, so a figure over one is
        left for the filling job. The fixture's series is not the framework default, so a
        write that answered from that default would store a number here."""
        # Act
        warehouse.update(KEY, SnapshotWeightingsChange({"generators": (2.0,)}), "weightings")

        # Assert
        stored = _read_figures(warehouse)
        assert stored["capacity"]["value"] == 50.0
        assert stored["availability"]["value"] is None

    def test_a_figure_above_the_cell_limit_stores_no_value_and_the_write_succeeds(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch, count: int
    ) -> None:
        # Arrange
        monkeypatch.setattr(figure_metadata, "MAX_EXPRESSION_CELLS", 0)

        # Act
        info = warehouse.update(KEY, _build_capacity_change(80.0), "an edit over the limit")

        # Assert
        assert info.status is NetworkStatus.NOT_RUN
        stored = _read_figures(warehouse)
        assert stored["capacity"] == {
            "value": None,
            "held_cells": 0,
            "hash": CAPACITY.hash_definition(),
            "rows": None,
        }

    def test_a_figure_the_engine_refuses_stores_no_value_and_the_write_succeeds(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(
            *DECLARED,
            Figure(
                name="refused",
                expression="sum(Generator.p_nom / Generator.p_max_pu)",
                unit="MW",
                is_result_figure=False,
            ),
        )
        projects.create(ProjectModel(name="other"))
        network = _build_network(count=1, is_solved=False)
        generator = network.list_components("Generator")[0]
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=(0.0,)), check_capability=False
        )

        # Act
        networks.add(network.model_copy(update={"project_name": "other"}), "divides by zero")

        # Assert
        stored = json.loads(
            str(networks.get_record(NetworkKey("other", KEY.name)).metadata["figure:refused"])
        )
        assert stored["value"] is None

    def test_a_grouped_figure_stores_one_row_for_each_key_value(
        self, warehouse: NetworkWarehouse, declare: Callable[..., None]
    ) -> None:
        """Its own expression reduces nothing, and its `aggregate` reduces each group."""
        # Arrange
        declare(*DECLARED, BY_CARRIER)

        # Act
        warehouse.update(KEY, _build_capacity_change(80.0), "an edit")

        # Assert
        stored = _read_figures(warehouse)[BY_CARRIER.name]
        assert stored["value"] == 80.0
        assert stored["rows"] == [{"key": "gas", "value": 80.0}]
        assert "other_rows" not in stored

    def test_a_solved_write_with_no_run_values_leaves_a_figure_over_a_measure(
        self,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        declare: Callable[..., None],
        count: int,
    ) -> None:
        """A write that holds no run values reads no measure, so the figure is left for the
        filling job (decision 24). An empty measure table would otherwise sum to a held
        zero and store it under the current hash, which the filling job never revisits."""
        # Arrange
        declare(*DECLARED, SUPPLIED)
        projects.create(ProjectModel(name=KEY.project))

        # Act
        networks.add(_build_network(count=count, is_solved=True), "create network")

        # Assert
        stored = _read_figures(networks)["supplied"]
        assert stored["value"] is None
        assert stored["held_cells"] == 0

    def test_a_figure_that_answers_infinity_stores_no_value_and_the_write_succeeds(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """JSON holds no infinity, and the encode runs outside the refusal, so an unguarded
        non-finite answer would fail the whole version write."""
        # Arrange
        monkeypatch.setattr(figure_metadata, "build_held_aggregate_reader", _answer_infinity)

        # Act
        info = warehouse.update(KEY, _build_capacity_change(80.0), "an edit")

        # Assert
        assert info.status is NetworkStatus.NOT_RUN
        assert _read_figures(warehouse)["capacity"] == {
            "value": None,
            "held_cells": 0,
            "hash": CAPACITY.hash_definition(),
            "rows": None,
        }

    def test_a_read_that_fails_leaves_the_figure_for_the_filling_job(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A full disk or a lost connection reads a value no engine refused, so the figure
        must be read again once storage recovers."""
        # Arrange
        monkeypatch.setattr(figure_metadata, "build_held_aggregate_reader", _fail_the_read)

        # Act
        warehouse.update(KEY, _build_capacity_change(80.0), "an edit")

        # Assert
        stored = _read_figures(warehouse)["capacity"]
        assert (stored["value"], stored["fillable"]) == (None, True)

    def test_a_figure_the_engine_refuses_is_not_left_for_the_filling_job(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The same refusal answers on every later pass, so the filling job must not read
        the figure again."""
        # Arrange
        monkeypatch.setattr(figure_metadata, "build_held_aggregate_reader", _refuse_the_figure)

        # Act
        warehouse.update(KEY, _build_capacity_change(80.0), "an edit")

        # Assert
        assert "fillable" not in _read_figures(warehouse)["capacity"]

    def test_a_document_the_parse_refuses_still_saves_the_version(
        self, warehouse: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The warehouse stores a component the framework's own model refuses, such as a
        Load with no bus, so this parse raises for a document the write accepts. An
        unguarded refusal fails the whole version write, which is what this holds. What
        the version then holds for each figure is the next suite's subject."""
        # Arrange
        monkeypatch.setattr(version_values, "parse_network_without_series", _refuse_to_parse)

        # Act
        info = warehouse.update(KEY, _build_capacity_change(80.0), "an edit")

        # Assert
        assert info.status is NetworkStatus.NOT_RUN
        assert _read_capacity(warehouse) == 80.0

    def test_a_run_publish_reads_the_series_and_the_measure_its_handover_carries(
        self,
        warehouse: NetworkWarehouse,
        declare: Callable[..., None],
        build_solved_handover: Callable[..., Any],
        keeps_run_values: bool,
        reads_a_series_at_a_write: bool,
        record_run: Callable[[str], None],
        count: int,
    ) -> None:
        """A solver names none of the series it wrote in its topology document, so the hook
        has to ask the incoming parquet for its own identities. The measure comes from the
        handover's run values, which is the one path that fills a figure from a run."""
        # Arrange
        declare(*DECLARED, SUPPLIED)
        record_run("run-1")
        parent = warehouse.get_record(KEY).version.version_id
        supplied: list[tuple[Any, ...]] = [
            ("measure", "supply", "Generator", "gas", None, None, 900.0)
        ]
        supplied += [
            ("measure", "supply", "Generator", "gas", None, index, 900.0 / count)
            for index in range(count)
        ]
        solved = build_solved_handover(
            status=NetworkStatus.SUCCEEDED,
            series={"p": tuple(4.0 for _ in range(count))},
            timesteps=tuple(f"t{index}" for index in range(count)),
            run_values=supplied,
            computed_measures=("supply",),
        )

        # Act
        warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
            "results",
            parent_version_id=parent,
        )

        # Assert
        stored = _read_figures(warehouse)
        assert stored["dispatch"]["value"] == (4.0 * count if reads_a_series_at_a_write else None)
        assert stored["supplied"]["value"] == (pytest.approx(900.0) if keeps_run_values else None)

    def test_a_run_whose_values_computed_no_measure_leaves_the_figure_over_it(
        self,
        warehouse: NetworkWarehouse,
        declare: Callable[..., None],
        build_solved_handover: Callable[..., Any],
        record_run: Callable[[str], None],
        count: int,
    ) -> None:
        """A run values file exists and records that it computed another measure, so the
        one this figure names read nothing. Summing no cells would store a held zero under
        the current hash, which no later pass revisits (decision 24)."""
        # Arrange
        declare(*DECLARED, SUPPLIED)
        record_run("run-1")
        parent = warehouse.get_record(KEY).version.version_id
        solved = build_solved_handover(
            status=NetworkStatus.SUCCEEDED,
            timesteps=tuple(f"t{index}" for index in range(count)),
            run_values=[("measure", "revenue", "Generator", "gas", None, None, 70.0)],
            computed_measures=("revenue",),
        )

        # Act
        warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
            "results",
            parent_version_id=parent,
        )

        # Assert
        assert _read_figures(warehouse)["supplied"]["value"] is None

    def test_a_timestep_slice_reads_the_kept_values_of_the_parent_s_series(
        self, warehouse: NetworkWarehouse, count: int, reads_a_series_at_a_write: bool
    ) -> None:
        """The parent's parquet holds every timestep, and the version keeps some of them.
        The values rise with the timestep, so a read of the whole series, or of the wrong
        indexes, answers another number."""
        # Arrange
        rising = _build_series_change(
            {
                SeriesIdentity("Generator", "gas", "p_max_pu"): tuple(
                    float(index) for index in range(count)
                )
            }
        )
        warehouse.write_series(KEY, rising, "a series that rises with the timestep")
        kept = (0, count - 1)

        # Act
        warehouse.update(KEY, TimestepsChange(kept), "keep the first and the last")

        # Assert
        stored = _read_figures(warehouse)["availability"]
        assert stored["value"] == (float(count - 1) if reads_a_series_at_a_write else None)

    def test_a_series_write_moves_a_figure_that_reads_that_series(
        self, warehouse: NetworkWarehouse, count: int, reads_a_series_at_a_write: bool
    ) -> None:
        """A backend whose write cannot read the series it stores leaves the figure for
        the filling job, rather than storing a number read from the parent."""
        # Arrange
        raised = _build_series_change(
            {SeriesIdentity("Generator", "gas", "p_max_pu"): tuple(2.0 for _ in range(count))}
        )

        # Act
        warehouse.write_series(KEY, raised, "raise the availability")

        # Assert
        stored = _read_figures(warehouse)["availability"]
        assert stored["value"] == (2.0 * count if reads_a_series_at_a_write else None)


def _read_capacity(warehouse: NetworkWarehouse) -> float:
    """The generator's stored capacity, so a write that answered without saving is caught."""
    held = warehouse.get_version(KEY).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    values = {parameter.attribute: parameter.values for parameter in held.parameters}
    return float(values["p_nom"][0])


def _refuse_to_parse(document: Any) -> Any:
    raise ValueError("this document names a component the framework's model refuses")


def _answer_infinity(values: Any, limits: Any) -> ReadCells:
    """One held cell holding infinity, as a figure over an unbounded value answers."""
    return lambda plan: AggregateCells(
        None, None, np.array([float("inf")]), np.array([True]), np.array([1]), None
    )


def _fail_the_read(values: Any, limits: Any) -> ReadCells:
    """What a read that could answer on another pass raises."""

    def read(plan: Any) -> AggregateCells:
        raise duckdb.IOException("the disk is full")

    return read


def _refuse_the_figure(values: Any, limits: Any) -> ReadCells:
    """What a figure no write can answer raises."""

    def read(plan: Any) -> AggregateCells:
        raise ValueError("this figure names a value the source does not hold")

    return read


def _build_capacity_change(capacity: float) -> ComponentsChange:
    """The generator with a new capacity, keeping the series the parent holds for it: a
    put component may hold no series of its own."""
    generator = _build_generator()
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(capacity,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    return ComponentsChange(
        put_components=(
            PutComponent(generator, frozenset({SeriesIdentity("Generator", "gas", "p_max_pu")})),
        )
    )


@pytest.mark.usefixtures("needs_series")
class TestTheFiguresAFillingJobWrites:
    """``write_figures`` is how a figure a write could not work out gains its value: the
    version keeps its id and everything else it holds."""

    def test_a_written_figure_reaches_every_read_of_that_version(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        version = warehouse.get_record(KEY).version.version_id
        filled = StoredFigure(42.0, 7, CAPACITY.hash_definition()).serialize()

        # Act
        warehouse.write_figures(KEY, {build_figure_key("capacity"): filled}, version_id=version)

        # Assert
        assert _read_figures(warehouse)["capacity"] == {
            "value": 42.0,
            "held_cells": 7,
            "hash": CAPACITY.hash_definition(),
            "rows": None,
        }
        assert (
            warehouse.get_version(KEY, version_id=version).network.metadata[
                build_figure_key("capacity")
            ]
            == filled
        )

    def test_it_keeps_the_version_and_its_other_figures(
        self, warehouse: NetworkWarehouse, count: int
    ) -> None:
        # Arrange
        before = warehouse.get_record(KEY).version

        # Act
        warehouse.write_figures(
            KEY,
            {build_figure_key("capacity"): StoredFigure(42.0, 7, "other").serialize()},
            version_id=before.version_id,
        )

        # Assert
        after = warehouse.get_record(KEY).version
        assert (after.version_id, after.version_number) == (
            before.version_id,
            before.version_number,
        )
        assert _read_figures(warehouse)["dispatch"]["value"] == 2.0 * count

    def test_a_second_write_replaces_what_the_first_stored(
        self, warehouse: NetworkWarehouse
    ) -> None:
        # Arrange
        version = warehouse.get_record(KEY).version.version_id
        key = build_figure_key("capacity")

        # Act
        warehouse.write_figures(
            KEY, {key: StoredFigure(1.0, 1, "a").serialize()}, version_id=version
        )
        warehouse.write_figures(
            KEY, {key: StoredFigure(2.0, 2, "b").serialize()}, version_id=version
        )

        # Assert
        assert _read_figures(warehouse)["capacity"]["value"] == 2.0

    def test_a_version_the_network_does_not_hold_is_refused(
        self, warehouse: NetworkWarehouse
    ) -> None:
        with pytest.raises(VersionNotFoundError):
            warehouse.write_figures(
                KEY,
                {build_figure_key("capacity"): StoredFigure(1.0, 1, "a").serialize()},
                version_id=VersionId("0" * 32),
            )

    def test_a_network_no_project_holds_is_refused(self, warehouse: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.write_figures(
                NetworkKey(project=KEY.project, name="nonesuch"),
                {build_figure_key("capacity"): StoredFigure(1.0, 1, "a").serialize()},
                version_id=VersionId.LATEST,
            )


def _build_generator() -> ComponentModel:
    """A PyPSA generator needs its bus, which `ComponentModel` takes as an extra field."""
    body: dict[str, Any] = {
        "name": "gas",
        "component_type": "Generator",
        "bus": "b0",
        "carrier": "gas",
    }
    return ComponentModel(**body)


def _build_series_change(series: dict[SeriesIdentity, tuple[float, ...]]) -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, series)
    return SeriesChange(parquet)


def _build_stale_capacity() -> dict[str, str]:
    """Metadata holding a capacity figure under the hash the framework declares, with a
    number no network here answers, as a caller's stale copy carries."""
    return {
        build_figure_key("capacity"): StoredFigure(99.0, 1, CAPACITY.hash_definition()).serialize()
    }


MARKED_BY_CARRIER = StoredFigure(
    999.0, 1, BY_CARRIER.hash_definition(), (FigureRow("gas", 999.0),)
).serialize()
"""The grouped figure under a number no write over this network works out, so only a
version that carries its parent's answer holds it."""


class TestTheFigureAComponentsChangeKeeps:
    """A change that cannot have moved a figure stores its parent's answer, so the write
    neither works that figure out again nor parses the document to do it (#3196)."""

    @pytest.fixture()
    def grouped(
        self,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        declare: Callable[..., None],
        count: int,
    ) -> NetworkWarehouse:
        declare(BY_CARRIER)
        projects.create(ProjectModel(name=KEY.project))
        networks.add(_build_network(count=count, is_solved=True), "create network")
        networks.write_figures(
            KEY,
            {build_figure_key(BY_CARRIER.name): MARKED_BY_CARRIER},
            version_id=networks.get_record(KEY).version.version_id,
        )
        return networks

    def test_a_change_to_a_type_the_figure_does_not_read_keeps_the_answer(
        self, grouped: NetworkWarehouse
    ) -> None:
        # Arrange
        body: dict[str, Any] = {"name": "b0", "component_type": "Bus", "v_nom": 132.0}
        change = ComponentsChange(put_components=(PutComponent(ComponentModel(**body)),))

        # Act
        grouped.update(KEY, change, "another voltage on the bus")

        # Assert
        assert _read_figures(grouped)[BY_CARRIER.name]["value"] == 999.0

    def test_a_change_to_the_value_the_figure_reads_works_it_out_again(
        self, grouped: NetworkWarehouse
    ) -> None:
        # Act
        grouped.update(KEY, _build_capacity_change(80.0), "raise the capacity")

        # Assert
        assert _read_figures(grouped)[BY_CARRIER.name]["value"] == 80.0

    def test_a_write_that_also_writes_series_works_the_figure_out_again(
        self, grouped: NetworkWarehouse, count: int
    ) -> None:
        """The types of its components change do not bound such a write, because it writes
        values that change is silent about."""
        # Arrange
        body: dict[str, Any] = {"name": "b1", "component_type": "Bus", "v_nom": 110.0}
        series = _build_series_change(
            {SeriesIdentity("Generator", "gas", "p_max_pu"): tuple(0.25 for _ in range(count))}
        )

        # Act
        grouped.write_series(
            KEY,
            series,
            "another profile and another bus",
            components_change=ComponentsChange(
                put_components=(PutComponent(ComponentModel(**body)),)
            ),
        )

        # Assert
        assert _read_figures(grouped)[BY_CARRIER.name]["value"] == 50.0
