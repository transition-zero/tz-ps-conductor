"""The figures filling job, over the warehouse the test config names (#2801)."""

from __future__ import annotations

import json
from collections.abc import Callable

import pytest
from tz_ps_expressions import build_figure_key
from tz_ps_models import Aggregate, Figure, NetworkKey, Parameter, ValueKind
from tz_ps_ports import UnknownScheduledJobError

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework

from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.figures_backfill import FIGURES_JOB, FiguresBackfill
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

CAPACITY = Figure(
    name="capacity",
    expression="sum(Generator.p_nom)",
    unit="MW",
    is_result_figure=False,
)
REFUSED = Figure(
    name="refused",
    expression="sum(Generator.p_nom / Generator.efficiency)",
    unit="MW",
    is_result_figure=False,
)
DISPATCHED = Figure(
    name="dispatched",
    expression="sum(Generator.p)",
    unit="MWh",
    is_result_figure=True,
)
SUPPLIED = Figure(
    name="supplied",
    expression="sum(supply(Generator))",
    unit="MWh",
    is_result_figure=False,
)


@pytest.fixture()
def declare(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """What the framework declares while a test runs. A figure is declared on the
    framework, so the patch goes on the class every lookup reads."""

    def declare(*held: Figure) -> None:
        monkeypatch.setattr(PyPSAFramework, "figures", property(lambda _: tuple(held)))

    return declare


BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)


@pytest.fixture()
def saved_network(isolated_home: object) -> Project:
    project = Project.create(KEY.project)
    network = Network(name=KEY.name, framework=FRAMEWORK)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Generator", "gas", bus="b0", p_nom=70.0, efficiency=0.5)
    project.save_network(network, title="v1")
    return project


def _build_backfill() -> FiguresBackfill:
    return FiguresBackfill(get_warehouse(), get_series_staging_space())


def _read_figure(name: str) -> dict[str, object] | None:
    held = get_warehouse().networks.get_record(KEY).metadata.get(build_figure_key(name))
    return None if held is None else dict(json.loads(str(held)))


@pytest.mark.usefixtures("saved_network")
class TestTheFiguresFillingJob:
    def test_it_fills_a_version_stored_before_the_figure_was_declared(
        self, declare: Callable[..., None]
    ) -> None:
        """The save above ran with no figure declared, so the version holds none."""
        # Arrange
        assert _read_figure("capacity") is None
        declare(CAPACITY)
        backfill = _build_backfill()

        # Act
        written = backfill.write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert (written.figure_count, written.failure) == (1, None)
        assert _read_figure("capacity") == {
            "value": 70.0,
            "held_cells": 1,
            "hash": CAPACITY.hash_definition(),
            "rows": None,
        }

    def test_a_result_figure_leaves_an_unsolved_version_alone(
        self, declare: Callable[..., None]
    ) -> None:
        """The job stores nothing for a result figure of a version with no solve, so
        listing it would read every version of the network again on every pass."""
        # Arrange
        declare(CAPACITY, DISPATCHED)
        backfill = _build_backfill()

        # Act
        written = backfill.write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert (written.figure_count, written.failure) == (1, None)
        assert _read_figure("dispatched") is None
        assert backfill.find_next_network_missing_figures() is None

    def test_a_figure_over_a_measure_the_version_holds_none_of_is_not_a_zero(
        self, declare: Callable[..., None]
    ) -> None:
        """The version holds no run values, so the measure reads nothing. Summing no cells
        would answer a held zero, and storing it would say the network supplies nothing."""
        # Arrange
        declare(SUPPLIED)

        # Act
        written = _build_backfill().write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert written.failure is None
        assert _read_figure("supplied") == {
            "value": None,
            "held_cells": 0,
            "hash": SUPPLIED.hash_definition(),
            "rows": None,
        }

    def test_it_fills_a_grouped_figure_with_its_rows(self, declare: Callable[..., None]) -> None:
        """The overview tells a user a job is filling its capacity figures, and those are
        grouped, so the job must fill one. The saved generator names no carrier, so its row
        takes the null key that decision 28 keeps apart from a carrier named ""."""
        # Arrange
        declare(BY_CARRIER)

        # Act
        written = _build_backfill().write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert (written.figure_count, written.failure) == (1, None)
        assert _read_figure("capacity_by_carrier") == {
            "value": 70.0,
            "held_cells": 1,
            "hash": BY_CARRIER.hash_definition(),
            "rows": [{"key": None, "value": 70.0}],
        }

    def test_it_finds_a_network_whose_version_answers_no_figure(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)

        # Act
        found = _build_backfill().find_next_network_missing_figures()

        # Assert
        assert found == KEY

    def test_it_finds_no_network_once_every_figure_is_filled(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)
        backfill = _build_backfill()
        backfill.write_missing_figures(KEY.project, KEY.name)

        # Act
        found = backfill.find_next_network_missing_figures()

        # Assert
        assert found is None

    def test_a_part_fills_the_network_it_finds(self, declare: Callable[..., None]) -> None:
        # Arrange
        declare(CAPACITY)
        backfill = _build_backfill()

        # Act
        answered = backfill.run_scheduled_job(FIGURES_JOB.name)

        # Assert
        assert answered is True
        assert _read_figure("capacity") is not None

    def test_a_part_answers_false_once_nothing_is_left(self, declare: Callable[..., None]) -> None:
        # Arrange
        declare(CAPACITY)
        backfill = _build_backfill()
        backfill.run_scheduled_job(FIGURES_JOB.name)

        # Act
        answered = backfill.run_scheduled_job(FIGURES_JOB.name)

        # Assert
        assert answered is False

    def test_a_part_tries_a_network_once_in_one_firing(
        self, declare: Callable[..., None], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A network a part cannot fill must not hold the firing on itself for ever."""
        # Arrange
        declare(CAPACITY)
        backfill = _build_backfill()
        monkeypatch.setattr(get_warehouse().networks, "write_figures", lambda *args, **kwargs: None)

        # Act
        first = backfill.run_scheduled_job(FIGURES_JOB.name)
        second = backfill.run_scheduled_job(FIGURES_JOB.name)

        # Assert
        assert (first, second) == (True, False)

    def test_a_part_of_an_unknown_name_is_refused(self) -> None:
        with pytest.raises(UnknownScheduledJobError):
            _build_backfill().run_scheduled_job("no-such-job")

    def test_a_figure_it_cannot_work_out_is_marked_and_not_tried_again(
        self, declare: Callable[..., None]
    ) -> None:
        """The marker carries the expression's hash, so the next pass leaves it alone
        until that expression moves."""
        # Arrange
        _set_efficiency_to_zero()
        declare(REFUSED)
        backfill = _build_backfill()

        # Act
        backfill.write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert _read_figure("refused") == {
            "value": None,
            "held_cells": 0,
            "hash": REFUSED.hash_definition(),
            "rows": None,
        }
        assert backfill.find_next_network_missing_figures() is None

    def test_a_figure_whose_expression_moved_is_worked_out_again(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)
        _build_backfill().write_missing_figures(KEY.project, KEY.name)
        moved = Figure(
            name=CAPACITY.name,
            expression="sum(Generator.p_nom * 2)",
            unit=CAPACITY.unit,
            is_result_figure=False,
        )
        declare(moved)

        # Act
        written = _build_backfill().write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert written.figure_count == 1
        assert _read_figure("capacity") == {
            "value": 140.0,
            "held_cells": 1,
            "hash": moved.hash_definition(),
            "rows": None,
        }

    def test_a_version_a_write_could_not_read_is_filled_rather_than_left_alone(
        self, declare: Callable[..., None]
    ) -> None:
        """A write that held no series reader stores a marker rather than a number. The
        job holds the reader, so it must work the figure out instead of reading the marker
        as an answer."""
        # Arrange
        declare(CAPACITY)
        marker = json.dumps(
            {
                "value": None,
                "held_cells": 0,
                "hash": CAPACITY.hash_definition(),
                "rows": None,
                "fillable": True,
            }
        )
        networks = get_warehouse().networks
        version = networks.get_record(KEY).version.version_id
        networks.write_figures(KEY, {build_figure_key("capacity"): marker}, version_id=version)

        # Act
        written = _build_backfill().write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert written.figure_count == 1
        assert _read_figure("capacity") == {
            "value": 70.0,
            "held_cells": 1,
            "hash": CAPACITY.hash_definition(),
            "rows": None,
        }

    def test_a_network_it_cannot_read_does_not_stop_the_job(
        self, declare: Callable[..., None], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        declare(CAPACITY)

        def refuse(*args: object, **kwargs: object) -> None:
            raise RuntimeError("this version cannot be read")

        monkeypatch.setattr(get_warehouse().networks, "get_document", refuse)

        # Act
        written = _build_backfill().write_missing_figures(KEY.project, KEY.name)

        # Assert
        assert written.figure_count == 0
        assert written.failure == "RuntimeError: this version cannot be read"


def _set_efficiency_to_zero() -> None:
    warehouse = get_warehouse().networks
    network = warehouse.get_version(KEY).network
    (generator,) = [held for held in network.list_components("Generator") if held.name == "gas"]
    generator.set_parameter(
        Parameter(attribute="efficiency", values=(0.0,), value_kind=ValueKind.CONSTANT),
        check_capability=False,
    )
    warehouse.update(KEY, network, "the generator loses its efficiency")
