from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import pytest

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
import tz_ps_pypsa  # noqa: F401
from tz_ps_datawarehouse import (
    DuckdbLimits,
    build_document_with_figures,
    build_figure_metadata,
    build_held_aggregate_reader,
)
from tz_ps_expressions import (
    Expression,
    FigureRow,
    OtherRows,
    VersionValues,
    build_figure_key,
    build_version_values,
    find_stored_figure,
    iterate_references,
    list_framework_figures,
    parse_derived_value,
    version_values,
)
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    MAX_FIGURE_ROWS,
    Aggregate,
    ComponentKey,
    ComponentModel,
    ConstraintCheckError,
    DerivedValue,
    Figure,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProblemSeverity,
    RunValueGroup,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
    ValueKind,
)
from tz_ps_models.expressions import Cells, Quantity
from tz_ps_pypsa import PyPSAFramework

from tz_ps_conductor.derived_value_results import read_derived_value_cells
from tz_ps_conductor.expression_checks import list_derived_value_problems
from tz_ps_conductor.network import Network
from tz_ps_conductor.read_limits import ReadLimits


def _declare(monkeypatch: pytest.MonkeyPatch, *held: Figure) -> None:
    """What the framework declares while a test runs. A figure is declared on the
    framework, so the patch goes on the class every lookup reads."""
    monkeypatch.setattr(PyPSAFramework, "figures", property(lambda _: tuple(held)))


_TIMESTEPS = ("t0", "t1")
_GENERATOR_NAME = "ccgt"
_GENERATOR_CAPACITY = 100.0
_SOLVED_GENERATOR_CAPACITY = 120.0
"""Apart from the entered capacity above, so the curtailment figure reads 60 MWh more than
it would from the entered one, over the two weighted timesteps."""
_GENERATOR_DISPATCH = (96.0, 97.0)
"""What the generator put out in each timestep. `p_max_pu` is 1, so the curtailment
built-in reads 24 and 23 from the solved capacity."""
_GENERATOR_SUPPLY = (192.0, 97.0)
"""The dispatch above times the weighting below, because a solver stores supply as energy:
`_WEIGHTING_BY_MEASURE` in `tz_ps_solver_pypsa._measures` weights it by the generators
weighting. Apart from the dispatch, so a figure that reads one for the other answers
another number."""
_LOSS_MAKER_NAME = "dud"
"""A generator of efficiency 0, which the CO2 figure's `where` guard must leave out: its
emissions would divide by that 0."""
_LOSS_MAKER_CAPACITY = 10.0
_LOSS_MAKER_DISPATCH = (10.0, 10.0)
"""It runs flat out, so it curtails nothing, whatever the guard above does."""
_LOSS_MAKER_SUPPLY = (20.0, 10.0)
_ENERGY_WEIGHTING = (2.0, 1.0)
"""Apart from 1, so a figure that leaves the weighting out of a curtailment, or applies it
to a supply measure that carries it already, answers another number."""
_LINE_NAME = "b0-b1"
_LINE_FLOW = (-60.0, 50.0)
"""The larger flow is the negative one, so a figure that dropped `abs` reads 1 p.u., not
the 1.2 the line is over its capacity by."""
_LINE_CAPACITY = 50.0
BY_STORAGE = Figure(
    name="capacity_by_carrier_of_storage",
    expression="StorageUnit.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)
BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)

_EXPECTED_BY_FIGURE = {"co2_emissions": 115.6, "curtailment": 71.0, "peak_line_loading": 1.2}
_SOLVED_SERIES = {
    SeriesIdentity("line", _LINE_NAME, "p0"): _LINE_FLOW,
    SeriesIdentity("generator", _GENERATOR_NAME, "p"): _GENERATOR_DISPATCH,
    SeriesIdentity("generator", _LOSS_MAKER_NAME, "p"): _LOSS_MAKER_DISPATCH,
}
_SUPPLY_BY_GENERATOR = {
    _GENERATOR_NAME: _GENERATOR_SUPPLY,
    _LOSS_MAKER_NAME: _LOSS_MAKER_SUPPLY,
}


def _list_component_types(expression: str) -> list[str]:
    found = {
        reference.component_type
        for reference in iterate_references(parse_derived_value(expression))
        if isinstance(reference, Quantity)
    }
    return sorted(found)


def _build_values_showing_results(network: Network) -> VersionValues:
    values = build_version_values(
        network.model.serialize_with_series_lengths(),
        lambda selection: {},
        lambda query: pytest.fail("a figure of an unsolved version reads no measure"),
        is_solved=False,
    )
    assert values is not None
    return values


@pytest.fixture
def limits(tmp_path: Path) -> DuckdbLimits:
    return DuckdbLimits.build_default(tmp_path)


def _calculate(expression: Expression, values: VersionValues, limits: DuckdbLimits) -> Cells:
    return read_derived_value_cells(
        expression, values, build_held_aggregate_reader(values, limits), ReadLimits()
    )


def _build_values(network: Network) -> VersionValues:
    return _build_values_showing_results(network).build_without_results()


def _build_solved_values() -> VersionValues:
    network = _build_solved_pypsa_network()
    values = build_version_values(
        network.model.serialize_with_series_lengths(), _read_series, _read_measure
    )
    assert values is not None
    return values


def _build_solved_pypsa_network() -> Network:
    network = _build_pypsa_network()
    (line,) = network.model.list_components("Line")
    _set_result(line, "s_nom_opt", (_LINE_CAPACITY,), ValueKind.CONSTANT)
    _set_result(line, "p0", _LINE_FLOW, ValueKind.SERIES)
    network.add_component(
        "Generator",
        _LOSS_MAKER_NAME,
        bus="b0",
        carrier="gas",
        p_nom=_LOSS_MAKER_CAPACITY,
        efficiency=0.0,
    )
    (generator,) = [
        held for held in network.model.list_components("Generator") if held.name == _GENERATOR_NAME
    ]
    _set_result(generator, "p_nom_opt", (_SOLVED_GENERATOR_CAPACITY,), ValueKind.CONSTANT)
    _set_result(generator, "p", _GENERATOR_DISPATCH, ValueKind.SERIES)
    (loss_maker,) = [
        held for held in network.model.list_components("Generator") if held.name == _LOSS_MAKER_NAME
    ]
    _set_result(loss_maker, "p_nom_opt", (_LOSS_MAKER_CAPACITY,), ValueKind.CONSTANT)
    _set_result(loss_maker, "p", _LOSS_MAKER_DISPATCH, ValueKind.SERIES)
    network.snapshot_weightings = {"generators": list(_ENERGY_WEIGHTING)}
    network.model.status = NetworkStatus.SUCCEEDED
    network.model.metadata = {"objective": 1.0}
    return network


def _set_result(
    component: ComponentModel, attribute: str, values: tuple[float, ...], value_kind: ValueKind
) -> None:
    component.set_parameter(
        Parameter(attribute=attribute, values=values, value_kind=value_kind),
        check_capability=False,
    )


def _read_series(selection: SeriesSelection) -> dict[SeriesIdentity, Any]:
    """Keeps only what the selection names, as the warehouse read does, so a read that
    stopped asking for the results, or for the series it needs, finds none."""
    if not selection.includes_results:
        return {}
    return {
        identity: np.array(values)
        for identity, values in _SOLVED_SERIES.items()
        if selection.is_selected(identity)
    }


def _read_measure(query: RunValuesQuery) -> RunValueTable:
    """Answers the supply measure alone, so a figure that reads another measure fails here
    rather than reading zero. A read with no filter names every generator."""
    assert query.names == frozenset({"supply"}), query.names
    assert query.group_by == (COMPONENT_TYPE_KEY, COMPONENT_KEY), query.group_by
    assert query.is_over_time is True
    assert query.filters.get(COMPONENT_TYPE_KEY, frozenset({"Generator"})) == frozenset(
        {"Generator"}
    ), query.filters
    named = query.filters.get(COMPONENT_KEY)
    groups = tuple(
        RunValueGroup(name="supply", group=("Generator", name), total=sum(values), values=values)
        for name, values in _SUPPLY_BY_GENERATOR.items()
        if named is None or name in named
    )
    return RunValueTable("pypsa", _TIMESTEPS, groups)


def _build_pypsa_network() -> Network:
    network = Network(name="figures", framework="pypsa")
    network.timesteps = list(_TIMESTEPS)
    network.add_component("Carrier", "gas", co2_emissions=0.2)
    network.add_component("Bus", "b0", v_nom=380)
    network.add_component("Bus", "b1", v_nom=380)
    network.add_component(
        "Generator",
        _GENERATOR_NAME,
        bus="b0",
        carrier="gas",
        p_nom=_GENERATOR_CAPACITY,
        efficiency=0.5,
    )
    network.add_component("Line", _LINE_NAME, bus0="b0", bus1="b1", s_nom=_LINE_CAPACITY)
    return network


@pytest.mark.parametrize("figure", list_framework_figures("pypsa"), ids=lambda figure: figure.name)
def test_every_figure_s_expression_names_only_what_pypsa_declares(figure: Figure) -> None:
    # Arrange
    network = _build_pypsa_network()

    # Act
    problems = list_derived_value_problems(
        network.model, [DerivedValue(name=figure.name, expression=figure.expression)]
    )

    # Assert
    errors = [problem.message for problem in problems if problem.severity is ProblemSeverity.ERROR]
    assert errors == []


def test_a_grouped_figure_s_key_is_an_attribute_its_components_hold() -> None:
    network = _build_pypsa_network()
    grouped = [figure for figure in list_framework_figures("pypsa") if figure.is_grouped]

    assert grouped, "no grouped figure is declared, so this checks nothing"
    for figure in grouped:
        assert figure.group_by is not None
        for component_type in _list_component_types(figure.expression):
            declared = network.model.framework.get_component_type(component_type)
            assert declared.find_parameter_type(figure.group_by) is not None, (
                f"{component_type} holds no {figure.group_by!r}"
            )


@pytest.mark.parametrize(
    ("reduction", "operand", "expected", "operand_shape"),
    [
        ("sum", "Generator.p_nom", 140.0, (2, 1)),
        ("sum", "Generator.p_max_pu * Generator.p_nom", 280.0, (2, 2)),
        ("mean", "Generator.p_max_pu * Generator.p_nom", 70.0, (2, 2)),
    ],
    ids=["no-time-axis", "sum-over-both-axes", "mean-over-both-axes"],
)
def test_a_scalar_figure_reduces_every_axis_in_one_statement(
    reduction: str,
    operand: str,
    expected: float,
    operand_shape: tuple[int, int],
    limits: DuckdbLimits,
) -> None:
    """Each case over both axes has two components and two timesteps, so a reduction that
    left the time axis would answer a row of numbers rather than one. Each reduction takes
    a case of its own, because the axes it reduces by default are its own."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Generator", "ocgt", bus="b0", carrier="gas", p_nom=40.0)
    values = _build_values(network)
    read_operand = _calculate(parse_derived_value(operand), values, limits)

    # Act
    cells = _calculate(parse_derived_value(f"{reduction}({operand})"), values, limits)

    # Assert
    assert read_operand.values.shape == operand_shape
    assert cells.values.shape == (1, 1)
    assert cells.values[0][0] == expected
    assert bool(cells.is_held[0][0]) is True
    assert cells.components is None
    assert cells.has_time is False


@pytest.mark.parametrize(
    "figure",
    [figure for figure in list_framework_figures("pypsa") if not figure.is_grouped],
    ids=lambda figure: figure.name,
)
def test_every_scalar_figure_answers_one_cell_over_a_solved_version(
    figure: Figure, limits: DuckdbLimits
) -> None:
    # Arrange
    expected = _EXPECTED_BY_FIGURE.get(figure.name)
    assert expected is not None, f"{figure.name} needs an expected value in this test"

    # Act
    cells = _calculate(parse_derived_value(figure.expression), _build_solved_values(), limits)

    # Assert
    assert cells.values.shape == (1, 1)
    assert cells.values[0][0] == pytest.approx(expected)
    assert bool(cells.is_held[0][0]) is True
    assert cells.components is None
    assert cells.has_time is False


def test_a_solved_version_hides_its_results_too_when_a_reader_asks_for_the_inputs(
    limits: DuckdbLimits,
) -> None:
    """The hide step is not a stand-in for an unsolved version: a reader that wants the
    entered capacity of a solved version asks for it, and gets it."""
    # Arrange
    solved = _build_solved_values()
    expression = parse_derived_value("sum(Generator.p_nom)")
    entered = _GENERATOR_CAPACITY + _LOSS_MAKER_CAPACITY
    optimised = _SOLVED_GENERATOR_CAPACITY + _LOSS_MAKER_CAPACITY

    # Act
    showing = _calculate(expression, solved, limits)
    hiding = _calculate(expression, solved.build_without_results(), limits)

    # Assert
    assert solved.is_solved is True
    assert showing.values[0][0] == optimised
    assert hiding.values[0][0] == entered


def test_a_grouped_figure_keeps_the_largest_rows_and_sums_the_rest(
    monkeypatch: pytest.MonkeyPatch,
    limits: DuckdbLimits,
) -> None:
    """Decision 18 of #2801 caps the rows, because they go in every network read. The
    total stays exact whatever the cap drops."""
    # Arrange
    carriers = MAX_FIGURE_ROWS + 6
    network = _build_network_with_a_carrier_for_each_generator(carriers)
    _declare(monkeypatch, BY_CARRIER)

    # Act
    stored = find_stored_figure(
        build_figure_metadata(
            network.model.serialize_with_series_lengths(),
            read_series=None,
            read_run_values=None,
            fills_results=False,
            limits=limits,
        )[build_figure_key(BY_CARRIER.name)]
    )

    # Assert
    assert stored is not None
    assert stored.rows is not None
    assert len(stored.rows) == MAX_FIGURE_ROWS
    dropped = carriers - MAX_FIGURE_ROWS
    assert [row.value for row in stored.rows] == [
        float(value) for value in range(dropped + 1, carriers + 1)
    ]
    assert stored.other_rows == OtherRows(dropped, float(sum(range(1, dropped + 1))))
    assert stored.value == float(sum(range(1, carriers + 1)))


def test_a_grouped_figure_leaves_out_a_capacity_no_stored_figure_holds(
    monkeypatch: pytest.MonkeyPatch,
    limits: DuckdbLimits,
) -> None:
    """One component of an infinite capacity must not cost the figure every other carrier:
    the reader this replaces left that component out and drew the rest."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Carrier", "wind")
    network.add_component("Generator", "wind1", bus="b0", carrier="wind", p_nom=40.0)
    network.add_component("Generator", "wind2", bus="b0", carrier="wind", p_nom=float("inf"))
    _declare(monkeypatch, BY_CARRIER)

    # Act
    stored = find_stored_figure(
        build_figure_metadata(
            network.model.serialize_with_series_lengths(),
            read_series=None,
            read_run_values=None,
            fills_results=False,
            limits=limits,
        )[build_figure_key(BY_CARRIER.name)]
    )

    # Assert
    assert stored is not None
    assert stored.rows is not None
    assert {row.key: row.value for row in stored.rows} == {"gas": 100.0, "wind": 40.0}
    assert stored.value == 140.0


def test_a_grouped_figure_coalesces_the_components_that_share_a_key(
    monkeypatch: pytest.MonkeyPatch,
    limits: DuckdbLimits,
) -> None:
    """One row for each key value, not one for each component."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Generator", "ccgt2", bus="b0", carrier="gas", p_nom=25.0)
    _declare(monkeypatch, BY_CARRIER)

    # Act
    stored = find_stored_figure(
        build_figure_metadata(
            network.model.serialize_with_series_lengths(),
            read_series=None,
            read_run_values=None,
            fills_results=False,
            limits=limits,
        )[build_figure_key(BY_CARRIER.name)]
    )

    # Assert
    assert stored is not None
    assert stored.rows == (FigureRow("gas", 125.0),)


def test_a_grouped_figure_over_nothing_answers_an_empty_sum_not_a_refusal(
    monkeypatch: pytest.MonkeyPatch,
    limits: DuckdbLimits,
) -> None:
    """Decision 12 of #2801 tells an empty sum from a true zero by the held count, and
    decision 10 keeps a null for a figure that was not worked out. A network holding none
    of the figure's component type answers the first, so a reader says which it is."""
    # Arrange
    network = _build_pypsa_network()
    _declare(monkeypatch, BY_STORAGE)

    # Act
    stored = find_stored_figure(
        build_figure_metadata(
            network.model.serialize_with_series_lengths(),
            read_series=None,
            read_run_values=None,
            fills_results=False,
            limits=limits,
        )[build_figure_key(BY_STORAGE.name)]
    )

    # Assert
    assert stored is not None
    assert (stored.value, stored.held_cells, stored.rows) == (0.0, 0, ())


def _build_network_with_a_carrier_for_each_generator(count: int) -> Network:
    """The capacity rises with the component order, so the cap keeps the last rows and
    drops the first. A cap that kept the first rows it met would answer the other way."""
    network = Network(name="figures", framework="pypsa")
    network.timesteps = list(_TIMESTEPS)
    network.add_component("Bus", "b0", v_nom=380)
    for index in range(count):
        # Padded, so the stored order follows the component sort.
        network.add_component("Carrier", f"c{index:02d}")
        network.add_component(
            "Generator",
            f"g{index:02d}",
            bus="b0",
            carrier=f"c{index:02d}",
            p_nom=float(index + 1),
        )
    return network


def test_a_stored_text_too_deep_for_the_decoder_answers_no_figure() -> None:
    """A write reads a parent's stored text to decide what it carries, so a text no
    release of this code wrote must answer nothing rather than fail that write.
    """
    # Arrange
    nested = "[" * 20000 + "]" * 20000

    # Act
    stored = find_stored_figure(nested)

    # Assert
    assert stored is None


def test_a_version_with_no_solve_must_hide_its_results_before_a_figure_is_read(
    limits: DuckdbLimits,
) -> None:
    """A capacity is a variable, so the engine reads ``p_nom_opt`` where the version holds
    a result. Read without the hide step, an unsolved version answers 0 with the cell
    marked held, which is a wrong number and not a gap."""
    # Arrange
    network = _build_pypsa_network()
    expression = parse_derived_value("sum(Generator.p_nom)")

    # Act
    showing = _calculate(expression, _build_values_showing_results(network), limits)
    hiding = _calculate(expression, _build_values(network), limits)

    # Assert
    assert showing.values[0][0] != _GENERATOR_CAPACITY
    assert bool(showing.is_held[0][0]) is True
    assert hiding.values[0][0] == _GENERATOR_CAPACITY
    assert bool(hiding.is_held[0][0]) is True


def test_a_sum_over_nothing_is_held_so_the_count_comes_from_the_operand(
    limits: DuckdbLimits,
) -> None:
    """``sum`` marks its answer held whatever it summed, so counting the reduced grid
    always gives 1. Decision 7 of the epic needs the operand's count, which separates a
    network holding no storage unit from one holding a storage unit of 0 MW."""
    # Arrange
    without = _build_pypsa_network()
    with_a_zero = _build_pypsa_network()
    with_a_zero.add_component("StorageUnit", "idle", bus="b0", carrier="gas", p_nom=0.0)
    expression = parse_derived_value("sum(StorageUnit.p_nom)")
    operand = parse_derived_value("StorageUnit.p_nom")

    # Act
    empty = _calculate(expression, _build_values(without), limits)
    zero = _calculate(expression, _build_values(with_a_zero), limits)
    no_rows = _calculate(operand, _build_values(without), limits)
    one_row = _calculate(operand, _build_values(with_a_zero), limits)

    # Assert
    assert (empty.values[0][0], bool(empty.is_held[0][0])) == (0.0, True)
    assert (zero.values[0][0], bool(zero.is_held[0][0])) == (0.0, True)
    assert int(no_rows.is_held.sum()) == 0
    assert int(one_row.is_held.sum()) == 1


def test_a_write_that_holds_the_model_stores_the_same_figures_as_one_that_does_not(
    limits: DuckdbLimits,
) -> None:
    """A save that holds the model gives it to the figures rather than parsing the
    document it is about to store, so no figure may move."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Carrier", "wind")
    network.add_component(
        "Generator", "wind1", bus="b0", carrier="wind", p_nom=40.0, p_max_pu=[0.3, 0.7]
    )
    document = network.model.serialize_with_series_lengths()

    # Act
    from_the_document = build_figure_metadata(
        document, read_series=None, read_run_values=None, fills_results=False, limits=limits
    )
    with _a_parse_that_refuses():
        from_the_model = build_figure_metadata(
            document,
            read_series=None,
            read_run_values=None,
            fills_results=False,
            limits=limits,
            network=network.model,
        )

    # Assert
    assert from_the_document != {}
    assert from_the_model == from_the_document


def test_a_write_whose_document_answers_every_figure_does_not_parse_it(
    limits: DuckdbLimits,
) -> None:
    """A components change stores the document its parent's figures came with, so a write
    that works out nothing must not parse the document to find that out."""
    # Arrange
    network = _build_pypsa_network()
    document = build_document_with_figures(
        network.model.serialize_with_series_lengths(),
        read_series=None,
        read_run_values=None,
        fills_results=False,
        limits=limits,
    )
    answered = [find_stored_figure(held, is_grouped=True) for held in document["metadata"].values()]
    assert answered
    assert all(stored is not None and not stored.is_fillable for stored in answered)

    # Act
    with _a_parse_that_refuses():
        built = build_figure_metadata(
            document, read_series=None, read_run_values=None, fills_results=False, limits=limits
        )

    # Assert
    assert built == {}


@contextmanager
def _a_parse_that_refuses() -> Iterator[None]:
    """A parse of the document inside the block fails the test, which is how the block
    proves that the call reads the model it was given."""

    def refuse(document: Mapping[str, Any]) -> NetworkModel:
        raise AssertionError("the call parsed the document rather than reading the model")

    with patch.object(version_values, "parse_network_without_series", refuse):
        yield


def test_a_write_whose_model_holds_a_link_with_an_undeclared_series_stores_the_figures(
    limits: DuckdbLimits,
) -> None:
    """A PyPSA import keeps a series of an attribute the framework declares nowhere, and
    that series lands on the component as an extra attribute. A ``Link`` checks its extra
    attributes whenever it is copied, and refuses one that is not a port name, so a save
    that holds such a model must still store the figures the document gives."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Link", "l0", bus0="b0", bus1="b1", p_nom=10.0)
    link = network.model.find_component(ComponentKey(name="l0", component_type="Link"))
    assert link is not None
    link.set_parameter(
        Parameter(attribute="future_input", values=np.array([1.0, 2.0])),
        check_capability=False,
    )
    document = network.model.serialize_with_series_lengths()

    # Act
    from_the_document = build_figure_metadata(
        document, read_series=None, read_run_values=None, fills_results=False, limits=limits
    )
    from_the_model = build_figure_metadata(
        document,
        read_series=None,
        read_run_values=None,
        fills_results=False,
        limits=limits,
        network=network.model,
    )

    # Assert
    assert from_the_document != {}
    assert from_the_model == from_the_document


def test_a_write_whose_model_holds_a_generic_component_stores_the_parsed_figures(
    limits: DuckdbLimits,
) -> None:
    """A network loaded under a framework nothing registers keeps each component generic,
    and a later framework of its own does not type them. Such a component holds the text
    the file gave, where a parse builds the framework's model and reads that text as a
    number or a flag, so the figures must come from the parse."""
    # Arrange
    model = NetworkModel(name="divergent", framework_name="pypsa")
    model.add_or_replace(ComponentModel(name="b0", component_type="Bus"))
    model.add_or_replace(
        ComponentModel.model_validate(
            {
                "name": "wind1",
                "component_type": "Generator",
                "bus": "b0",
                "active": "false",
                "p_nom": 40.0,
            }
        )
    )
    document = model.serialize_with_series_lengths()

    # Act
    from_the_document = build_figure_metadata(
        document, read_series=None, read_run_values=None, fills_results=False, limits=limits
    )
    from_the_model = build_figure_metadata(
        document,
        read_series=None,
        read_run_values=None,
        fills_results=False,
        limits=limits,
        network=model,
    )

    # Assert
    assert from_the_model == from_the_document


@pytest.mark.parametrize("window", ["day", "month", "rolling(24)"])
def test_a_window_in_a_derived_value_is_refused_before_anything_is_read(
    window: str, limits: DuckdbLimits
) -> None:
    # Arrange
    values = _build_values(_build_pypsa_network())
    expression = parse_derived_value(f"sum(Generator.p_nom, over={window})")

    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        read_derived_value_cells(
            expression,
            values,
            lambda plan: pytest.fail("a refused derived value reads nothing"),
            ReadLimits(),
        )

    # Assert
    assert raised.value.message == f"A window such as `over={window}` works only in a constraint."
    assert (raised.value.position, raised.value.end) == (26, 26 + len(window))
