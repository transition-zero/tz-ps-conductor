"""The figures filling job, over the warehouse the test config names (#2801)."""

from __future__ import annotations

import json
from collections.abc import Callable

import pytest

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
import tz_ps_pypsa  # noqa: F401
from tz_ps_expressions import Figure, build_figure_key
from tz_ps_expressions import figures as figures_registry
from tz_ps_models import Aggregate, NetworkKey, Parameter, ValueKind

from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.figures_backfill import FiguresBackfill, list_missing_figure_names
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

CAPACITY = Figure(
    name="capacity",
    expression="sum(Generator.p_nom)",
    unit="MW",
    frameworks=frozenset({FRAMEWORK}),
    is_result_figure=False,
)
REFUSED = Figure(
    name="refused",
    expression="sum(Generator.p_nom / Generator.efficiency)",
    unit="MW",
    frameworks=frozenset({FRAMEWORK}),
    is_result_figure=False,
)
DISPATCHED = Figure(
    name="dispatched",
    expression="sum(Generator.p)",
    unit="MWh",
    frameworks=frozenset({FRAMEWORK}),
    is_result_figure=True,
)
SUPPLIED = Figure(
    name="supplied",
    expression="sum(supply(Generator))",
    unit="MWh",
    frameworks=frozenset({FRAMEWORK}),
    is_result_figure=False,
)


@pytest.fixture()
def declare(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """What the framework provides while a test runs. `list_framework_figures` reads
    `FIGURES` at each call, so one patch reaches every caller."""

    def declare(*held: Figure) -> None:
        monkeypatch.setattr(figures_registry, "FIGURES", tuple(held))

    return declare


BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    frameworks=frozenset({FRAMEWORK}),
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
            "hash": CAPACITY.hash_expression(),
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
        assert list_missing_figure_names(get_warehouse().networks.get_record(KEY)) == []
        assert backfill.list_networks_missing_figures() == []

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
            "hash": SUPPLIED.hash_expression(),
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
            "hash": BY_CARRIER.hash_expression(),
            "rows": [{"key": None, "value": 70.0}],
        }

    def test_it_lists_a_network_whose_version_answers_no_figure(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)

        # Act
        listed = _build_backfill().list_networks_missing_figures()

        # Assert
        assert listed == [(KEY.project, KEY.name)]

    def test_it_lists_no_network_once_every_figure_is_filled(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)
        backfill = _build_backfill()
        backfill.write_missing_figures(KEY.project, KEY.name)

        # Act
        listed = backfill.list_networks_missing_figures()

        # Assert
        assert listed == []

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
            "hash": REFUSED.hash_expression(),
            "rows": None,
        }
        assert backfill.list_networks_missing_figures() == []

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
            frameworks=CAPACITY.frameworks,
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
            "hash": moved.hash_expression(),
            "rows": None,
        }

    def test_the_status_read_names_each_figure_a_version_is_still_to_gain(
        self, declare: Callable[..., None]
    ) -> None:
        # Arrange
        declare(CAPACITY)

        # Act
        missing = list_missing_figure_names(get_warehouse().networks.get_record(KEY))

        # Assert
        assert missing == ["capacity"]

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
