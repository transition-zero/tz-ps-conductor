"""What every NetworkWarehouse answers for one value grouped by up to three keys."""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    QueriedValueHeldAsCurveError,
    RunValuesNotKeptError,
    SolveResult,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentModel,
    GroupedSeries,
    GroupedTime,
    GroupedValues,
    GroupKeyValues,
    GroupLimit,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    QueriedValue,
    QueriedValueKind,
    RunAttempt,
    TimeReducedBy,
    ValueAggregate,
    ValueKind,
    ValueQuery,
    ValueTimeQuery,
)

KEY = NetworkKey(project="acme", name="baseline")

P_NOM = QueriedValue(QueriedValueKind.ATTRIBUTE, "p_nom")

MARGINAL_COST = QueriedValue(QueriedValueKind.ATTRIBUTE, "marginal_cost")


def _build_generator(name: str, **held: Any) -> ComponentModel:
    return ComponentModel(name=name, component_type="Generator", **held)


def _store(
    networks: NetworkWarehouse, projects: ProjectWarehouse, *components: ComponentModel
) -> None:
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    for component in components:
        network.add_or_replace(component)
    networks.add(network, "create network")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    """g4 states no ``p_nom``, g5 no carrier, and only g1 is committable."""
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    for component in (
        ComponentModel(name="north", component_type="Bus"),
        _build_generator("g1", carrier="gas", bus="north", p_nom=10.0, committable=True),
        _build_generator("g2", carrier="gas", bus="south", p_nom=-4.0),
        _build_generator("g3", carrier="wind", bus="north", p_nom=6.0),
        _build_generator("g4", carrier="wind", bus="north"),
        _build_generator("g5", bus="south", p_nom=1.0),
    ):
        network.add_or_replace(component)
    networks.add(network, "create network")
    return networks


def _build_query(*group_by: str, **settings: Any) -> ValueQuery:
    return ValueQuery("Generator", P_NOM, group_by, **settings)


CARRIERS = GroupKeyValues("carrier", ("gas", "wind", None), 3, False)


class TestAnAttribute:
    @pytest.mark.parametrize(
        ("aggregate", "values"),
        [
            (ValueAggregate.SUM, (6.0, 6.0, 1.0)),
            (ValueAggregate.MEAN, (3.0, 6.0, 1.0)),
            (ValueAggregate.MAX, (10.0, 6.0, 1.0)),
            (ValueAggregate.MIN, (-4.0, 6.0, 1.0)),
        ],
    )
    def test_the_components_of_each_group_combine_by_the_aggregate(
        self, stored: NetworkWarehouse, aggregate: ValueAggregate, values: tuple[float, ...]
    ) -> None:
        grouped = stored.read_grouped_values(KEY, _build_query("carrier", aggregate=aggregate))

        assert grouped == GroupedValues((CARRIERS,), (GroupedSeries((), values),))

    def test_a_component_that_states_no_value_holds_the_default(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(KEY, _build_query("carrier", default=2.0))

        assert grouped.series == (GroupedSeries((), (6.0, 8.0, 1.0)),)

    def test_a_group_of_components_that_hold_no_value_answers_none(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(KEY, _build_query("component"))

        assert grouped == GroupedValues(
            (GroupKeyValues("component", ("g1", "g3", "g2", "g5", "g4"), 5, False),),
            (GroupedSeries((), (10.0, 6.0, -4.0, 1.0, None)),),
        )

    def test_a_component_holding_nan_holds_no_value_and_infinity_is_a_number(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        _store(
            networks,
            projects,
            _build_generator("g1", carrier="gas", p_nom=10.0),
            _build_generator("g2", carrier="gas", p_nom=math.nan),
            _build_generator("g3", carrier="wind", p_nom=math.inf),
        )

        grouped = networks.read_grouped_values(KEY, _build_query("carrier"))

        assert grouped == GroupedValues(
            (GroupKeyValues("carrier", ("wind", "gas"), 2, False),),
            (GroupedSeries((), (math.inf, 10.0)),),
        )

    def test_a_constant_parameter_is_the_value_its_component_holds(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        held = _build_generator("g1", carrier="gas")
        held.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(12.0,)),
            check_capability=False,
        )
        _store(networks, projects, held)

        grouped = networks.read_grouped_values(KEY, _build_query("carrier", default=0.0))

        assert grouped.series == (GroupedSeries((), (12.0,)),)

    def test_a_component_stored_under_another_spelling_of_its_type_is_read(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        _store(
            networks,
            projects,
            _build_generator("g1", carrier="gas", p_nom=10.0),
            ComponentModel.model_validate(
                {"name": "g2", "component_type": "generator", "carrier": "gas", "p_nom": 20.0}
            ),
        )

        grouped = networks.read_grouped_values(KEY, _build_query("carrier"))

        assert grouped.series == (GroupedSeries((), (30.0,)),)

    def test_two_stored_spellings_of_one_name_count_the_declared_spelling_once(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        _store(
            networks,
            projects,
            ComponentModel.model_validate(
                {"name": "g1", "component_type": "GENERATOR", "carrier": "gas", "p_nom": 5.0}
            ),
            _build_generator("g1", carrier="gas", p_nom=10.0),
        )

        grouped = networks.read_grouped_values(KEY, _build_query("carrier"))

        assert grouped.series == (GroupedSeries((), (10.0,)),)

    def test_a_curve_is_refused_only_where_the_query_reads_its_component(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        held = _build_generator("g2", carrier="wind")
        held.set_parameter(
            Parameter(
                attribute="marginal_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(10.0, 20.0),
            ),
            check_capability=False,
        )
        _store(networks, projects, _build_generator("g1", carrier="gas", marginal_cost=30.0), held)

        with pytest.raises(QueriedValueHeldAsCurveError):
            networks.read_grouped_values(KEY, ValueQuery("Generator", MARGINAL_COST, ("carrier",)))
        grouped = networks.read_grouped_values(
            KEY,
            ValueQuery(
                "Generator", MARGINAL_COST, ("carrier",), filters={"carrier": frozenset({"gas"})}
            ),
        )
        assert grouped.series == (GroupedSeries((), (30.0,)),)

    def test_a_series_runs_along_the_first_key_for_each_group_of_the_second(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(KEY, _build_query("carrier", "bus"))

        assert grouped == GroupedValues(
            (CARRIERS, GroupKeyValues("bus", ("north", "south"), 2, False)),
            (
                GroupedSeries((0,), (10.0, 6.0, None)),
                GroupedSeries((1,), (-4.0, None, 1.0)),
            ),
        )

    def test_three_keys_answer_each_combination_a_component_holds(
        self, stored: NetworkWarehouse
    ) -> None:
        """A component that states no key takes its default; carrier has none."""
        grouped = stored.read_grouped_values(
            KEY,
            _build_query("bus", "carrier", "committable", key_defaults={"committable": "false"}),
        )

        assert grouped == GroupedValues(
            (
                GroupKeyValues("bus", ("north", "south"), 2, False),
                CARRIERS,
                GroupKeyValues("committable", ("false", "true"), 2, False),
            ),
            (
                GroupedSeries((0, 0), (None, -4.0)),
                GroupedSeries((0, 1), (10.0, None)),
                GroupedSeries((1, 0), (6.0, None)),
                GroupedSeries((2, 0), (None, 1.0)),
            ),
        )

    def test_the_groups_a_limit_leaves_out_combine_into_other(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(
            KEY, _build_query("carrier", limits={"carrier": GroupLimit(1, other=True)})
        )

        assert grouped == GroupedValues(
            (GroupKeyValues("carrier", ("gas",), 3, True),),
            (GroupedSeries((), (6.0, 7.0)),),
        )

    def test_other_on_a_later_key_is_the_series_one_past_its_kept_groups(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(
            KEY,
            _build_query("component", "carrier", limits={"carrier": GroupLimit(1, other=True)}),
        )

        assert grouped == GroupedValues(
            (
                GroupKeyValues("component", ("g1", "g3", "g2", "g5", "g4"), 5, False),
                GroupKeyValues("carrier", ("gas",), 3, True),
            ),
            (
                GroupedSeries((0,), (10.0, None, -4.0, None, None)),
                GroupedSeries((1,), (None, 6.0, None, 1.0, None)),
            ),
        )

    def test_the_groups_a_limit_leaves_out_are_dropped_without_other(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(
            KEY, _build_query("carrier", "bus", limits={"bus": GroupLimit(1)})
        )

        assert grouped == GroupedValues(
            (CARRIERS, GroupKeyValues("bus", ("north",), 2, False)),
            (GroupedSeries((0,), (10.0, 6.0, None)),),
        )

    def test_split_by_sign_answers_the_positive_and_negative_parts_apart(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(KEY, _build_query("carrier", split_by_sign=True))

        assert grouped.series == (GroupedSeries((), (10.0, 6.0, 1.0), (-4.0, 0.0, 0.0)),)

    def test_filters_keep_the_components_before_they_are_grouped(
        self, stored: NetworkWarehouse
    ) -> None:
        grouped = stored.read_grouped_values(
            KEY, _build_query("bus", filters={"carrier": frozenset({"gas"})})
        )

        assert grouped == GroupedValues(
            (GroupKeyValues("bus", ("north", "south"), 2, False),),
            (GroupedSeries((), (10.0, -4.0)),),
        )


def test_a_measure_is_refused_where_no_run_values_are_kept(
    stored: NetworkWarehouse,
) -> None:
    if stored.keeps_run_values:
        pytest.skip("this backend keeps run values")
    query = ValueQuery("Generator", QueriedValue(QueriedValueKind.MEASURE, "supply"), ("carrier",))

    with pytest.raises(RunValuesNotKeptError):
        stored.read_grouped_values(KEY, query)


LONG = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1


@pytest.fixture(params=[3, LONG], ids=["short", "long"])
def length(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


def _build_series(length: int) -> tuple[float, ...]:
    return tuple(10.0 + index for index in range(length))


def _build_timesteps(length: int) -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(length))


@pytest.fixture()
def over_time(
    networks: NetworkWarehouse, projects: ProjectWarehouse, length: int
) -> NetworkWarehouse:
    """steady holds a constant ``p_max_pu`` in its body, fixed one as a parameter, and swing
    a series of it."""
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=_build_timesteps(length),
    )
    network.add_or_replace(_build_generator("steady", p_max_pu=0.5))
    swing = _build_generator("swing")
    swing.set_parameter(
        Parameter(attribute="p_max_pu", values=_build_series(length)),
        capable=frozenset({"p_max_pu"}),
    )
    network.add_or_replace(swing)
    fixed = _build_generator("fixed")
    fixed.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(0.25,)),
        capable=frozenset({"p_max_pu"}),
    )
    network.add_or_replace(fixed)
    networks.add(network, "create network")
    return networks


def _query_the_last_two(length: int, value: QueriedValue) -> ValueQuery:
    return ValueQuery(
        "Generator",
        value,
        ("time", "component"),
        varies_over_time=True,
        time=ValueTimeQuery(offset=length - 2, limit=2),
    )


@pytest.mark.usefixtures("needs_series")
class TestAValueOverTime:
    def test_constants_and_a_series_of_one_attribute_answer_the_window(
        self, over_time: NetworkWarehouse, length: int
    ) -> None:
        grouped = over_time.read_grouped_values(
            KEY, _query_the_last_two(length, QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"))
        )

        assert grouped == GroupedValues(
            (GroupKeyValues("component", ("swing", "steady", "fixed"), 3, False),),
            (
                GroupedSeries((0,), _build_series(length)[-2:]),
                GroupedSeries((1,), (0.5, 0.5)),
                GroupedSeries((2,), (0.25, 0.25)),
            ),
            GroupedTime(length - 2, 2, TimeReducedBy.MEAN, (length - 2, length - 1)),
        )

    def test_a_constant_held_as_a_parameter_answers_a_value_that_does_not_vary(
        self, over_time: NetworkWarehouse
    ) -> None:
        query = ValueQuery(
            "Generator",
            QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
            ("component",),
            filters={"component": frozenset({"steady", "fixed"})},
        )

        grouped = over_time.read_grouped_values(KEY, query)

        assert grouped.series == (GroupedSeries((), (0.5, 0.25)),)

    def test_a_curve_a_read_component_holds_is_refused_and_one_filtered_out_is_not(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        projects.create(ProjectModel(name=KEY.project))
        network = NetworkModel(
            project_name=KEY.project,
            name=KEY.name,
            framework_name="pypsa",
            timesteps=_build_timesteps(3),
        )
        curved = _build_generator("curved")
        curved.set_parameter(
            Parameter(
                attribute="efficiency",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0, 2.0),
                values=(7.0, 8.0, 9.0),
            ),
            check_capability=False,
        )
        network.add_or_replace(curved)
        network.add_or_replace(_build_generator("flat", efficiency=0.5))
        networks.add(network, "create network")
        efficiency = QueriedValue(QueriedValueKind.ATTRIBUTE, "efficiency")

        with pytest.raises(QueriedValueHeldAsCurveError):
            networks.read_grouped_values(
                KEY, ValueQuery("Generator", efficiency, ("time",), varies_over_time=True)
            )
        grouped = networks.read_grouped_values(
            KEY,
            ValueQuery(
                "Generator",
                efficiency,
                ("time",),
                filters={"component": frozenset({"flat"})},
                varies_over_time=True,
            ),
        )
        assert grouped.series == (GroupedSeries((), (0.5, 0.5, 0.5)),)

    def test_a_series_a_solve_wrote_answers_the_window(
        self,
        over_time: NetworkWarehouse,
        length: int,
        record_run: Callable[[str], None],
        build_solved_handover: Callable[..., Any],
    ) -> None:
        record_run("run-1")
        solved = build_solved_handover(
            {"p": _build_series(length)}, component="swing", timesteps=_build_timesteps(length)
        )
        over_time.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
            "results",
            parent_version_id=over_time.get_record(KEY).version.version_id,
        )

        grouped = over_time.read_grouped_values(
            KEY, _query_the_last_two(length, QueriedValue(QueriedValueKind.ATTRIBUTE, "p"))
        )

        assert grouped.series[0] == GroupedSeries((0,), _build_series(length)[-2:])
