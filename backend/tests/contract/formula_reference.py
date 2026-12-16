"""Every catalogue case answered through ``values:query`` and compared with a reference
calculated by hand (#3135).

Storage answers every value query, either as one number the compiled aggregate works out
or as one figure for each group. Both read the same stored numbers through the same SQL,
so agreement between them says nothing about a fault they share, such as a mean that
divides by the snapshot count or a component that stores no series being left out. The
expected answers here come from ``tz_ps_testing.expression_reference``, which reads the
fixture's declared numbers and imports neither plan.

A second test sends the cases the compiled aggregate answers as one number and asserts
that it ran, because the suite would otherwise pass with every case on the grouped plan.

**The suite reads a git warehouse, and ``--versioned-warehouse=postgresql`` fails its
fixtures.** The solved fixture saves a result naming a run it does not record, which the
PostgreSQL warehouse refuses by its foreign key, and that warehouse keeps no run values for
a measure case to read. The design document says what running this suite there needs.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import SolveResult
from tz_ps_expression_sql import find_unsupported_part
from tz_ps_expressions import parse_derived_value
from tz_ps_models import (
    RUN_VALUES_COLUMNS,
    TIME_KEY,
    NetworkKey,
    ObjectKey,
    Parameter,
    RunAttempt,
    RunValueKind,
    SeriesIdentity,
    ValueKind,
    ValueQuery,
)
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import PyPSAFramework
from tz_ps_solver_support import open_connection, open_run_value_parts, write_run_values
from tz_ps_testing.expression_cases import (
    CARRIER_OF,
    SMALL_INPUTS_EMISSIONS,
    SMALL_INPUTS_GENERATORS,
    SMALL_INPUTS_TIMESTEPS,
    SMALL_INPUTS_WEIGHTS,
    SMALL_SOLVED_GENERATORS,
    SMALL_SOLVED_OBJECTIVE,
    SMALL_SOLVED_TIMESTEPS,
    SMALL_SOLVED_WEIGHTS,
)
from tz_ps_testing.expression_catalogue import ExpressionCase, Fixture, list_correctness_cases
from tz_ps_testing.expression_reference import (
    Grid,
    Reduction,
    Window,
    build_grid,
    build_groups,
    calculate_scalar,
    calculate_series,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    add_components,
    create_network,
    create_project,
    network_url,
    patch,
)
from tests.support.value_queries import write_snapshot_weightings
from tz_ps_conductor import grouped_values, value_queries
from tz_ps_conductor.dependencies import get_warehouse

_FRAMEWORK = PyPSAFramework()

_GAP = "NaN"

_OBJECTIVE_KEY = "objective"

_CARRIER = "carrier"

_GROUPED_CASE = "availability-by-carrier"
"""A read the compiled aggregate cannot answer as one number, so the grouped plan answers
a figure for each carrier and the answer limit guards it."""

_TOO_LARGE = "query-too-large"

_COMPILED_COUNT = 36
"""How many catalogue cases the compiled aggregate answers. It is the count and not a
floor, so a change that moves any case onto the grouped plan fails here and is read rather
than absorbed."""


@pytest.fixture
def small_inputs(in_process_client: TestClient) -> TestClient:
    """Seven generators over four snapshots of unequal weight: four store an availability,
    one stores none, one stores a series with a gap, and one stores nothing but gaps."""
    _expect_ok(create_project(in_process_client))
    _expect_ok(create_network(in_process_client, timesteps=SMALL_INPUTS_TIMESTEPS))
    buses = ({"component_type": "Bus", "name": name} for name in ("b1", "b2"))
    carriers = (
        {"component_type": "Carrier", "name": name, "co2_emissions": emissions}
        for name, emissions in SMALL_INPUTS_EMISSIONS.items()
    )
    generators = (
        {
            "component_type": "Generator",
            "name": held.name,
            "carrier": held.carrier,
            "bus": held.bus,
            "marginal_cost": held.marginal_cost,
            "p_nom": held.p_nom,
            "capital_cost": held.capital_cost,
        }
        for held in SMALL_INPUTS_GENERATORS
    )
    for response in add_components(in_process_client, (*buses, *carriers, *generators)):
        _expect_ok(response)
    stored = {
        held.name: [_GAP if value is None else value for value in held.availability]
        for held in SMALL_INPUTS_GENERATORS
        if held.availability is not None
    }
    _expect_ok(
        patch(in_process_client, f"{network_url()}/series", {"generators": {"p_max_pu": stored}})
    )
    write_snapshot_weightings(in_process_client, SMALL_INPUTS_WEIGHTS)
    return in_process_client


@pytest.fixture
def small_solved(in_process_client: TestClient) -> TestClient:
    """Three generators whose outputs and measure rows are declared, not solved, so a
    reference can state the expected answer of a formula that reads a result."""
    _expect_ok(create_project(in_process_client))
    _expect_ok(create_network(in_process_client, timesteps=SMALL_SOLVED_TIMESTEPS))
    buses = ({"component_type": "Bus", "name": name} for name in ("VIC", "SA"))
    carriers = (
        {"component_type": "Carrier", "name": name}
        for name in {held.carrier for held in SMALL_SOLVED_GENERATORS}
    )
    generators = (
        {
            "component_type": "Generator",
            "name": held.name,
            "carrier": held.carrier,
            "bus": held.bus,
            "p_nom": held.capacity,
        }
        for held in SMALL_SOLVED_GENERATORS
    )
    for response in add_components(in_process_client, (*buses, *carriers, *generators)):
        _expect_ok(response)
    write_snapshot_weightings(in_process_client, SMALL_SOLVED_WEIGHTS)
    _write_declared_results()
    return in_process_client


def _write_declared_results() -> None:
    """The outputs and the measure rows a solve would have written, authored straight
    through the warehouse so no solver runs and every number stays declared."""
    key = NetworkKey(project=PROJECT, name=NETWORK)
    networks = get_warehouse().networks
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/declared/0/output/topology.json"),
        series=ObjectKey("handover/declared/0/output/series.parquet"),
        run_values=ObjectKey("handover/declared/0/output/run-values.parquet"),
    )
    write_solved_handover(
        handover,
        timesteps=SMALL_SOLVED_TIMESTEPS,
        metadata={_OBJECTIVE_KEY: SMALL_SOLVED_OBJECTIVE},
        statics=[
            _build_optimal_capacity(held.name, held.optimal_capacity)
            for held in SMALL_SOLVED_GENERATORS
        ],
        series={
            SeriesIdentity("Generator", held.name, attribute): list(values)
            for held in SMALL_SOLVED_GENERATORS
            for attribute, values in (("p", held.dispatch), ("q", held.reactive))
        },
        framework_name=_FRAMEWORK.name,
    )
    rows = [
        (
            RunValueKind.MEASURE.value,
            "supply",
            "Generator",
            held.name,
            None,
            step,
            held.supply[step],
        )
        for held in SMALL_SOLVED_GENERATORS
        for step in range(len(SMALL_SOLVED_TIMESTEPS))
    ]
    with (
        open_connection(handover, None) as connection,
        open_run_value_parts(connection, None) as parts,
    ):
        parts.write_part(pd.DataFrame(rows, columns=list(RUN_VALUES_COLUMNS)))
        write_run_values(handover, parts, ["supply"])
    networks.update(
        key,
        SolveResult(RunAttempt(run_id="run-declared", attempt_id="job-declared"), handover),
        "declared results",
        parent_version_id=networks.get_record(key).version.version_id,
    )


def _build_optimal_capacity(component_name: str, value: float) -> dict[str, Any]:
    """``p_nom_opt`` as the one static a solve writes. Only an output of the framework
    reaches the stored version, so an input written here would be dropped."""
    held = Parameter(attribute="p_nom_opt", values=(value,), value_kind=ValueKind.CONSTANT)
    return {
        "component_type": "Generator",
        "component_name": component_name,
        **held.model_dump(mode="json"),
    }


def _expect_ok(response: Any) -> None:
    assert response.is_success, f"{response.request.url} answered {response.text}"


def _query(client: TestClient, body: Mapping[str, Any]) -> Any:
    return client.post(f"{network_url()}/values:query", json=body)


def _is_formula_answerable_in_storage(case: ExpressionCase) -> bool:
    """Whether the compiled aggregate can answer the case's formula. The request's shape is
    the other half, which ``is_shape_answerable_as_one_number`` answers."""
    return find_unsupported_part(parse_derived_value(case.expression), _FRAMEWORK) is None


def _calculate_expected(case: ExpressionCase) -> dict[tuple[str | None, ...], list[float | None]]:
    reference = case.reference
    assert reference is not None
    weights = _read_weights(case) if reference.hours is not None else (1.0,)
    hours = 1 if reference.hours is None else reference.hours
    if _CARRIER in case.request.group_by:
        return _calculate_expected_by_carrier(case, weights, hours)
    grid = build_grid(reference.cell, reference.components, len(weights))
    if reference.reduction is not None:
        return {(): [calculate_scalar(grid, weights, reference.reduction, hours)]}
    return {(): _calculate_one_series(case, grid, weights, hours)}


def _calculate_expected_by_carrier(
    case: ExpressionCase, weights: tuple[float, ...], hours: int
) -> dict[tuple[str | None, ...], list[float | None]]:
    reference = case.reference
    assert reference is not None
    grouped = build_groups(reference.components, CARRIER_OF)
    return {
        (label,): _calculate_one_series(
            case, build_grid(reference.cell, names, len(weights)), weights, hours
        )
        for label, names in grouped.items()
    }


def _calculate_one_series(
    case: ExpressionCase, grid: Grid, weights: Sequence[float], hours: int
) -> list[float | None]:
    return calculate_series(
        grid,
        weights,
        Reduction(case.request.aggregate, case.request.over_time, hours),
        _build_window(case),
        by_time=_is_by_time(case),
    )


def _read_weights(case: ExpressionCase) -> tuple[float, ...]:
    """The snapshot weights of the fixture the case reads."""
    held = SMALL_SOLVED_WEIGHTS if case.fixture is Fixture.SMALL_SOLVED else SMALL_INPUTS_WEIGHTS
    return tuple(held)


def _is_by_time(case: ExpressionCase) -> bool:
    return TIME_KEY in case.request.group_by


def _count_steps(case: ExpressionCase) -> int:
    return len(_read_weights(case))


def _list_expected_starts(case: ExpressionCase) -> list[int] | None:
    """The timestep each value of a by-time answer belongs to, or None where the answer has
    no time axis."""
    if not _is_by_time(case):
        return None
    window = _build_window(case)
    if window.bucket_starts is not None:
        return list(window.bucket_starts)
    return list(window.build_step_range(_count_steps(case)))


def _build_window(case: ExpressionCase) -> Window:
    return Window(case.request.offset, case.request.limit, case.request.bucket_starts)


def _read_answer(answer: Mapping[str, Any]) -> dict[tuple[str | None, ...], list[float | None]]:
    """The answer by group label, whichever shape the keys give it."""
    keys = answer["keys"]
    series = answer["series"]
    if not keys:
        assert len(series) == 1, f"a grouped answer carries {len(series)} series and no key"
        return {(): list(series[0]["values"])}
    labels = keys[0]["values"]
    assert len(set(labels)) == len(labels), f"the answer names one group twice: {labels}"
    if answer["time"] is not None and answer["time"]["starts"] is not None:
        for held in series:
            assert len(held["groups"]) == len(keys), (
                f"a series names {len(held['groups'])} groups and the answer carries "
                f"{len(keys)} keys"
            )
            index = held["groups"][0]
            # Read rather than indexed: a negative index would answer the label at the
            # other end of the list, and the series would compare against the wrong group.
            assert 0 <= index < len(labels), f"a series names the group at {index}"
        grouped = [(labels[held["groups"][0]],) for held in series]
        assert len(set(grouped)) == len(grouped), f"two series carry one group: {grouped}"
        return {label: list(held["values"]) for label, held in zip(grouped, series, strict=True)}
    assert len(series) == 1, f"an answer with no time axis carries {len(series)} series"
    values = series[0]["values"]
    assert len(values) == len(labels), f"{len(values)} values carry {len(labels)} labels"
    return {(label,): [values[position]] for position, label in enumerate(labels)}


def _assert_matches(
    expected: Mapping[tuple[str | None, ...], Sequence[float | None]],
    found: Mapping[tuple[str | None, ...], Sequence[float | None]],
    case_id: str,
) -> None:
    assert set(found) == set(expected), (
        f"{case_id}: the answer holds the groups {sorted(map(str, found))} and the "
        f"reference {sorted(map(str, expected))}"
    )
    for label, values in expected.items():
        assert found[label] == pytest.approx(list(values)), f"{case_id} at group {label}"


_CASES = list_correctness_cases()


def _expect_the_reference(client: TestClient, case: ExpressionCase) -> None:
    response = _query(client, case.request.build_body(case.expression))

    assert response.status_code == 200, f"{case.case_id}: {response.text}"
    answer = response.json()
    _expect_the_axes(answer, case)
    _assert_matches(_calculate_expected(case), _read_answer(answer), case.case_id)


def _expect_the_axes(answer: Mapping[str, Any], case: ExpressionCase) -> None:
    """The right numbers on the wrong axes are a wrong answer, so the group key each label
    belongs to, and the absence of a time axis, are checked as the numbers are."""
    expected_keys = [key for key in case.request.group_by if key != TIME_KEY]
    assert [key["by"] for key in answer["keys"]] == expected_keys, case.case_id
    expected_starts = _list_expected_starts(case)
    held = answer["time"]
    if expected_starts is None:
        # A read that reduced over time still answers its window and its reduction under
        # `time`, and says it kept no time axis by answering no starts.
        assert held is None or held["starts"] is None, case.case_id
        return
    assert held["starts"] == expected_starts, case.case_id


@pytest.mark.parametrize("case", _CASES, ids=[case.case_id for case in _CASES])
def test_a_catalogue_case_answers_the_reference(
    request: pytest.FixtureRequest, case: ExpressionCase
) -> None:
    # Arrange
    client = request.getfixturevalue(case.fixture.value)

    # Act and assert
    _expect_the_reference(client, case)


def _is_answered_as_one_number(case: ExpressionCase) -> bool:
    """The route's own two conditions, called rather than copied: a second copy of them
    would drift, and the list it builds would then name the wrong cases."""
    return _is_formula_answerable_in_storage(
        case
    ) and value_queries.is_shape_answerable_as_one_number(case.request.build_query(case.expression))


_COMPILED_CASES = [case for case in _CASES if _is_answered_as_one_number(case)]


def test_the_catalogue_holds_the_cases_the_compiled_aggregate_answers() -> None:
    """The test below is parametrized over these cases, so an empty list would leave the
    compiled path with no test at all and nothing would say so."""
    assert len(_COMPILED_CASES) == _COMPILED_COUNT, (
        f"{len(_COMPILED_CASES)} of {len(_CASES)} cases reach the compiled aggregate"
    )


@pytest.mark.parametrize("case", _COMPILED_CASES, ids=[case.case_id for case in _COMPILED_CASES])
def test_a_scalar_case_is_answered_by_the_compiled_aggregate(
    request: pytest.FixtureRequest, case: ExpressionCase, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The answer alone does not say which path produced it, so this counts the reads the
    compiled aggregate did."""
    # Arrange
    client = request.getfixturevalue(case.fixture.value)
    count_reads = _count_the_compiled_reads(monkeypatch, case.expression)

    # Act
    _expect_the_reference(client, case)

    # Assert
    assert count_reads() == 1, f"{case.case_id} was answered by the grouped plan"


def test_a_grouped_case_is_refused_rather_than_answered_past_the_number_limit(
    small_inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A case the compiled aggregate cannot answer as one number answers a figure for each
    group, and the answer limit is what stops that answer growing without bound. One case
    proves the guard."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 0)
    case = _get_case(_GROUPED_CASE)

    # Act
    response = _query(small_inputs, case.request.build_body(case.expression))

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"].endswith(_TOO_LARGE), response.text


def _get_case(case_id: str) -> ExpressionCase:
    found = [case for case in _CASES if case.case_id == case_id]
    assert found, f"{case_id} is not a correctness case"
    return found[0]


def _count_the_compiled_reads(
    monkeypatch: pytest.MonkeyPatch, expression: str
) -> Callable[[], int]:
    """Counts the reads of ``expression`` alone. The patch is process-wide, and a tidy-up
    job's part of another test reads on a daemon thread that outlives it, so counting every
    read counts that one too."""
    reads = 0
    answer_from_storage = value_queries._read_aggregate_groups

    def count_and_read(plan: Any, query: ValueQuery, read_aggregate: Any) -> Any:
        nonlocal reads
        if query.expression == expression:
            reads += 1
        return answer_from_storage(plan, query, read_aggregate)

    monkeypatch.setattr(value_queries, "_read_aggregate_groups", count_and_read)
    return lambda: reads
