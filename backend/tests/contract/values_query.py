from __future__ import annotations

import json
import weakref
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import ExitStack
from typing import Any

import duckdb
import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from tz_ps_datawarehouse import SolveResult
from tz_ps_duckdb_filesystem import RUN_VALUES_URL, SERIES_URL, StoredObjectFileSystem
from tz_ps_expression_sql import UnsupportedPart
from tz_ps_expressions import calculate_derived_value
from tz_ps_models import NetworkKey, ObjectKey, RunAttempt
from tz_ps_models.expressions import Cells
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.paths import REPOSITORY
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    URL_TOKENS,
    add_components,
    build_client_on,
    create_network,
    create_project,
    network_url,
    patch,
    poll_until_terminal,
    post,
    put,
)
from tz_ps_conductor import Network, Project, grouped_values, value_queries
from tz_ps_conductor.dependencies import get_evaluation_lock, get_warehouse
from tz_ps_conductor.derived_value_results import VersionValues

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_SNAPSHOTS = ("s0", "s1", "s2", "s3")
_WEIGHTS = [1.0, 2.0, 3.0, 2.0]
_THREE_NODE_WEIGHTS = [1.0, 3.0, 2.0]
_GENERATORS = (
    ("g1", "gas", "b1", 10.0, [1.0, 0.5, 0.5, 0.0]),
    ("g2", "wind", "b1", 20.0, [0.5, 0.5, 1.0, 1.0]),
    ("g3", "wind", "b2", 30.0, [0.0, 0.2, 0.4, 1.0]),
    ("g4", "solar", "b2", 5.0, None),
)
_AVAILABLE = "Generator.marginal_cost * Generator.p_max_pu"
"""Per generator and snapshot: g1 10 5 5 0, g2 10 10 20 20, g3 0 6 12 30, g4 5 5 5 5."""

_DIVIDED = "Generator.marginal_cost / Generator.p_max_pu"
"""g1 holds a p_max_pu of zero at the last snapshot and g3 at the first, so a division by
it refuses the formula unless a condition leaves those two cells out."""


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


@pytest.fixture
def inputs(client: TestClient) -> TestClient:
    """An unsolved network of four generators over four snapshots of unequal weight."""
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, timesteps=_SNAPSHOTS))
    buses = ({"component_type": "Bus", "name": name} for name in ("b1", "b2"))
    generators = (
        {
            "component_type": "Generator",
            "name": name,
            "carrier": carrier,
            "bus": bus,
            "marginal_cost": cost,
            "p_nom": cost,
            "capital_cost": cost,
        }
        for name, carrier, bus, cost, _ in _GENERATORS
    )
    for response in add_components(client, (*buses, *generators)):
        _expect_ok(response)
    series = {name: values for name, _, _, _, values in _GENERATORS if values is not None}
    _expect_ok(patch(client, f"{network_url()}/series", {"generators": {"p_max_pu": series}}))
    _write_weightings(client, _WEIGHTS)
    return client


@pytest.fixture
def solved(client: TestClient) -> str:
    """The three-node network solved on snapshots of unequal weight, with no carrier on
    sa_gas; answers the run id."""
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, timesteps=THREE_NODE_TIMESTEPS))
    bodies: list[dict[str, Any]] = []
    series: dict[str, dict[str, dict[str, Any]]] = {}
    for held in build_three_node_components():
        component = {
            key: value
            for key, value in held.items()
            if not (held["name"] == "sa_gas" and key == "carrier")
        }
        token = URL_TOKENS[component["component_type"]]
        for attribute, value in component.items():
            if isinstance(value, list):
                series.setdefault(token, {}).setdefault(attribute, {})[component["name"]] = value
        bodies.append(
            {key: value for key, value in component.items() if not isinstance(value, list)}
        )
    for response in add_components(client, tuple(bodies)):
        _expect_ok(response)
    _expect_ok(patch(client, f"{network_url()}/series", series))
    _write_weightings(client, _THREE_NODE_WEIGHTS)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return run_id


def _write_weightings(client: TestClient, weights: list[float]) -> None:
    body = {"weightings": {name: weights for name in ("objective", "generators", "stores")}}
    _expect_ok(put(client, f"{network_url()}/snapshot-weightings", body))


def _query(client: TestClient, body: Mapping[str, Any], version: str | None = None) -> Any:
    url = f"{network_url()}/values:query" + ("" if version is None else f"?version={version}")
    return client.post(url, json=body)


def _query_in_storage(
    client: TestClient, body: Mapping[str, Any], monkeypatch: pytest.MonkeyPatch
) -> Any:
    """A request only the compiled path can answer: one cell is over the limit the engine's
    path meets, so a 200 proves storage worked the formula out and not the engine. The
    limit goes back, so a later request of the same test reaches the engine."""
    held = grouped_values.MAX_QUERY_CELLS
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)
    answer = _query(client, body)
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", held)
    return answer


def _answer(client: TestClient, body: Mapping[str, Any]) -> dict[str, Any]:
    response = _query(client, body)
    assert response.status_code == 200, response.text
    answer: dict[str, Any] = response.json()
    rooted = {"$ref": "#/components/schemas/GroupedValues", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(answer)
    return answer


def _expect_ok(response: Any) -> None:
    assert response.is_success, f"{response.request.url} answered {response.text}"


def _assert_problem(response: Any, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def _series(answer: Mapping[str, Any]) -> list[Any]:
    return [(held["groups"], held["values"]) for held in answer["series"]]


@pytest.mark.parametrize(
    ("body", "series"),
    [
        pytest.param({"over_time": "sum"}, [([], [313.0])], id="no-keys-summed-over-time"),
        pytest.param({}, [([], [313.0 / 8.0])], id="no-keys-a-power-averaged-over-time"),
        pytest.param(
            {"group_by": ["time"]}, [([], [25.0, 26.0, 42.0, 55.0])], id="by-time-each-snapshot"
        ),
        pytest.param(
            {"group_by": ["time"], "over_time": "sum"},
            [([], [25.0, 52.0, 126.0, 110.0])],
            id="by-time-summed-by-the-weighting",
        ),
        pytest.param(
            {
                "group_by": ["time", "carrier"],
                "aggregate": "max",
                "time": {"bucket_starts": [0, 2]},
            },
            [([0], [10.0, 24.0]), ([1], [5.0, 5.0]), ([2], [20.0 / 3.0, 3.0])],
            id="by-time-and-carrier-max-in-buckets",
        ),
        pytest.param(
            {"group_by": ["carrier"], "aggregate": "mean", "over_time": "sum"},
            [([], [119.0, 40.0, 35.0])],
            id="by-carrier-mean",
        ),
        pytest.param(
            {
                "group_by": ["time", "bus", "carrier"],
                "over_time": "sum",
                "time": {"bucket_starts": [0]},
            },
            [([0, 0], [130.0]), ([0, 2], [35.0]), ([1, 0], [108.0]), ([1, 1], [40.0])],
            id="three-keys",
        ),
        pytest.param(
            {
                "group_by": ["carrier"],
                "over_time": "sum",
                "limits": {"carrier": {"count": 1, "other": True}},
            },
            [([], [238.0, 75.0])],
            id="a-limit-with-other",
        ),
        pytest.param(
            {"group_by": ["carrier"], "over_time": "sum", "limits": {"carrier": {"count": 1}}},
            [([], [238.0])],
            id="a-limit-without-other",
        ),
        pytest.param(
            {"group_by": ["time"], "aggregate": "min", "time": {"offset": 1, "limit": 2}},
            [([], [5.0, 5.0])],
            id="a-window-min",
        ),
    ],
)
def test_a_formula_of_inputs_groups_combines_and_reduces_to_known_numbers(
    inputs: TestClient, body: dict[str, Any], series: list[tuple[list[int], list[float]]]
) -> None:
    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, **body})

    # Assert
    assert _series(answer) == [(groups, pytest.approx(values)) for groups, values in series]


def test_the_keys_name_the_groups_largest_first_and_say_what_the_limit_left_out(
    inputs: TestClient,
) -> None:
    # Act
    answer = _answer(
        inputs,
        {
            "expression": _AVAILABLE,
            "group_by": ["time", "carrier"],
            "limits": {"carrier": {"count": 2, "other": True}},
        },
    )

    # Assert
    assert answer["keys"] == [
        {"by": "carrier", "values": ["wind", "gas"], "total": 3, "has_other": True}
    ]
    assert answer["time"] == {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": [0, 1, 2, 3]}
    assert answer["varies_over_time"] is True
    assert answer["component_types"] == ["Generator"]
    assert answer["unit"] is None


def test_split_by_sign_answers_the_negative_contributions_apart(inputs: TestClient) -> None:
    # Act
    answer = _answer(
        inputs,
        {"expression": f"{_AVAILABLE} - 8", "group_by": ["time"], "split_by_sign": True},
    )

    # Assert
    assert answer["series"] == [
        {"groups": [], "values": [4.0, 2.0, 16.0, 34.0], "negative": [-11.0, -8.0, -6.0, -11.0]}
    ]


def test_a_group_holding_an_unbounded_value_answers_it_as_infinity(inputs: TestClient) -> None:
    # Arrange
    unbounded = {"g4": ["Infinity"] * len(_SNAPSHOTS)}
    _expect_ok(patch(inputs, f"{network_url()}/series", {"generators": {"p_max_pu": unbounded}}))

    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, "group_by": ["carrier"]})

    # Assert
    solar = answer["keys"][0]["values"].index("solar")
    assert answer["series"][0]["values"][solar] == "Infinity"


def test_a_formula_of_inputs_answers_on_an_unsolved_version_with_no_run(
    inputs: TestClient,
) -> None:
    # Act
    answer = _answer(inputs, {"expression": "Generator.capital_cost", "group_by": ["carrier"]})

    # Assert
    assert answer["results_run_id"] is None
    assert answer["unit"] == "currency/MW"
    assert answer["time"] is None
    assert _series(answer) == [([], [50.0, 10.0, 5.0])]


def test_a_formula_reading_a_result_on_an_unsolved_version_answers_409(
    inputs: TestClient,
) -> None:
    # Act
    response = _query(inputs, {"expression": "Generator.p"})

    # Assert
    _assert_problem(response, 409, "network-not-solved")


def test_a_formula_with_no_keys_answers_what_the_language_sums_and_averages(
    client: TestClient, solved: str
) -> None:
    # Arrange
    formula = "Generator.p"
    derived = [
        {"name": "summed", "expression": f"sum({formula})"},
        {"name": "averaged", "expression": f"mean({formula})"},
    ]
    calculated = post(
        client, f"/api/runs/{solved}/derived-values:calculate", {"derived_values": derived}
    ).json()["derived_values"]

    # Act
    summed = _answer(client, {"expression": formula, "over_time": "sum"})
    averaged = _answer(client, {"expression": formula, "aggregate": "mean", "over_time": "mean"})

    # Assert
    assert summed["results_run_id"] == solved
    assert summed["series"][0]["values"] == [
        pytest.approx(calculated[0]["value"]["rows"][0]["total"])
    ]
    assert averaged["series"][0]["values"] == [
        pytest.approx(calculated[1]["value"]["rows"][0]["total"])
    ]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"group_by": ["carrier"]}, id="by-carrier"),
        pytest.param({"group_by": ["time", "carrier"]}, id="by-time-and-carrier"),
        pytest.param({"group_by": ["component"], "over_time": "mean"}, id="by-component-mean"),
        pytest.param({"group_by": ["control"]}, id="by-a-key-with-a-default"),
    ],
)
def test_a_plain_measure_answers_what_the_engine_answers_for_the_same_formula(
    client: TestClient, solved: str, body: dict[str, Any]
) -> None:
    # Act
    measure = _answer(client, {"expression": "supply(Generator)", **body})
    engine = _answer(client, {"expression": "supply(Generator) * 1", **body})

    # Assert
    assert measure["keys"] == engine["keys"]
    assert measure["time"] == engine["time"]
    assert measure["unit"] == "MWh"
    assert _series(measure) == [
        (groups, pytest.approx(values)) for groups, values in _series(engine)
    ]


def test_a_plain_measure_is_grouped_in_storage_and_not_counted_as_cells(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)
    body = {"group_by": ["carrier"]}

    # Act
    measure = _query(client, {"expression": "supply(Generator)", **body})
    engine = _query(client, {"expression": "supply(Generator) * 1", **body})

    # Assert
    assert measure.status_code == 200, measure.text
    _assert_problem(engine, 422, "query-too-large")


def test_a_scalar_formula_is_worked_out_in_storage_and_not_counted_as_cells(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A formula that states its own reduction answers however many values it reads, and
    the same formula without one still meets the limit."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)

    # Act
    compiled = _query(inputs, {"expression": f"sum({_AVAILABLE})"})
    engine = _query(inputs, {"expression": _AVAILABLE})

    # Assert
    assert compiled.status_code == 200, compiled.text
    _assert_problem(engine, 422, "query-too-large")


def test_a_scalar_formula_answers_what_the_engine_answers(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One formula, both ways: storage works it out, then the engine does, and the two
    answer the same number."""
    # Arrange
    body = {"expression": f"sum({_AVAILABLE})"}

    def refuse_every_plan(*_: object) -> UnsupportedPart:
        return UnsupportedPart("this test sends the formula to the engine", 0, 0)

    # Act
    compiled = _query_in_storage(inputs, body, monkeypatch)
    monkeypatch.setattr(value_queries, "build_aggregate_plan", refuse_every_plan)
    engine = _query(inputs, body)

    # Assert
    assert compiled.status_code == 200, compiled.text
    assert engine.status_code == 200, engine.text
    ((_, compiled_values),) = _series(compiled.json())
    ((_, engine_values),) = _series(engine.json())
    assert compiled_values == pytest.approx(engine_values)


def test_a_share_of_hours_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mean of a condition counts the hours it holds for, which is how a user asks what
    share of the time a plant runs. Storage works it out, so the cell limit never applies.

    The four generators hold a p_max_pu above 0.4 for 6, 8, 2 and 8 of the 8 weighted hours
    each, which is 24 of 32, so the share is 0.75. The same formula is refused when it must
    go to the engine, because that builds the whole grid.
    """
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)
    body = {"expression": "mean(Generator.p_max_pu > 0.4)"}

    def refuse_every_plan(*_: object) -> UnsupportedPart:
        return UnsupportedPart("this test sends the formula to the engine", 0, 0)

    # Act
    compiled = _query(inputs, body)
    monkeypatch.setattr(value_queries, "build_aggregate_plan", refuse_every_plan)
    engine = _query(inputs, body)

    # Assert
    assert compiled.status_code == 200, compiled.text
    _assert_problem(engine, 422, "query-too-large")
    ((_, shares),) = _series(compiled.json())
    assert shares == pytest.approx([0.75])


def test_a_scalar_formula_that_divides_by_zero_is_refused_as_an_invalid_formula(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """g1 holds a p_max_pu of zero at the last snapshot, and storage finds it. The refusal
    reaches the client in the form the engine's takes: the same status, the same problem
    and the same place in the text."""
    # Arrange
    text = f"sum({_DIVIDED})"

    # Act
    response = _query_in_storage(inputs, {"expression": text}, monkeypatch)

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    (error,) = problem["errors"]
    assert error["location"] == "body.expression"
    assert error["position"] == text.index("/")


def test_a_scalar_formula_whose_where_leaves_the_zero_divisor_out_answers_both_ways(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A condition inside the formula decides which cells the division reads, so neither
    path refuses it, and both answer the same number."""
    # Arrange
    body = {"expression": f"sum(where(Generator.p_max_pu > 0, {_DIVIDED}))"}

    def refuse_every_plan(*_: object) -> UnsupportedPart:
        return UnsupportedPart("this test sends the formula to the engine", 0, 0)

    # Act
    compiled = _query_in_storage(inputs, body, monkeypatch)
    monkeypatch.setattr(value_queries, "build_aggregate_plan", refuse_every_plan)
    engine = _query(inputs, body)

    # Assert
    assert compiled.status_code == 200, compiled.text
    assert engine.status_code == 200, engine.text
    ((_, compiled_values),) = _series(compiled.json())
    ((_, engine_values),) = _series(engine.json())
    assert compiled_values == pytest.approx(engine_values)


@pytest.mark.parametrize(
    "text",
    [
        "sum(supply(Generator))",
        "max(supply(Generator))",
        "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency))",
    ],
    ids=["sum", "max", "the co2 shape"],
)
def test_a_scalar_formula_over_a_measure_answers_what_the_engine_answers(
    client: TestClient, solved: str, text: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A solved version keeps its measures where the warehouse keeps run values, so this is
    the one check that the statement reads them from the file the solve wrote."""
    # Arrange
    body = {"expression": text}

    def refuse_every_plan(*_: object) -> UnsupportedPart:
        return UnsupportedPart("this test sends the formula to the engine", 0, 0)

    # Act
    compiled = _query_in_storage(client, body, monkeypatch)
    monkeypatch.setattr(value_queries, "build_aggregate_plan", refuse_every_plan)
    engine = _query(client, body)

    # Assert
    assert compiled.status_code == 200, compiled.text
    assert engine.status_code == 200, engine.text
    ((_, compiled_values),) = _series(compiled.json())
    ((_, engine_values),) = _series(engine.json())
    assert compiled_values == pytest.approx(engine_values)
    assert compiled_values != [0.0]


def test_a_scalar_formula_reads_no_series_into_memory(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def read_nothing(*_: object) -> None:
        raise AssertionError("a series was read into memory")

    monkeypatch.setattr(Project, "_read_result_series", read_nothing)

    # Act
    response = _query(inputs, {"expression": f"sum({_AVAILABLE})"})

    # Assert
    assert response.status_code == 200, response.text


def test_a_formula_over_the_limit_is_refused_before_any_series_is_read(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 4 + 4 * 4 - 1)

    def read_nothing(*_: object) -> None:
        raise AssertionError("a series was read")

    monkeypatch.setattr(Project, "_read_result_series", read_nothing)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_an_answer_of_more_numbers_than_the_limit_is_refused(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 15)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["time", "component"]})

    # Assert
    _assert_problem(response, 422, "query-too-large")


@pytest.mark.parametrize(
    ("body", "location"),
    [
        pytest.param({"group_by": ["colour"]}, "body.group_by", id="a-key-not-held"),
        pytest.param({"group_by": ["p_max_pu"]}, "body.group_by", id="a-key-over-time"),
        pytest.param({"group_by": ["carrier", "time"]}, "body.group_by", id="time-not-first"),
        pytest.param({"group_by": ["bus", "bus"]}, "body.group_by", id="a-repeated-key"),
        pytest.param(
            {"group_by": ["bus"], "limits": {"carrier": {"count": 1}}},
            "body.limits",
            id="a-limit-on-no-key",
        ),
        pytest.param(
            {"aggregate": "max", "split_by_sign": True}, "body.split_by_sign", id="split-max"
        ),
        pytest.param(
            {"group_by": ["time"], "time": {"bucket_starts": [1, 2]}},
            "body.time.bucket_starts",
            id="a-bucket-before-the-window",
        ),
        pytest.param({"time": {"offset": 2, "limit": 3}}, "body.time.limit", id="a-long-window"),
    ],
)
def test_a_query_the_network_refuses_answers_validation_failed_at_the_field(
    inputs: TestClient, body: dict[str, Any], location: str
) -> None:
    # Act
    response = _query(inputs, {"expression": _AVAILABLE, **body})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


def test_time_on_a_value_that_does_not_vary_answers_validation_failed(inputs: TestClient) -> None:
    # Act
    response = _query(inputs, {"expression": "Generator.capital_cost", "group_by": ["time"]})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.group_by"]


def test_a_formula_the_language_refuses_answers_its_message_at_the_expression(
    inputs: TestClient,
) -> None:
    # Act
    response = _query(inputs, {"expression": "Generator.no_such_attribute"})

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    (error,) = problem["errors"]
    assert error["location"] == "body.expression"
    assert error["position"] == 10


def test_the_answer_carries_its_version_as_the_etag(inputs: TestClient) -> None:
    # Act
    response = _query(inputs, {"expression": _AVAILABLE})

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers["ETag"] == f'"{response.json()["version_id"]}"'


def test_a_measure_with_no_selection_is_counted_as_every_component_it_covers(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)

    # Act
    response = _query(client, {"expression": "supply() * 1"})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_built_in_is_counted_by_the_grids_it_reads(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 2 * generators * snapshots - 1)

    # Act
    response = _query(client, {"expression": "curtailment(Generator)"})

    # Assert
    _assert_problem(response, 422, "query-too-large")


@pytest.mark.parametrize(
    ("body", "entered"),
    [
        pytest.param({"group_by": ["carrier"]}, 0, id="summed-in-storage"),
        pytest.param({"group_by": ["carrier"], "over_time": "mean"}, 1, id="by-step-in-storage"),
        pytest.param({"group_by": ["component"], "over_time": "mean"}, 1, id="by-step-in-engine"),
    ],
)
def test_a_measure_read_over_time_is_worked_out_under_the_lock(
    client: TestClient, solved: str, body: dict[str, Any], entered: int
) -> None:
    # Arrange
    lock = _CountedLock()
    client.app.dependency_overrides[get_evaluation_lock] = lambda: lock  # type: ignore[attr-defined]

    # Act
    response = _query(client, {"expression": "supply(Generator)", **body})

    # Assert
    assert response.status_code == 200, response.text
    assert lock.entered == entered


def test_a_measure_read_from_storage_over_time_is_counted_before_it_is_read(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", generators * snapshots - 1)

    def read_nothing(*_: object) -> None:
        raise AssertionError("the run values were read")

    monkeypatch.setattr(VersionValues, "read_run_values", read_nothing)

    # Act
    response = _query(
        client, {"expression": "supply(Generator)", "over_time": "mean", "group_by": ["carrier"]}
    )

    # Assert
    _assert_problem(response, 422, "query-too-large")


class _CountedLock:
    def __init__(self, on_exit: Callable[[], None] = lambda: None) -> None:
        self.entered = 0
        self._on_exit = on_exit

    def __enter__(self) -> None:
        self.entered += 1

    def __exit__(self, *_: object) -> None:
        self._on_exit()


def test_a_mean_of_opex_is_counted_with_its_start_up_and_shut_down_grids(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 5 * generators * snapshots - 1)

    # Act
    response = _query(client, {"expression": "mean(opex(Generator))"})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_measure_of_one_named_component_has_no_component_key(
    client: TestClient, solved: str
) -> None:
    # Act
    response = _query(
        client, {"expression": 'supply(Generator["sa_solar"])', "group_by": ["component"]}
    )

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.group_by"]


def test_split_by_sign_on_a_measure_is_worked_out_component_by_component(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", 1)

    # Act
    response = _query(client, {"expression": "supply(Generator)", "split_by_sign": True})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_yes_no_key_on_a_measure_reads_as_the_engine_reads_it(
    client: TestClient, solved: str
) -> None:
    # Act
    answer = _answer(client, {"expression": "supply(Generator)", "group_by": ["p_nom_extendable"]})

    # Assert
    assert answer["keys"][0]["values"] == ["True", "False"]


def test_a_measure_with_no_selection_refuses_a_key_its_components_do_not_hold(
    client: TestClient, solved: str
) -> None:
    # Act
    response = _query(client, {"expression": "supply()", "group_by": ["colour"]})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.group_by"]


def test_a_measure_with_no_selection_names_the_types_that_hold_it(
    client: TestClient, solved: str
) -> None:
    # Act
    answer = _answer(client, {"expression": "supply()"})

    # Assert
    assert answer["component_types"] == ["Generator", "Link", "Load", "Store"]


def test_a_formula_neither_a_power_nor_an_energy_over_time_is_refused(
    client: TestClient, solved: str
) -> None:
    # Act
    response = _query(
        client, {"expression": "Generator.p / supply(Generator)", "over_time": "mean"}
    )

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")


def test_a_filter_the_language_refuses_answers_its_message_at_the_expression(
    inputs: TestClient,
) -> None:
    # Act
    response = _query(inputs, {"expression": 'Generator[carreir="wind"].marginal_cost'})

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    assert [error["location"] for error in problem["errors"]] == ["body.expression"]


def test_a_capacity_before_a_solve_answers_its_input(inputs: TestClient) -> None:
    # Act
    answer = _answer(inputs, {"expression": "Generator.p_nom", "group_by": ["carrier"]})

    # Assert
    assert answer["results_run_id"] is None
    assert _series(answer) == [([], [50.0, 10.0, 5.0])]


def test_a_measure_before_a_solve_answers_409(inputs: TestClient) -> None:
    # Act
    response = _query(inputs, {"expression": "supply(Generator)"})

    # Assert
    _assert_problem(response, 409, "network-not-solved")


@pytest.mark.parametrize(
    ("body", "location"),
    [
        pytest.param(
            {"expression": "Generator.capital_cost", "time": {"offset": 1}},
            "body.time",
            id="a-window-on-a-value-that-does-not-vary",
        ),
        pytest.param(
            {"expression": _AVAILABLE, "time": {"bucket_starts": [0, 2]}},
            "body.time.bucket_starts",
            id="buckets-with-no-time-key",
        ),
    ],
)
def test_a_time_option_the_query_cannot_use_answers_validation_failed(
    inputs: TestClient, body: dict[str, Any], location: str
) -> None:
    # Act
    response = _query(inputs, body)

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


@pytest.mark.parametrize(
    "body",
    [pytest.param({"group_by": ["component"]}, id="by-component"), pytest.param({}, id="no-keys")],
)
def test_a_measure_answers_the_components_it_holds_no_value_for_as_the_engine_does(
    client: TestClient, solved: str, body: dict[str, Any]
) -> None:
    # Act
    measure = _answer(client, {"expression": "optimal_capacity(Load)", **body})
    engine = _answer(client, {"expression": "optimal_capacity(Load) * 1", **body})

    # Assert
    assert measure["keys"] == engine["keys"]
    assert measure["series"] == engine["series"]
    assert measure["component_types"] == engine["component_types"]


def test_opex_outside_a_mean_is_counted_as_one_grid(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_QUERY_CELLS", generators * snapshots)

    # Act
    response = _query(client, {"expression": "opex(Generator) * 1"})

    # Assert
    assert response.status_code == 200, response.text


def test_a_numeric_attribute_is_not_a_key(inputs: TestClient) -> None:
    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["capital_cost"]})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.group_by"]


def test_a_reference_through_a_step_answers_the_unit_of_the_attribute_it_reaches(
    inputs: TestClient,
) -> None:
    # Act
    answer = _answer(inputs, {"expression": "Generator.bus.v_nom"})

    # Assert
    assert answer["unit"] == "kV"


@pytest.mark.calliope
def test_a_key_a_calliope_tech_node_inherits_from_its_tech_reads_as_the_engine_reads_it(
    client: TestClient,
) -> None:
    # Arrange
    import tz_ps_calliope  # noqa: F401, PLC0415

    network = Network(name=NETWORK, framework="calliope")
    network.timesteps = list(_CALLIOPE_TIMESTEPS)
    network.add_component("Node", "region1")
    network.add_component(
        "Tech",
        "ccgt",
        base_tech="supply",
        source_unit="per_cap",
        **{"carrier_out[carriers=power]": True},
    )
    network.add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1")
    Project.create(PROJECT).save_network(network, title="inputs")
    _publish_supply("calliope", _CALLIOPE_TIMESTEPS, "TechNode", "ccgt@region1", "region1")

    # Act
    measure = _answer(client, {"expression": "supply(TechNode)", "group_by": ["source_unit"]})
    engine = _answer(client, {"expression": "supply(TechNode) * 1", "group_by": ["source_unit"]})

    # Assert
    assert engine["keys"][0]["values"] == ["per_cap"]
    assert measure["keys"] == engine["keys"]


_CALLIOPE_TIMESTEPS = ("2020-01-01T00:00:00", "2020-01-01T01:00:00")


def _publish_supply(
    framework: str, timesteps: Sequence[str], component_type: str, name: str, bus: str
) -> None:
    """A solve's result written straight to the warehouse: one component's supply, 1 then 2."""
    store = InMemoryObjectStore()
    prefix = "handover/job-1/0/output"
    handover = NetworkHandover(
        store,
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
        run_values=ObjectKey(f"{prefix}/run_values.parquet"),
    )
    document = {
        "name": NETWORK,
        "project_name": PROJECT,
        "framework_name": framework,
        "status": "succeeded",
        "metadata": {},
        "timesteps": list(timesteps),
        "parameters": [],
    }
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    rows: list[tuple[int | None, float]] = [
        (index, float(index + 1)) for index in range(len(timesteps))
    ]
    rows.append((None, sum(value for _, value in rows)))
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        connection.execute(
            "CREATE TABLE solved (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.execute(f"COPY solved TO '{SERIES_URL}' (FORMAT PARQUET)")
        connection.execute(
            "CREATE TABLE run_values (kind VARCHAR, name VARCHAR, component_type VARCHAR, "
            "component_name VARCHAR, bus VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany(
            "INSERT INTO run_values VALUES ('measure', 'supply', ?, ?, ?, ?, ?)",
            [(component_type, name, bus, index, value) for index, value in rows],
        )
        connection.execute(
            f"COPY run_values TO '{RUN_VALUES_URL}' "
            "(FORMAT PARQUET, KV_METADATA {computed_measures: 'supply'})"
        )
    key = NetworkKey(project=PROJECT, name=NETWORK)
    networks = get_warehouse().networks
    networks.update(
        key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
        "results",
        parent_version_id=networks.get_record(key).version.version_id,
    )


def test_a_value_over_time_on_a_network_with_no_snapshots_answers_no_value(
    client: TestClient,
) -> None:
    # Arrange
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, timesteps=()))
    added = (
        {"component_type": "Bus", "name": "b1"},
        {"component_type": "Generator", "name": "g1", "bus": "b1"},
    )
    for response in add_components(client, added):
        _expect_ok(response)

    # Act
    answer = _answer(client, {"expression": "Generator.p_max_pu"})

    # Assert
    assert _series(answer) == [([], [None])]


@pytest.mark.parametrize(
    ("body", "series"),
    [
        pytest.param({}, [([], [None])], id="no-keys-answers-one-null"),
        pytest.param({"group_by": ["carrier"]}, [], id="by-carrier-answers-no-series"),
    ],
)
def test_a_selection_that_matches_nothing_answers_alike_on_both_paths(
    client: TestClient, solved: str, body: dict[str, Any], series: list[Any]
) -> None:
    # Act
    measure = _answer(client, {"expression": 'optimal_capacity(Generator[carrier="none"])', **body})
    engine = _answer(client, {"expression": 'Generator[carrier="none"].p_nom', **body})

    # Assert
    for answer in (measure, engine):
        assert _series(answer) == series
        assert answer["component_types"] == []


def test_a_derived_values_save_keeps_the_run_whose_results_the_formula_reads(
    client: TestClient, solved: str
) -> None:
    # Arrange
    derived = {"derived_values": [{"name": "dispatch", "expression": "sum(Generator.p)"}]}
    _expect_ok(put(client, f"{network_url()}/derived-values", derived))

    # Act
    answer = _answer(client, {"expression": "Generator.p"})

    # Assert
    assert answer["results_run_id"] == solved


@pytest.mark.parametrize(
    ("body", "status"),
    [
        pytest.param({}, 200, id="answered"),
        pytest.param({"time": {"offset": 0, "limit": 10_000}}, 422, id="refused-after-the-grid"),
    ],
)
def test_the_grid_is_released_before_the_evaluation_lock(
    client: TestClient,
    solved: str,
    monkeypatch: pytest.MonkeyPatch,
    body: dict[str, Any],
    status: int,
) -> None:
    # Arrange
    held: list[weakref.ref[Cells]] = []

    def calculate(*arguments: Any) -> Cells:
        cells = calculate_derived_value(*arguments)
        held.append(weakref.ref(cells))
        return cells

    monkeypatch.setattr(value_queries, "calculate_derived_value", calculate)
    released: list[bool] = []
    lock = _CountedLock(on_exit=lambda: released.append(held[-1]() is None))
    client.app.dependency_overrides[get_evaluation_lock] = lambda: lock  # type: ignore[attr-defined]

    # Act
    response = _query(client, {"expression": "Generator.p", "group_by": ["carrier"], **body})

    # Assert
    assert response.status_code == status, response.text
    assert released == [True]
