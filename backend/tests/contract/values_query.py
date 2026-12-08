from __future__ import annotations

import gc
import json
import shutil
import threading
import weakref
from collections.abc import Iterator, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import dataclass, field, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import anyio
import duckdb
import numpy as np
import orjson
import pytest
import yaml
from dbos import DBOS, WorkflowStatusString
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from starlette.types import Message, Scope
from tz_ps_datawarehouse import (
    AggregateOutOfMemoryError,
    ExpressionAggregate,
    MisindexedMeasureError,
    SolveResult,
)
from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH
from tz_ps_duckdb_filesystem import RUN_VALUES_URL, SERIES_URL, StoredObjectFileSystem
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_statement
from tz_ps_expressions import parse_derived_value
from tz_ps_http import grouped_values_json, routes
from tz_ps_http.disconnects import CLIENT_CLOSED_REQUEST
from tz_ps_models import (
    TIME_KEY,
    Aggregate,
    BuiltIn,
    FilterCondition,
    NetworkDocument,
    NetworkKey,
    NumberRow,
    ObjectKey,
    Parameter,
    RunAttempt,
    ValueFilter,
    ValueKind,
    ValueQuery,
    json_numbers,
)
from tz_ps_models.expressions import FilterOperator
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.paths import REPOSITORY
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

import tz_ps_conductor.project as project_module
from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    URL_TOKENS,
    add_components,
    build_client,
    create_network,
    create_project,
    get,
    network_url,
    patch,
    poll_until_terminal,
    post,
    put,
    use_storage,
)
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import (
    Network,
    Project,
    dependencies,
    derived_value_results,
    grouped_values,
    value_queries,
)
from tz_ps_conductor.dependencies import (
    clear_dependencies,
    get_read_limits,
    get_warehouse,
    start_runner,
)
from tz_ps_conductor.errors import InvalidValueQueryError
from tz_ps_conductor.planned_reads import PlannedReads
from tz_ps_conductor.read_limits import BYTES_PER_HELD_NUMBER, ReadBudget, ReadLimits

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_ROOT_FOLDER = Path(DEFAULT_ROOT_PATH).name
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


@dataclass
class _SolvedTemplate:
    root: Path | None = None
    run_id: str = ""


@pytest.fixture(autouse=True)
def no_stored_answer_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    """This module compares the ways one answer is worked out, and several tests ask one
    request twice with the engine switched between them, so a stored answer would answer the
    second request and the comparison would prove nothing. The store itself is covered by
    ``tests/contract/test_stored_query_answers.py``, and a request here still fills it."""
    monkeypatch.setattr(Project, "find_stored_values", lambda self, planned: None)


@pytest.fixture(scope="session")
def solved_template() -> _SolvedTemplate:
    return _SolvedTemplate()


@pytest.fixture
def client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> Iterator[TestClient]:
    # The root must be seeded before the app opens it, and a test names `client` before
    # `solved`, so `solved` cannot seed it itself.
    if "solved" in request.fixturenames:
        request.getfixturevalue("seeded_run_id")
    use_storage(monkeypatch, default_storage)
    start_runner()
    with ExitStack() as stack:
        yield build_client(stack)


@pytest.fixture
def seeded_run_id(
    isolated_home: Path,
    default_storage: dict[str, object],
    solved_template: _SolvedTemplate,
    tmp_path_factory: pytest.TempPathFactory,
) -> str | None:
    """A copy of one solve per test process, since a solve takes about 40 seconds on a
    Windows runner. None on PostgreSQL, whose database a copied folder does not carry."""
    if default_storage:
        return None
    if solved_template.root is None:
        template_home = tmp_path_factory.mktemp("solved-template")
        with pytest.MonkeyPatch.context() as template_patch:
            template_patch.setenv("HOME", str(template_home))
            template_patch.setenv("USERPROFILE", str(template_home))
            clear_dependencies()
            start_runner()
            with ExitStack() as stack:
                solved_template.run_id = _build_solved(build_client(stack))
                # A workflow still pending in the copied system database would run again
                # in every copy.
                wait_until(_has_no_unfinished_workflow, "the template's workflows to end")
            clear_dependencies()
        solved_template.root = template_home / _ROOT_FOLDER
    shutil.copytree(solved_template.root, isolated_home / _ROOT_FOLDER)
    return solved_template.run_id


def _has_no_unfinished_workflow() -> bool:
    unfinished = [WorkflowStatusString.PENDING.value, WorkflowStatusString.ENQUEUED.value]
    return not DBOS.list_workflows(status=unfinished, load_input=False, load_output=False)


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
def solved(client: TestClient, seeded_run_id: str | None) -> str:
    """The three-node network solved on snapshots of unequal weight, with no carrier on
    sa_gas; answers the run id."""
    return seeded_run_id or _build_solved(client)


@pytest.fixture
def solved_on_two_weightings(client: TestClient) -> str:
    """As ``solved``, but a bus's price weighs each snapshot 1 where a generator's values
    weigh it 1, 3 and 2."""
    weightings = _build_weightings(_THREE_NODE_WEIGHTS) | {"objective": [1.0, 1.0, 1.0]}
    return _solve_three_node(client, weightings)


def _build_weightings(weights: list[float]) -> dict[str, list[float]]:
    return {name: weights for name in ("objective", "generators", "stores")}


def _build_solved(client: TestClient) -> str:
    return _solve_three_node(client, _build_weightings(_THREE_NODE_WEIGHTS))


def _solve_three_node(client: TestClient, weightings: Mapping[str, list[float]]) -> str:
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
    _expect_ok(put(client, f"{network_url()}/snapshot-weightings", {"weightings": weightings}))
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return run_id


def _write_weightings(client: TestClient, weights: list[float]) -> None:
    body = {"weightings": _build_weightings(weights)}
    _expect_ok(put(client, f"{network_url()}/snapshot-weightings", body))


def _query(client: TestClient, body: Mapping[str, Any], version: str | None = None) -> Any:
    url = f"{network_url()}/values:query" + ("" if version is None else f"?version={version}")
    return client.post(url, json=body)


def _record_statements(monkeypatch: pytest.MonkeyPatch) -> list[AggregatePlan]:
    """Each plan storage answered, in the order it answered them. A plan is recorded before
    the read runs, so a refusal the statement itself raises is recorded too."""
    networks = get_warehouse().networks
    read = type(networks).read_expression_aggregate
    answered: list[AggregatePlan] = []

    def record(
        self: Any, key: NetworkKey, plan: AggregatePlan, **options: Any
    ) -> ExpressionAggregate:
        answered.append(plan)
        return read(self, key, plan, **options)

    monkeypatch.setattr(type(networks), "read_expression_aggregate", record)
    return answered


def _query_in_storage(
    client: TestClient, body: Mapping[str, Any], monkeypatch: pytest.MonkeyPatch
) -> Any:
    """Proves a statement in storage answered the request, rather than the request being
    refused before one ran."""
    answered = _record_statements(monkeypatch)
    response = _query(client, body)
    assert answered, "no statement answered the request"
    return response


def _answer_in_storage(
    client: TestClient, body: Mapping[str, Any], monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    """``_answer``, and proves a statement in storage answered the request."""
    answered = _record_statements(monkeypatch)
    answer = _answer(client, body)
    assert answered, "no statement answered the request"
    return answer


def _refuse_series_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    """Both ways a series reaches the process: a formula's input read and a result read.
    A statement in storage reads its own inputs through neither."""

    def read_nothing(*_: object) -> None:
        raise AssertionError("a series was read into memory")

    monkeypatch.setattr(derived_value_results, "read_version_series", read_nothing)
    monkeypatch.setattr(project_module, "read_version_series", read_nothing)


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


def test_a_formula_over_misindexed_stored_rows_answers_500_stored_values_misindexed(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def refuse(*_: object, **__: object) -> ExpressionAggregate:
        raise MisindexedMeasureError

    monkeypatch.setattr(type(get_warehouse().networks), "read_expression_aggregate", refuse)

    # Act
    response = _query(inputs, {"expression": "Generator.capital_cost", "group_by": ["carrier"]})

    # Assert
    _assert_problem(response, 500, "stored-values-misindexed")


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


_CARRIER_KEYS = [
    {"by": "carrier", "values": ["solar", "gas", "wind", None], "total": 4, "has_other": False}
]
_SUPPLIED = 618.7654320987654
"""What the solved three-node network's solar generator supplies over its three snapshots.

Only sa_solar runs, so every other carrier answers zero.
"""


@pytest.mark.parametrize(
    ("body", "keys", "series", "unit"),
    [
        pytest.param(
            {"group_by": ["carrier"]},
            _CARRIER_KEYS,
            [([], [_SUPPLIED, 0.0, 0.0, 0.0])],
            "MWh",
            id="by-carrier",
        ),
        pytest.param(
            {"group_by": ["time", "carrier"]},
            _CARRIER_KEYS,
            [
                ([0], [0.0, _SUPPLIED * 2.0 / 3.0, _SUPPLIED / 3.0]),
                ([1], [0.0, 0.0, 0.0]),
                ([2], [0.0, 0.0, 0.0]),
                ([3], [0.0, 0.0, 0.0]),
            ],
            "MWh",
            id="by-time-and-carrier",
        ),
        pytest.param(
            {"group_by": ["component"], "over_time": "mean"},
            [
                {
                    "by": "component",
                    "values": ["sa_solar", "sa_gas", "vic_gas", "vic_wind"],
                    "total": 4,
                    "has_other": False,
                }
            ],
            [([], [_SUPPLIED / 6.0, 0.0, 0.0, 0.0])],
            None,
            id="by-component-mean",
        ),
        pytest.param(
            {"group_by": ["control"]},
            [{"by": "control", "values": ["PQ"], "total": 1, "has_other": False}],
            [([], [_SUPPLIED])],
            "MWh",
            id="by-a-key-with-a-default",
        ),
    ],
)
def test_a_plain_measure_answers_the_same_numbers_as_a_formula_that_reads_it(
    client: TestClient,
    solved: str,
    monkeypatch: pytest.MonkeyPatch,
    body: dict[str, Any],
    keys: list[dict[str, Any]],
    series: list[tuple[list[int], list[float]]],
    unit: str | None,
) -> None:
    """A measure on its own is read from the run values the solve wrote. The same measure
    inside a formula is compiled into one statement. Both answer these numbers."""
    # Act
    measure = _answer_in_storage(client, {"expression": "supply(Generator)", **body}, monkeypatch)
    formula = _answer(client, {"expression": "supply(Generator) * 1", **body})

    # Assert
    expected = [(groups, pytest.approx(values)) for groups, values in series]
    assert measure["keys"] == keys
    assert measure["unit"] == unit
    assert _series(measure) == expected
    assert formula["keys"] == keys
    assert formula["time"] == measure["time"]
    assert _series(formula) == expected


_NO_PLAN = "no plan answers this formula"


def _refuse_every_plan(*_: object) -> UnsupportedPart:
    """No plan answers the formula, which is the one way a request now fails."""
    return UnsupportedPart(_NO_PLAN, 0, 0)


GROUPED_ANSWERS = [
    pytest.param(
        {"group_by": ["carrier"], "over_time": "sum"},
        [{"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([], [238.0, 40.0, 35.0])],
        id="by-carrier",
    ),
    pytest.param(
        {"group_by": ["component"], "over_time": "sum"},
        [{"by": "component", "values": ["g2", "g3", "g4", "g1"], "total": 4, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([], [130.0, 108.0, 40.0, 35.0])],
        id="by-component",
    ),
    pytest.param(
        {"group_by": ["time", "carrier"]},
        [{"by": "carrier", "values": ["wind", "gas", "solar"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": [0, 1, 2, 3]},
        [
            ([0], [10.0, 16.0, 32.0, 50.0]),
            ([1], [10.0, 5.0, 5.0, 0.0]),
            ([2], [5.0, 5.0, 5.0, 5.0]),
        ],
        id="by-time-and-carrier",
    ),
    pytest.param(
        {"group_by": ["bus", "carrier"], "over_time": "sum"},
        [
            {"by": "bus", "values": ["b1", "b2"], "total": 2, "has_other": False},
            {"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False},
        ],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([0], [130.0, 108.0]), ([1], [None, 40.0]), ([2], [35.0, None])],
        id="two-keys",
    ),
    pytest.param(
        {"group_by": ["carrier"], "aggregate": "max"},
        [{"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [18.75, 5.0, 4.375])],
        id="by-carrier-max",
    ),
    pytest.param(
        {"group_by": ["carrier"], "aggregate": "min"},
        [{"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [11.0, 5.0, 4.375])],
        id="by-carrier-min",
    ),
    pytest.param(
        {"group_by": ["carrier"], "aggregate": "mean"},
        [{"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [14.875, 5.0, 4.375])],
        id="by-carrier-mean",
    ),
    pytest.param(
        {"group_by": ["time"], "time": {"offset": 1, "limit": 2}},
        [],
        {"offset": 1, "limit": 2, "reduced_by": "mean", "starts": [1, 2]},
        [([], [26.0, 42.0])],
        id="a-window",
    ),
    pytest.param(
        {"group_by": ["time"], "time": {"bucket_starts": [0, 2]}, "over_time": "sum"},
        [],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": [0, 2]},
        [([], [77.0, 236.0])],
        id="buckets",
    ),
    pytest.param(
        {
            "filter": {
                "component_type": "Generator",
                "match": "all",
                "conditions": [{"key": "carrier", "operator": "in", "values": ["wind"]}],
            }
        },
        [],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [29.75])],
        id="a-filter",
    ),
    pytest.param(
        {"group_by": ["carrier"], "aggregate": "count"},
        [{"by": "carrier", "values": ["wind", "gas", "solar"], "total": 3, "has_other": False}],
        None,
        [([], [2.0, 1.0, 1.0])],
        id="a-count",
    ),
    pytest.param(
        {"group_by": ["carrier"], "split_by_sign": True},
        [{"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [29.75, 5.0, 4.375])],
        id="a-sign-split",
    ),
]
"""Every shape a chart asks for, with the numbers storage must answer for each."""


@pytest.mark.parametrize(("body", "keys", "time", "series"), GROUPED_ANSWERS)
def test_a_grouped_formula_answers_the_numbers_each_shape_asks_for(
    inputs: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    body: dict[str, Any],
    keys: list[dict[str, Any]],
    time: dict[str, Any] | None,
    series: list[tuple[list[int], list[float]]],
) -> None:
    """One formula with no reduction of its own, grouped every way a chart asks for.
    Storage adds each group's components together and answers these numbers.

    A count answers how many components each group holds, so it carries no time axis.
    """
    # Act
    answer = _answer_in_storage(inputs, {"expression": _AVAILABLE, **body}, monkeypatch)

    # Assert
    assert answer["keys"] == keys
    assert answer["time"] == time
    assert answer["component_types"] == ["Generator"]
    assert answer["varies_over_time"] is (time is not None)
    assert _series(answer) == [(groups, pytest.approx(values)) for groups, values in series]


def test_a_formula_that_reduces_over_time_answers_a_number_for_each_component(
    inputs: TestClient,
) -> None:
    """A reduction naming an axis leaves a value, not one number, so the query groups what
    is left. Weighted over the four snapshots, which weigh 1, 2, 3 and 2 hours, g1 holds a
    p_max_pu of 0.4375, g2 0.8125, g3 0.45, and g4, which has no series, 1.0.
    """
    # Act
    answer = _answer(
        inputs,
        {"expression": "mean(Generator.p_max_pu, over=time)", "group_by": ["component"]},
    )

    # Assert
    assert answer["varies_over_time"] is False
    assert answer["time"] is None
    names = answer["keys"][0]["values"]
    ((_, values),) = _series(answer)
    assert dict(zip(names, values, strict=True)) == pytest.approx(
        {"g1": 0.4375, "g2": 0.8125, "g3": 0.45, "g4": 1.0}
    )


def test_a_count_by_a_key_leaves_out_a_group_no_component_adds_to(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only the two wind generators cost more than 10, so gas and solar hold no cell."""
    # Arrange
    formula = "where(Generator.marginal_cost > 10, Generator.p_max_pu)"
    body = {"expression": formula, "aggregate": "count", "group_by": ["carrier"]}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert [key["values"] for key in answer["keys"]] == [["wind"]]
    assert _series(answer) == [([], [2.0])]


def test_a_count_with_no_key_of_components_that_hold_no_cell_answers_zero(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    body = {"expression": "where(Generator.p_max_pu < 0, Generator.p_max_pu)", "aggregate": "count"}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert _series(answer) == [([], [0.0])]


def test_a_sign_split_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage answers each group's part above zero and its part below zero, each summed on
    its own. Over the four snapshots
    the cells above zero add up to 0, 0, 12 and 30, and those below to -15, -14, -10 and
    -15; the mean over snapshots that weigh 1, 2, 3 and 2 reduces each part.
    """
    # Arrange
    body = {"expression": f"{_AVAILABLE} - 10", "split_by_sign": True}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert answer["series"] == [
        {"groups": [], "values": [pytest.approx(12.0)], "negative": [pytest.approx(-12.875)]}
    ]


def test_a_formula_naming_one_component_in_every_reference_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Such a formula answers one value the whole network shares, so it is one group with
    no component axis. g1 is 10, 5, 5 and 0 over snapshots that weigh 1, 2, 3 and 2, whose
    mean is 4.375."""
    # Arrange
    body = {"expression": "Generator['g1'].marginal_cost * Generator['g1'].p_max_pu"}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert _series(answer) == [([], [pytest.approx(4.375)])]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"expression": _AVAILABLE, "group_by": ["carrier"]}, id="grouped"),
        pytest.param({"expression": f"sum({_AVAILABLE})"}, id="scalar"),
    ],
)
def test_a_formula_reads_no_series_into_memory(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict[str, Any]
) -> None:
    """Storage answers each group where the values sit, so nothing reads a series into the
    process that serves the request."""
    # Arrange
    _refuse_series_reads(monkeypatch)

    # Act
    response = _query(inputs, body)

    # Assert
    assert response.status_code == 200, response.text


def test_a_limit_narrows_the_groups_storage_answered(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A limit names the groups the answer keeps, and storage answers every group before
    it."""
    # Arrange
    body = {
        "expression": _AVAILABLE,
        "group_by": ["time", "carrier"],
        "limits": {"carrier": {"count": 1}},
    }

    # Act
    response = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert _series(response) == [([0], [10.0, 16.0, 32.0, 50.0])]


def test_a_scalar_formula_answers_one_number_from_every_cell_it_reads(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The four generators' available power over the four weighted snapshots adds up to
    313."""
    # Arrange
    body = {"expression": f"sum({_AVAILABLE})"}

    # Act
    compiled = _query_in_storage(inputs, body, monkeypatch)

    # Assert
    assert compiled.status_code == 200, compiled.text
    ((_, values),) = _series(compiled.json())
    assert values == pytest.approx([313.0])


def test_a_share_of_hours_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mean of a condition counts the hours it holds for, which is how a user asks what
    share of the time a plant runs.

    The four generators hold a p_max_pu above 0.4 for 6, 8, 2 and 8 of the 8 weighted hours
    each, which is 24 of 32, so the share is 0.75.
    """
    # Arrange
    body = {"expression": "mean(Generator.p_max_pu > 0.4)"}

    # Act
    compiled = _query_in_storage(inputs, body, monkeypatch)

    # Assert
    assert compiled.status_code == 200, compiled.text
    ((_, shares),) = _series(compiled.json())
    assert shares == pytest.approx([0.75])


def test_a_where_whose_two_values_read_apart_is_answered_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each branch reads a value the other does not, so each one joins its value on the
    left and a gap in the branch the condition does not pick takes no cell away.

    Where its p_max_pu is above 0.5 a generator reads that number, and anywhere else it
    reads its marginal cost. Over the four snapshots, which weigh 1, 2, 3 and 2 hours, the
    four generators add up to 71, 65, 182 and 8. The mean divides that 326 by the hours of
    every cell it read, which is four generators over eight hours.
    """
    # Arrange
    text = "mean(where(Generator.p_max_pu > 0.5, Generator.p_max_pu, Generator.marginal_cost))"

    # Act
    answer = _query_in_storage(inputs, {"expression": text}, monkeypatch)

    # Assert
    assert answer.status_code == 200, answer.text
    ((_, values),) = _series(answer.json())
    assert values == pytest.approx([326.0 / 32.0])


def test_a_scalar_formula_that_divides_by_zero_is_refused_as_an_invalid_formula(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """g1 holds a p_max_pu of zero at the last snapshot, and storage finds it. The refusal
    names the division in the text the user wrote, not a part of the statement."""
    # Arrange
    text = f"sum({_DIVIDED})"

    # Act
    response = _query_in_storage(inputs, {"expression": text}, monkeypatch)

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    (error,) = problem["errors"]
    assert error["location"] == "body.expression"
    assert error["position"] == text.index("/")


def test_a_scalar_formula_whose_where_leaves_the_zero_divisor_out_is_answered(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A condition inside the formula decides which cells the division reads, so the two
    cells that hold a p_max_pu of zero never reach it, and the rest add up to 955."""
    # Arrange
    body = {"expression": f"sum(where(Generator.p_max_pu > 0, {_DIVIDED}))"}

    # Act
    compiled = _query_in_storage(inputs, body, monkeypatch)

    # Assert
    assert compiled.status_code == 200, compiled.text
    ((_, values),) = _series(compiled.json())
    assert values == pytest.approx([955.0])


@pytest.mark.parametrize(
    ("text", "value"),
    [
        pytest.param("sum(supply(Generator))", _SUPPLIED, id="sum"),
        pytest.param("max(supply(Generator))", _SUPPLIED * 2.0 / 3.0, id="max"),
        pytest.param(
            "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency))",
            _SUPPLIED,
            id="the co2 shape",
        ),
    ],
)
def test_a_scalar_formula_over_a_measure_reads_the_file_the_solve_wrote(
    client: TestClient, solved: str, text: str, value: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A solved version keeps its measures where the warehouse keeps run values, so this is
    the one check that the statement reads them from the file the solve wrote.

    Only sa_solar runs, and its efficiency is one, so the division leaves its supply as it
    is.
    """
    # Act
    compiled = _query_in_storage(client, {"expression": text}, monkeypatch)

    # Assert
    assert compiled.status_code == 200, compiled.text
    ((_, values),) = _series(compiled.json())
    assert values == pytest.approx([value])


def test_a_zero_divisor_in_one_named_series_refuses_beside_a_part_matching_no_component(
    inputs: TestClient,
) -> None:
    """g1's last snapshot holds a p_max_pu of zero. The division reads only that one
    series, so the components the rest of the formula matches do not hide its zero."""
    # Act
    response = _query(
        inputs,
        {"expression": "Generator[carrier = 'missing'].p_nom + (1 / Generator['g1'].p_max_pu)"},
    )

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")


def test_a_series_of_a_name_no_component_holds_varies_over_time_as_gaps(
    inputs: TestClient,
) -> None:
    # Act
    answer = _answer(inputs, {"expression": "Generator['missing'].p_max_pu", "group_by": ["time"]})

    # Assert
    assert answer["varies_over_time"] is True
    assert _series(answer) == [([], [None] * len(_SNAPSHOTS))]


def test_a_formula_no_plan_answers_is_refused_before_any_series_is_read(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage is the one way a value query is answered, so a formula no plan compiles
    fails, names the part that stops it, and reads nothing to decide it."""
    # Arrange
    monkeypatch.setattr(value_queries, "build_aggregate_plan", _refuse_every_plan)
    _refuse_series_reads(monkeypatch)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE})

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")
    assert _NO_PLAN in response.text


def test_an_answer_of_a_number_for_every_component_and_snapshot_is_not_refused(
    inputs: TestClient,
) -> None:
    """An answer of a number for each component and each snapshot is the shape the cap in
    ``validate_answer_size`` counts, and four generators over four snapshots are far below
    it. Four series of four come back."""
    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, "group_by": ["time", "component"]})

    # Assert
    names = answer["keys"][0]["values"]
    assert {names[groups[0]]: values for groups, values in _series(answer)} == {
        "g1": pytest.approx([10.0, 5.0, 5.0, 0.0]),
        "g2": pytest.approx([10.0, 10.0, 20.0, 20.0]),
        "g3": pytest.approx([0.0, 6.0, 12.0, 30.0]),
        "g4": pytest.approx([5.0, 5.0, 5.0, 5.0]),
    }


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


def test_a_measure_with_no_selection_that_several_component_types_hold_is_answered(
    client: TestClient, solved: str
) -> None:
    """A statement names each row by its component type and its name, so a measure with no
    selection reads every type that holds it. ``supply()`` written on its own and the same
    measure inside a formula answer the same numbers."""
    # Act
    answered = _answer(client, {"expression": "supply() * 1", "group_by": ["component_type"]})

    # Assert
    plain = _answer(client, {"expression": "supply()", "group_by": ["component_type"]})
    assert answered["keys"] == plain["keys"]
    assert answered["series"] == plain["series"]
    assert answered["component_types"] == plain["component_types"]


@pytest.mark.parametrize(
    ("built_in", "unit"),
    [("curtailment", "MWh"), ("capacity_factor", "p.u."), ("market_value", "currency/MWh")],
)
def test_a_built_in_answers_its_unit(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch, built_in: str, unit: str
) -> None:
    """The planner expands each built-in into a formula storage answers."""
    # Act
    answer = _answer_in_storage(
        client, {"expression": f"{built_in}(Generator)", "group_by": ["component"]}, monkeypatch
    )

    # Assert
    assert answer["unit"] == unit


def test_a_compiled_formula_that_runs_out_of_memory_fails_the_request(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage is the one way a value query is answered, so a formula past the warehouse's
    DuckDB cap fails rather than reaching a second path."""
    # Arrange
    networks = get_warehouse().networks

    def refuse_for_memory(*_: object, **__: object) -> ExpressionAggregate:
        raise AggregateOutOfMemoryError("the memory cap stopped the join")

    monkeypatch.setattr(type(networks), "read_expression_aggregate", refuse_for_memory)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["carrier"]})

    # Assert
    _assert_problem(response, 422, "query-too-large")


@pytest.mark.parametrize("measure", ["opex", "supply"])
def test_a_measure_of_a_name_no_component_holds_varies_over_time_as_gaps(
    client: TestClient, solved: str, measure: str
) -> None:
    # Act
    answer = _answer(
        client, {"expression": f"{measure}(Generator['missing'])", "group_by": ["time"]}
    )

    # Assert
    assert answer["varies_over_time"] is True
    (series,) = answer["series"]
    assert series["values"] and set(series["values"]) == {None}


def test_a_preview_that_outgrows_the_memory_cap_answers_its_problem(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks = get_warehouse().networks

    def refuse_for_memory(*_: object, **__: object) -> ExpressionAggregate:
        raise AggregateOutOfMemoryError("the memory cap stopped the read")

    monkeypatch.setattr(type(networks), "read_expression_aggregate", refuse_for_memory)

    # Act
    response = inputs.post(
        f"{network_url()}/expressions:preview",
        json={"mode": "derived", "reference": "Generator.p_max_pu"},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["problem"]["message"].startswith("This needs more memory")


def test_a_preview_larger_than_the_read_budget_answers_its_problem(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _set_largest_read(monkeypatch, 1)

    # Act
    response = inputs.post(
        f"{network_url()}/expressions:preview",
        json={"mode": "derived", "reference": "Generator.p_max_pu"},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["problem"]["message"].startswith("This network holds too many")


def test_a_mean_of_opex_is_answered_in_storage(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A start-up is charged once rather than for every hour a plant runs, so a mean of
    opex divides that part of the cost by the cells and the rest by the weighting. Only
    sa_solar runs here, and it costs nothing to run, so the mean is zero."""
    # Arrange
    answered = _record_statements(monkeypatch)

    # Act
    answer = _answer(client, {"expression": "mean(opex(Generator))"})

    # Assert
    assert _series(answer) == [([], [0.0])]
    assert len(answered) == 1


_REDUCED_SHAPES = [
    pytest.param("inputs", {"group_by": ["carrier"]}, id="a-power-by-carrier"),
    pytest.param("inputs", {"group_by": ["carrier"], "over_time": "sum"}, id="summed-over-time"),
    pytest.param("inputs", {"group_by": ["carrier"], "aggregate": "mean"}, id="a-mean-of-cells"),
    pytest.param(
        "inputs",
        {"group_by": ["carrier"], "aggregate": "mean", "over_time": "sum"},
        id="a-mean-of-cells-summed-over-time",
    ),
    pytest.param("inputs", {"group_by": ["carrier"], "aggregate": "max"}, id="a-max-of-cells"),
    pytest.param("inputs", {"group_by": ["carrier"], "aggregate": "min"}, id="a-min-of-cells"),
    pytest.param("inputs", {"group_by": ["carrier"], "aggregate": "count"}, id="a-count-of-cells"),
    pytest.param("inputs", {}, id="no-keys"),
    pytest.param("inputs", {"group_by": ["carrier", "bus"]}, id="two-keys"),
    pytest.param("inputs", {"group_by": ["component"]}, id="a-group-for-each-component"),
    pytest.param(
        "inputs",
        {"group_by": ["carrier"], "limits": {"carrier": {"count": 1, "other": True}}},
        id="a-limit-that-collapses-groups",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["carrier"], "limits": {"carrier": {"count": 2}}},
        id="a-limit-that-drops-groups",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["carrier", "bus"],
            "limits": {"carrier": {"count": 1, "other": True}, "bus": {"count": 1}},
        },
        id="two-keys-and-two-limits",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["carrier", "bus"], "aggregate": "mean"},
        id="two-keys-and-a-mean-of-cells",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["carrier", "bus"], "aggregate": "max"},
        id="two-keys-and-a-max-of-cells",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["bus", "carrier"], "aggregate": "min", "limits": {"carrier": {"count": 2}}},
        id="two-keys-and-a-limit-that-drops-groups",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["carrier", "bus", "component"], "aggregate": "mean"},
        id="three-keys",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["carrier"],
            "aggregate": "mean",
            "limits": {"carrier": {"count": 2}},
        },
        id="a-mean-of-cells-and-a-limit-that-drops-groups",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["carrier"],
            "aggregate": "mean",
            "limits": {"carrier": {"count": 1, "other": True}},
        },
        id="a-mean-of-cells-and-a-limit-that-collapses-groups",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["carrier"], "time": {"offset": 1, "limit": 2}},
        id="a-window",
    ),
    pytest.param("inputs", {"group_by": ["time"]}, id="a-time-key"),
    pytest.param(
        "inputs",
        {"group_by": ["time", "carrier"], "time": {"bucket_starts": [0, 2]}},
        id="buckets",
    ),
    pytest.param(
        "inputs",
        {"group_by": ["time", "carrier", "bus"], "time": {"bucket_starts": [0, 2]}},
        id="buckets-and-two-keys",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["time", "carrier", "bus"],
            "aggregate": "mean",
            "time": {"bucket_starts": [0, 2]},
        },
        id="buckets-and-two-keys-and-a-mean-of-cells",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["time", "carrier", "bus"],
            "aggregate": "max",
            "time": {"bucket_starts": [0, 2]},
        },
        id="buckets-and-two-keys-and-a-max-of-cells",
    ),
    pytest.param(
        "inputs",
        {
            "group_by": ["time", "bus", "carrier"],
            "aggregate": "mean",
            "time": {"bucket_starts": [0, 2]},
            "limits": {"carrier": {"count": 2}},
        },
        id="buckets-and-two-keys-and-a-limit-that-drops-groups",
    ),
    pytest.param("solved", {"group_by": ["carrier"]}, id="a-measure-by-carrier"),
    pytest.param(
        "solved", {"group_by": ["carrier"], "over_time": "sum"}, id="a-measure-summed-over-time"
    ),
]
"""Each shape the two reductions must answer alike, as the fixture it reads and the rest of
the request body. ``_REDUCED_FORMULAS`` holds the formula, so each shape runs once for every
formula of its fixture."""

_REDUCED_FORMULAS = {
    "inputs": [
        pytest.param(_AVAILABLE, False, id="a-power"),
        pytest.param(f"{_AVAILABLE} - 10", True, id="cells-below-zero"),
    ],
    "solved": [
        pytest.param("supply(Generator)", False, id="an-energy"),
        pytest.param("opex(Generator)", False, id="a-cost-charged-once"),
    ],
}
"""The formula of each shape, and whether the request splits its figure by sign. A split
needs the aggregate sum, so a shape that names another aggregate drops the split."""

_SHAPES_THE_CALLER_REDUCES = frozenset(
    {
        "a-count-of-cells",
        "a-limit-that-collapses-groups",
        "two-keys-and-two-limits",
        "a-mean-of-cells-and-a-limit-that-collapses-groups",
        "a-window",
        "a-time-key",
    }
)
"""The shapes whose time axis the statement leaves to the caller even when it may reduce:
each needs a row for each timestep, or folds rows that one number each cannot stand for."""


def _list_reduction_cases() -> list[Any]:
    return [
        pytest.param(
            shape.values[0],
            shape.values[1],
            formula.values[0],
            formula.values[1],
            shape.id not in _SHAPES_THE_CALLER_REDUCES,
            id=f"{formula.id}-{shape.id}",
        )
        for shape in _REDUCED_SHAPES
        for formula in _REDUCED_FORMULAS[str(shape.values[0])]
    ]


@pytest.mark.parametrize(
    ("fixture", "shape", "formula", "is_split_by_sign", "is_reduced_in_storage"),
    _list_reduction_cases(),
)
def test_a_statement_that_reduces_over_time_answers_what_the_caller_answers(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    fixture: str,
    shape: Mapping[str, Any],
    formula: str,
    is_split_by_sign: bool,
    is_reduced_in_storage: bool,
) -> None:
    """The statement reduces over time for one shape of request, and the caller reduces
    every other shape. Two implementations of one rule stay in step only while a test
    compares them, so each shape is answered twice: once as the request stands, and once
    with the statement's reduction switched off, which leaves the caller to reduce the rows.

    The two answers must agree on every number, on the window the answer names and on
    whether the formula varies over time.
    """
    # Arrange
    if fixture == "solved":
        # The client seeds a copy only for a test that names `solved` itself.
        request.getfixturevalue("seeded_run_id")
    request.getfixturevalue(fixture)
    client = request.getfixturevalue("client")
    body: dict[str, Any] = {"expression": formula, **shape}
    if is_split_by_sign and body.get("aggregate", "sum") == "sum":
        body["split_by_sign"] = True

    # Act
    first_plans = _record_statements(monkeypatch)
    in_storage = _answer(client, body)
    reductions_in_storage = [_read_over_time(plan) for plan in first_plans]
    _reduce_every_new_plan_in_the_caller(monkeypatch)
    second_plans = _record_statements(monkeypatch)
    in_the_caller = _answer(client, body)

    # Assert
    assert reductions_in_storage
    assert any(reductions_in_storage) is is_reduced_in_storage
    assert second_plans
    assert not any(_read_over_time(plan) for plan in second_plans)
    assert in_storage["time"] == in_the_caller["time"]
    assert in_storage["varies_over_time"] == in_the_caller["varies_over_time"]
    assert in_storage["keys"] == in_the_caller["keys"]
    _assert_same_series(in_storage, in_the_caller)


@pytest.mark.parametrize(
    "time",
    [
        pytest.param({"group_by": ["carrier", "bus"]}, id="whole"),
        pytest.param(
            {"group_by": ["time", "carrier", "bus"], "time": {"bucket_starts": [0]}},
            id="one-bucket",
        ),
    ],
)
def test_two_keys_reduced_over_time_in_storage_rank_each_key_by_its_own_figure(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, time: Mapping[str, Any]
) -> None:
    """By bus, b1's figure is the mean over time of g1 and g2 added up at each snapshot,
    20.625, and b2's is 12.5. The ``where`` leaves each group gaps at other snapshots, so
    adding each group's own mean up would rank b2 first, at 35.0 against 22.08."""
    # Arrange
    body = {"expression": f"where(Generator.p_max_pu > 0.45, {_AVAILABLE})", **time}
    plans = _record_statements(monkeypatch)

    # Act
    in_storage = _answer(inputs, body)
    reductions = [_read_over_time(plan) for plan in plans]
    _reduce_every_new_plan_in_the_caller(monkeypatch)
    in_the_caller = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert reductions == ["mean"]
    assert in_storage["keys"][1]["values"] == ["b1", "b2"]
    assert in_storage["keys"] == in_the_caller["keys"]
    _assert_same_series(in_storage, in_the_caller)


def test_a_limit_that_collapses_groups_reads_the_cells_behind_a_mean_over_time(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``other`` holds every carrier the limit drops, and its number is the mean over time of
    their cells added up at each snapshot, never the sum of each carrier's own mean.

    The ``where`` leaves gas with no cell at the last snapshot, where solar holds one. The
    two means therefore divide by different weightings, so adding them answers 10.83 where
    the cells behind them answer 9.375. The statement must not reduce over time for this
    request, and the caller must fold the snapshot rows itself.
    """
    # Arrange
    body = {
        "expression": f"where(Generator.p_max_pu > 0.3, {_AVAILABLE})",
        "group_by": ["carrier"],
        "limits": {"carrier": {"count": 1, "other": True}},
    }

    # Act
    in_storage = _answer_in_storage(inputs, body, monkeypatch)
    _reduce_every_new_plan_in_the_caller(monkeypatch)
    in_the_caller = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert _series(in_storage) == [([], pytest.approx([28.25, 9.375]))]
    _assert_same_series(in_storage, in_the_caller)


def _read_over_time(plan: AggregatePlan) -> str | None:
    return None if plan.grouping is None else plan.grouping.over_time


def _reduce_every_new_plan_in_the_caller(monkeypatch: pytest.MonkeyPatch) -> None:
    """A fresh plan store as well, or the request asked again answers the plan it kept."""
    monkeypatch.setattr(value_queries, "_find_statement_reduction", _reduce_in_the_caller)
    monkeypatch.setattr(dependencies, "_planned_reads", PlannedReads())


def _reduce_in_the_caller(plan: AggregatePlan, query: ValueQuery) -> None:
    """Leaves every request's time axis to the caller, so a test reads the answer the
    caller's own reduction gives."""
    return None


def _assert_same_series(left: Mapping[str, Any], right: Mapping[str, Any]) -> None:
    assert len(left["series"]) == len(right["series"])
    for one, other in zip(left["series"], right["series"], strict=True):
        assert one["groups"] == other["groups"]
        _assert_same_numbers(one["values"], other["values"])
        _assert_same_numbers(one.get("negative"), other.get("negative"))


def _assert_same_numbers(left: Sequence[Any] | None, right: Sequence[Any] | None) -> None:
    """A gap must stay a gap on both sides, and the numbers between the gaps must agree to
    the last few bits: the two reductions add the same values up in a different order."""
    if left is None or right is None:
        assert left == right
        return
    assert [value is None for value in left] == [value is None for value in right]
    assert _list_held_numbers(left) == pytest.approx(
        _list_held_numbers(right), rel=1e-9, abs=1e-12, nan_ok=True
    )


def _list_held_numbers(values: Sequence[Any]) -> list[float]:
    """The body spells a non-finite number as a string, such as "Infinity"."""
    return [float(value) for value in values if value is not None]


_COST = "Generator.marginal_cost"
"""Four generators costing 10, 20, 30 and 5, which the ``inputs`` version stores no series
for, over snapshots whose weightings add to 8."""


@pytest.mark.parametrize(
    ("body", "series"),
    [
        pytest.param(
            {"expression": f"sum({_COST})"}, [([], [520.0])], id="a-formula-that-sums-over-time"
        ),
        pytest.param(
            {"expression": f"count({_COST})"},
            [([], [32.0])],
            id="a-formula-that-counts-over-time",
        ),
        pytest.param(
            {"expression": _COST, "over_time": "sum"},
            [([], [520.0])],
            id="a-request-that-sums-over-time",
        ),
        pytest.param(
            {"expression": _COST, "over_time": "sum", "group_by": ["carrier"]},
            [([], [400.0, 80.0, 40.0])],
            id="a-request-that-sums-each-carrier-over-time",
        ),
        pytest.param(
            {"expression": _COST, "group_by": ["time"]},
            [([], [65.0, 65.0, 65.0, 65.0])],
            id="a-request-with-a-time-key",
        ),
        pytest.param(
            {"expression": _COST, "time": {"offset": 1, "limit": 2}},
            [([], [65.0])],
            id="a-request-with-a-window",
        ),
        pytest.param(
            {"expression": _AVAILABLE, "group_by": ["time"]},
            [([], [25.0, 26.0, 42.0, 55.0])],
            id="a-series-times-the-input-with-a-time-key",
        ),
        pytest.param(
            {"expression": _AVAILABLE, "time": {"offset": 1, "limit": 2}},
            [([], [(2 * 26.0 + 3 * 42.0) / 5])],
            id="a-series-times-the-input-with-a-window",
        ),
        pytest.param(
            {"expression": _AVAILABLE, "over_time": "sum"},
            [([], [25.0 + 2 * 26.0 + 3 * 42.0 + 2 * 55.0])],
            id="a-series-times-the-input-summed-over-time",
        ),
    ],
)
def test_a_request_that_counts_the_timesteps_reads_an_input_with_no_series_over_time(
    inputs: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    body: Mapping[str, Any],
    series: list[tuple[list[Any], list[float]]],
) -> None:
    """A plan reads an input the version holds no series for as one number for each
    component, which is what makes a chart of such a value draw. A request whose answer
    counts or names the timesteps must not take that short read unless the formula still
    varies over time after it, as a series times the input does. The formula counts them
    with a sum or a count over time; the request counts them with its own sum over time, and
    names them with a time key or with a window. One number repeated over the horizon and a
    stored series of that same number must therefore answer alike.
    """
    # Arrange
    static = _answer_in_storage(inputs, body, monkeypatch)
    costs = {name: [cost] * len(_SNAPSHOTS) for name, _, _, cost, _ in _GENERATORS}

    # Act
    _expect_ok(patch(inputs, f"{network_url()}/series", {"generators": {"marginal_cost": costs}}))
    stored = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert _series(static) == [(groups, pytest.approx(values)) for groups, values in series]
    assert static["varies_over_time"] == stored["varies_over_time"]
    assert static["time"] == stored["time"]
    _assert_same_series(static, stored)


def _answer_on_the_declared_plan(
    client: TestClient, body: Mapping[str, Any], monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    """The answer a plan of what each attribute may hold gives, which writes the one number
    of an input with no stored series out at every snapshot. Its plan goes in a plan store of
    its own, so the request under test cannot answer from it."""
    with monkeypatch.context() as patched:
        patched.setattr(value_queries, "_can_take_short_plan", lambda *_: False)
        patched.setattr(dependencies, "_planned_reads", PlannedReads())
        return _answer_in_storage(client, body, patched)


def test_a_reduction_inside_the_formula_weighs_a_static_value_as_a_series(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every snapshot weighs nothing, so a mean over time of ``marginal_cost`` divides by
    zero and holds no value at any snapshot, as a series of it does. Read as one number, it
    would hold one, and the sum over time would answer 0 where it holds nothing."""
    # Arrange
    _write_weightings(inputs, [0.0] * len(_SNAPSHOTS))
    body = {
        "expression": f"Generator.p_max_pu + mean({_COST}, over=time)",
        "group_by": ["time"],
        "over_time": "sum",
    }
    expected = _answer_on_the_declared_plan(inputs, body, monkeypatch)

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    _assert_same_series(answer, expected)


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"expression": f"mean({_COST})"}, id="a-mean-of-the-formula"),
        pytest.param({"expression": _COST, "group_by": ["carrier"]}, id="a-mean-over-time"),
    ],
)
def test_a_mean_over_snapshots_that_weigh_nothing_holds_no_value(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, body: Mapping[str, Any]
) -> None:
    """A mean divides by the weight of the snapshots it reads, so where every snapshot
    weighs nothing it holds no value. One number read once, with no snapshot under it,
    would hold the number."""
    # Arrange
    _write_weightings(inputs, [0.0] * len(_SNAPSHOTS))
    expected = _answer_on_the_declared_plan(inputs, body, monkeypatch)

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    _assert_same_series(answer, expected)


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"expression": f"mean({_COST})"}, id="a-mean-of-the-formula"),
        pytest.param({"expression": _COST, "group_by": ["carrier"]}, id="a-mean-over-time"),
    ],
)
def test_an_infinity_at_a_snapshot_that_weighs_nothing_holds_a_nan(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, body: Mapping[str, Any]
) -> None:
    """An infinity times a weight of zero is a NaN, so a mean that reads one snapshot of
    weight zero answers a NaN. One number read once, with no snapshot under it, would
    answer the infinity."""
    # Arrange
    unbounded = {"component_type": "Generator", "name": "g5", "carrier": "gas", "bus": "b1"}
    for response in add_components(inputs, ({**unbounded, "marginal_cost": "Infinity"},)):
        _expect_ok(response)
    _write_weightings(inputs, [0.0, 1.0, 1.0, 1.0])
    expected = _answer_on_the_declared_plan(inputs, body, monkeypatch)

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    _assert_same_series(answer, expected)


def test_a_static_value_under_a_condition_keeps_its_own_weighting(
    client: TestClient, solved_on_two_weightings: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``marginal_cost`` is stored as no series, so the short read makes it one number and
    the bus's price is the one value left over time. Summed over time it must still weigh
    each snapshot as a generator's value, not as the price."""
    # Arrange
    body = {
        "expression": f"where(Bus['VIC'].marginal_price > -1000, {_COST})",
        "group_by": ["carrier"],
        "over_time": "sum",
    }
    expected = _answer_on_the_declared_plan(client, body, monkeypatch)

    # Act
    answer = _answer_in_storage(client, body, monkeypatch)

    # Assert
    _assert_same_series(answer, expected)


def test_a_short_plan_that_scales_by_other_hours_is_not_taken(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No condition a PyPSA network can write counts other hours than a static value does
    today, so the plan is changed by hand."""
    # Arrange
    answered = _record_statements(monkeypatch)
    _answer(inputs, {"expression": _AVAILABLE, "group_by": ["time"]})
    (plan,) = answered

    # Act
    is_alike = value_queries._is_alike_over_time(plan, replace(plan, hours=1))

    # Assert
    assert value_queries._is_alike_over_time(plan, plan)
    assert not is_alike


_GAPS = ["NaN"] * len(_SNAPSHOTS)
"""A stored series of nothing but gaps, which holds no cell and never reads the one number
the component would fall back to."""

_DEFAULT_AVAILABILITY = 1.0
"""PyPSA's default ``p_max_pu``, which g4 reads at every snapshot because it stores no
series."""

_FOLDED_REQUESTS = [
    pytest.param(
        {"expression": "Generator.p_max_pu", "group_by": ["carrier"], "aggregate": "mean"},
        id="a-mean-of-each-carrier-over-the-horizon",
    ),
    pytest.param(
        {"expression": "Generator.p_max_pu", "group_by": ["carrier"], "aggregate": "max"},
        id="a-maximum-of-each-carrier-over-the-horizon",
    ),
    pytest.param(
        {
            "expression": "Generator.p_max_pu",
            "group_by": ["carrier"],
            "aggregate": "min",
            "over_time": "sum",
        },
        id="a-minimum-of-each-carrier-summed-over-time",
    ),
    pytest.param(
        {"expression": "Generator.p_max_pu", "group_by": ["time", "carrier"], "aggregate": "mean"},
        id="a-mean-of-each-carrier-at-each-snapshot",
    ),
    pytest.param(
        {"expression": "Generator.p_max_pu", "group_by": ["carrier"], "aggregate": "count"},
        id="a-count-of-each-carrier",
    ),
    pytest.param(
        {
            "expression": "Generator.p_max_pu",
            "group_by": ["carrier"],
            "time": {"offset": 1, "limit": 2},
        },
        id="a-window",
    ),
    pytest.param({"expression": "mean(Generator.p_max_pu)"}, id="a-mean-of-the-formula"),
    pytest.param({"expression": "max(Generator.p_max_pu)"}, id="a-maximum-of-the-formula"),
    pytest.param({"expression": "sum(Generator.p_max_pu)"}, id="a-sum-of-the-formula"),
    pytest.param({"expression": f"mean({_AVAILABLE})"}, id="a-mean-of-a-value-not-a-power"),
    pytest.param(
        {"expression": _AVAILABLE, "group_by": ["time", "carrier"]},
        id="a-static-value-times-a-series-at-each-snapshot",
    ),
    pytest.param(
        {"expression": _AVAILABLE, "group_by": ["carrier"], "over_time": "sum"},
        id="a-static-value-times-a-series-summed-over-time",
    ),
    pytest.param(
        {"expression": 'Generator[carrier="solar"].p_max_pu', "group_by": ["carrier"]},
        id="a-selection",
    ),
    pytest.param(
        {"expression": "where(Generator.marginal_cost > 6, Generator.p_max_pu)"},
        id="a-condition",
    ),
]


@pytest.mark.parametrize("body", _FOLDED_REQUESTS)
def test_a_generator_that_stores_no_series_answers_as_a_series_of_its_one_number(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, body: Mapping[str, Any]
) -> None:
    """g4 stores no ``p_max_pu`` series, so storage reads its one number once rather than
    at every snapshot. A version that stores that number at every snapshot must answer
    alike. g2 stores a series of nothing but gaps in both versions, so neither reads the
    number g2 would fall back to."""
    # Arrange
    gaps = {"generators": {"p_max_pu": {"g2": _GAPS}}}
    _expect_ok(patch(inputs, f"{network_url()}/series", gaps))
    answered = _record_statements(monkeypatch)
    folded = _answer(inputs, body)
    assert any("_static AS (" in build_aggregate_statement(plan).sql for plan in answered)
    stored = {"g4": [_DEFAULT_AVAILABILITY] * len(_SNAPSHOTS)}

    # Act
    _expect_ok(patch(inputs, f"{network_url()}/series", {"generators": {"p_max_pu": stored}}))
    expanded = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert folded["varies_over_time"] == expanded["varies_over_time"]
    assert folded["time"] == expanded["time"]
    _assert_same_series(folded, expanded)


@pytest.mark.parametrize(
    ("body", "series"),
    [
        pytest.param(
            {"expression": "Generator.p_max_pu", "group_by": ["carrier"], "aggregate": "mean"},
            [([], [1.0, 0.48, 0.4375])],
            id="each-carrier",
        ),
        pytest.param({"expression": "mean(Generator.p_max_pu)"}, [([], [13.9 / 21])], id="whole"),
    ],
)
def test_a_mean_over_the_horizon_reads_a_series_of_gaps_as_no_cell(
    inputs: TestClient, body: Mapping[str, Any], series: list[tuple[list[Any], list[float]]]
) -> None:
    """Over snapshots weighing 1, 2, 3 and 2, g1 averages 3.5 / 8 = 0.4375 and g4 reads 1.0
    throughout. g3 holds a gap at the snapshot weighing 3, so it averages 2.4 / 5 = 0.48. g2
    stores a series of nothing but gaps, so wind holds g3 alone. The whole formula weighs
    each generator's cells alike, (3.5 + 2.4 + 8) / (8 + 5 + 8)."""
    # Arrange
    gaps = {"generators": {"p_max_pu": {"g2": _GAPS, "g3": [0.0, 0.2, "NaN", 1.0]}}}
    _expect_ok(patch(inputs, f"{network_url()}/series", gaps))

    # Act
    answer = _answer(inputs, body)

    # Assert
    assert _series(answer) == [(groups, pytest.approx(values)) for groups, values in series]


def test_a_mean_over_two_keys_ranks_each_carrier_by_the_cells_behind_it(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rank of a carrier reads every generator of that carrier, over both buses. Here
    wind holds six generators on b1 whose cells are all zero and one on b2 whose cells are
    not, so the mean of wind's cells is 4.25, below gas's 4.375, while the mean of its two
    buses' own means is 8.10, above solar's 5.0. Only the caller holds the cells, so the
    statement must leave a mean over two keys to it.
    """
    # Arrange
    quiet = tuple(
        {
            "component_type": "Generator",
            "name": f"q{number}",
            "carrier": "wind",
            "bus": "b1",
            "marginal_cost": 0.0,
        }
        for number in range(5)
    )
    for response in add_components(inputs, quiet):
        _expect_ok(response)
    body = {"expression": _AVAILABLE, "group_by": ["carrier", "bus"], "aggregate": "mean"}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)

    # Assert
    assert answer["keys"][0]["values"] == ["solar", "gas", "wind"]


def test_a_group_for_each_component_with_no_time_key_answers_past_the_read_cap(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A group for each component with no time key is the shape that grew with the horizon,
    because the caller read one row for each component and snapshot to reduce it. The
    statement reduces it now, so the read holds one number for each component and the cap
    counts that, not the horizon. The same request with a time key still reads the grid.
    """
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    _set_largest_read(monkeypatch, generators * snapshots - 1)
    body = {"expression": _AVAILABLE, "group_by": ["component"]}

    # Act
    answer = _answer_in_storage(inputs, body, monkeypatch)
    stepped = _query(inputs, {**body, "group_by": ["time", "component"]})

    # Assert
    assert answer["keys"][0]["values"] == ["g2", "g3", "g4", "g1"]
    assert _series(answer) == [
        ([], [pytest.approx(16.25), pytest.approx(13.5), pytest.approx(5.0), pytest.approx(4.375)])
    ]
    _assert_problem(stepped, 422, "query-too-large")


def _declare_own(monkeypatch: pytest.MonkeyPatch, formula: str) -> None:
    own = BuiltIn(
        name="own",
        description="A built-in of the test's own.",
        unit="p.u.",
        formula=formula,
        component_types=frozenset({"Generator"}),
    )
    monkeypatch.setattr(PyPSAFramework, "built_ins", property(lambda _: (own,)))


def test_a_built_in_that_reads_only_inputs_answers_on_an_unsolved_network(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _declare_own(monkeypatch, "{components}.p_max_pu")

    # Act
    response = _query(inputs, {"expression": "own(Generator)"})
    inline = _query(inputs, {"expression": "Generator.p_max_pu"})

    # Assert
    assert response.status_code == 200, response.text
    assert _series(response.json()) == _series(inline.json())


def test_what_the_network_shows_about_a_built_in_s_formula_is_refused_on_the_call(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _declare_own(monkeypatch, "{components}.ramp_limit_up")

    # Act
    response = _query(inputs, {"expression": "2 * own(Generator)"})
    inline = _query(inputs, {"expression": "Generator.ramp_limit_up"})

    # Assert
    (error,) = _assert_problem(response, 422, "invalid-derived-values")["errors"]
    (written,) = _assert_problem(inline, 422, "invalid-derived-values")["errors"]
    assert (error["message"], error["position"]) == (written["message"], 4)


def test_a_built_in_over_a_type_the_network_holds_none_of_reports_nothing(
    inputs: TestClient,
) -> None:
    # Arrange
    body = {"derived_values": [{"name": "x", "expression": "curtailment()"}]}

    # Act
    response = post(inputs, f"{network_url()}/derived-values:check", body)

    # Assert
    assert response.status_code == 200, response.text
    (checked,) = response.json()["derived_values"]
    assert checked["problems"] == []


@pytest.mark.parametrize(
    "formula",
    [
        pytest.param("supply({components})", id="a-measure"),
        pytest.param("{components}.p_nom_opt", id="a-solved-attribute"),
    ],
)
def test_a_built_in_that_reads_a_result_needs_a_solved_network(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch, formula: str
) -> None:
    # Arrange
    _declare_own(monkeypatch, formula)

    # Act
    response = _query(inputs, {"expression": "own(Generator)"})

    # Assert
    _assert_problem(response, 409, "network-not-solved")


def test_a_misspelt_filter_in_a_built_in_s_formula_refuses_the_call_as_not_yet(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _declare_own(monkeypatch, '{components}[carier="gas"].p_max_pu')

    # Act
    response = _query(inputs, {"expression": "2 * own(Generator)"})

    # Assert
    (error,) = _assert_problem(response, 422, "invalid-derived-values")["errors"]
    assert (error["message"], error["position"]) == (
        "`own` can't be used in a derived value yet.",
        4,
    )


def test_a_mean_over_time_of_a_built_in_that_reads_opex_is_answered_in_storage(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    operating_cost = BuiltIn(
        name="operating_cost",
        description="Each component's opex, under a name of its own.",
        unit="currency",
        formula="opex({components})",
        component_types=frozenset({"Generator"}),
    )
    monkeypatch.setattr(PyPSAFramework, "built_ins", property(lambda _: (operating_cost,)))

    # Act
    answer = _answer(client, {"expression": "mean(operating_cost(Generator), over=time)"})

    # Assert
    assert _series(answer) == [([], [0.0])]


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


def test_split_by_sign_on_a_measure_is_worked_out_in_storage(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage answers each group's whole figure and the part of it below zero beside it, so
    one statement splits by sign. A measure written on its own must split as the same measure
    inside a formula splits, both columns alike. No generator supplies less than nothing
    here, so the part below zero is zero; the test above splits a value that goes below it."""
    # Arrange
    body = {"split_by_sign": True}

    # Act
    measure = _answer_in_storage(client, {"expression": "supply(Generator)", **body}, monkeypatch)
    formula = _answer(client, {"expression": "supply(Generator) * 1", **body})

    # Assert
    assert measure["series"] == formula["series"]
    ((_, values),) = _series(measure)
    assert values[0] > 0


def test_a_yes_no_key_on_a_measure_reads_as_its_spelling(client: TestClient, solved: str) -> None:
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


def test_a_count_names_only_the_types_of_the_components_it_counts(
    client: TestClient, solved: str
) -> None:
    """Every load supplies nothing, so the count holds no load."""
    # Act
    answer = _answer(client, {"expression": "where(supply() > 0, supply())", "aggregate": "count"})

    # Assert
    assert answer["component_types"] == ["Generator", "Link", "Store"]


def test_a_count_reads_a_key_only_of_the_components_it_counts(
    client: TestClient, solved: str
) -> None:
    """Loads and stores hold no ``committable``, and none supplies more than 100 MWh in a
    snapshot, so the count groups the generator and the link it counts."""
    # Act
    answer = _answer(
        client,
        {
            "expression": "where(supply() > 100, supply())",
            "aggregate": "count",
            "group_by": ["committable"],
        },
    )

    # Assert
    assert answer["component_types"] == ["Generator", "Link"]
    assert sum(answer["series"][0]["values"]) == 2


def test_a_count_of_a_component_that_lacks_the_key_is_refused(
    client: TestClient, solved: str
) -> None:
    """The battery supplies energy, and a store holds no ``committable``."""
    # Act
    response = _query(
        client,
        {
            "expression": "where(supply() > 0, supply())",
            "aggregate": "count",
            "group_by": ["committable"],
        },
    )

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert problem["errors"] == [
        {
            "location": "body.group_by",
            "message": "Store components hold no 'committable' as one text value",
        }
    ]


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
def test_a_measure_answers_the_components_it_holds_no_value_for_as_a_formula_does(
    client: TestClient, solved: str, body: dict[str, Any]
) -> None:
    # Act
    measure = _answer(client, {"expression": "optimal_capacity(Load)", **body})
    formula = _answer(client, {"expression": "optimal_capacity(Load) * 1", **body})

    # Assert
    assert measure["keys"] == formula["keys"]
    assert measure["series"] == formula["series"]
    assert measure["component_types"] == formula["component_types"]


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


@pytest.mark.parametrize(
    "expression",
    [
        "sum(Generator.capital_cost)",
        "mean(Generator.capital_cost)",
        "min(Generator.capital_cost)",
        "max(abs(-Generator.capital_cost))",
    ],
)
def test_a_function_that_keeps_its_argument_s_unit_answers_that_unit(
    inputs: TestClient, expression: str
) -> None:
    # Act
    answer = _answer(inputs, {"expression": expression})

    # Assert
    assert answer["unit"] == "currency/MW"


def test_a_sum_over_components_keeps_the_unit_of_a_series(inputs: TestClient) -> None:
    # Act
    answer = _answer(inputs, {"expression": "sum(Generator.p_max_pu, over=components)"})

    # Assert
    assert answer["unit"] == "per unit"


@pytest.mark.parametrize(
    ("expression", "unit"),
    [
        ("sum(Generator.capital_cost)", "currency/MW"),
        ("sum(supply(Generator))", "MWh"),
        ("sum(Generator.p_max_pu)", None),
        ("mean(Generator.p_max_pu)", "per unit"),
        ("mean(supply(Generator))", None),
        ("mean(Generator.p_max_pu > 0.5)", None),
        ("count(Generator.p_max_pu > 0.5)", None),
        ("Generator.p_max_pu * 2", None),
        ("sum(Generator.", None),
    ],
)
def test_the_check_answers_the_unit_a_values_query_would(
    inputs: TestClient, expression: str, unit: str | None
) -> None:
    # Arrange
    body = {"derived_values": [{"name": "x", "expression": expression}]}

    # Act
    response = post(inputs, f"{network_url()}/derived-values:check", body)

    # Assert
    assert response.status_code == 200, response.text
    (checked,) = response.json()["derived_values"]
    assert checked["unit"] == unit


def test_a_reduction_over_time_answers_a_unit_only_where_it_keeps_one(
    client: TestClient, solved: str
) -> None:
    # Arrange
    formulas = ["sum(Generator.p)", "mean(Generator.p)", "sum(supply(Generator))"]
    formulas.append("mean(supply(Generator))")
    reduced = [("Generator.p", "sum"), ("Generator.p", "mean")]
    reduced += [("supply(Generator)", "sum"), ("supply(Generator)", "mean")]

    # Act
    units = {text: _answer(client, {"expression": text})["unit"] for text in formulas} | {
        f"{text} over_time={over_time}": _answer(
            client, {"expression": text, "over_time": over_time}
        )["unit"]
        for text, over_time in reduced
    }

    # Assert
    assert units == {
        "sum(Generator.p)": None,
        "mean(Generator.p)": "MW",
        "sum(supply(Generator))": "MWh",
        "mean(supply(Generator))": None,
        "Generator.p over_time=sum": None,
        "Generator.p over_time=mean": "MW",
        "supply(Generator) over_time=sum": "MWh",
        "supply(Generator) over_time=mean": None,
    }


@pytest.mark.calliope
def test_a_key_a_calliope_tech_node_inherits_from_its_tech_reads_as_a_formula_reads_it(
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
    formula = _answer(client, {"expression": "supply(TechNode) * 1", "group_by": ["source_unit"]})

    # Assert
    assert formula["keys"][0]["values"] == ["per_cap"]
    assert measure["keys"] == formula["keys"]


@pytest.mark.calliope
def test_a_lookup_a_calliope_tech_leaves_unset_groups_under_null_and_not_its_default(
    client: TestClient,
) -> None:
    # Arrange
    import tz_ps_calliope  # noqa: F401, PLC0415

    network = Network(name=NETWORK, framework="calliope")
    network.timesteps = list(_CALLIOPE_TIMESTEPS)
    network.add_component("Node", "region1")
    network.add_component("Node", "region2")
    network.add_component(
        "Tech", "ac", base_tech="transmission", link_from="region1", link_to="region2"
    )
    Project.create(PROJECT).save_network(network, title="inputs")
    _publish_supply("calliope", _CALLIOPE_TIMESTEPS, "Tech", "ac", "region1")

    # Act
    answer = _answer(client, {"expression": "supply(Tech)", "group_by": ["source_unit"]})

    # Assert
    assert answer["keys"][0]["values"] == [None]
    assert [series["values"] for series in answer["series"]] == [[3.0]]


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


def test_a_read_of_more_numbers_than_the_cap_is_refused_before_it_runs(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A group for each component over a long horizon is the shape that grows, and the read
    cap refuses it before any statement runs."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    _set_largest_read(monkeypatch, generators * snapshots - 1)
    answered = _record_statements(monkeypatch)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["time", "component"]})

    # Assert
    _assert_problem(response, 422, "query-too-large")
    assert answered == [], "a statement ran before the cap refused the read"


def test_a_time_window_narrows_what_the_read_cap_counts(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The statement reads the window alone, so the cap counts the window and not the
    horizon. The same read the cap refuses unwindowed answers inside a window."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    _set_largest_read(monkeypatch, generators * snapshots - 1)
    body = {"expression": _AVAILABLE, "group_by": ["time", "component"]}

    # Act
    answer = _answer(inputs, {**body, "time": {"offset": 0, "limit": snapshots - 1}})

    # Assert
    assert len(answer["keys"][0]["values"]) == generators
    assert answer["time"]["limit"] == snapshots - 1


def test_the_read_cap_counts_the_numbers_of_every_formula_of_a_query(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    # The statement reduces each generator's snapshots to one number.
    generators = 4
    _set_largest_read(monkeypatch, 2 * generators - 1)
    body = {"group_by": ["component"]}

    # Act
    alone = _query(inputs, {**body, "expression": _AVAILABLE})
    both = _query(inputs, {**body, "expressions": [_AVAILABLE, _AVAILABLE]})

    # Assert
    assert alone.status_code == 200, alone.text
    _assert_problem(both, 422, "query-too-large")


_CAPACITY_BY_COMPONENT_AND_BUS = {"expression": "Generator.p_nom", "group_by": ["component", "bus"]}
"""An answer of two keys with no time key lays each bus out over every generator, so it
holds more numbers than the groups storage answers."""


def _calculate_grid_numbers(client: TestClient, body: Mapping[str, Any]) -> int:
    answer = _answer(client, body)
    return len(answer["keys"][0]["values"]) * len(answer["series"])


def test_an_answer_whose_grid_is_over_the_cap_is_refused_before_any_statement_runs(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    assert grid > 4, "the grid holds more numbers than the four generators"
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", grid - 1)
    answered = _record_statements(monkeypatch)

    # Act
    response = _query(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)

    # Assert
    _assert_problem(response, 422, "query-too-large")
    assert answered == []


def test_the_read_cap_counts_a_grid_wider_than_the_read(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    _set_largest_read(monkeypatch, grid - 1)

    # Act
    response = _query(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)

    # Assert
    _assert_problem(response, 422, "query-too-large")


_COUNT_BY_COMPONENT_AND_BUS = {
    "filter": {
        "component_type": "Generator",
        "match": "all",
        "conditions": [{"key": "carrier", "operator": "in", "values": ["wind", "gas", "solar"]}],
    },
    "aggregate": "count",
    "group_by": ["component", "bus"],
}
_TWO_CAPACITIES_BY_COMPONENT_AND_BUS = {
    "expressions": ["Generator.p_nom", "Generator.p_nom * 2"],
    "group_by": ["component", "bus"],
}


def test_the_read_cap_counts_the_grid_of_a_count_of_a_filter(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _COUNT_BY_COMPONENT_AND_BUS)
    _set_largest_read(monkeypatch, grid - 1)

    # Act
    response = _query(inputs, _COUNT_BY_COMPONENT_AND_BUS)

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_the_read_cap_counts_the_grid_several_formulas_share(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each of the two formulas reads the four generators and lays out its own grid, and the
    answer lays both out again on one grid of their own."""
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    numbers = 2 * 4 + 2 * grid + 2 * grid
    _set_largest_read(monkeypatch, numbers)
    fits = _query(inputs, _TWO_CAPACITIES_BY_COMPONENT_AND_BUS)
    _set_largest_read(monkeypatch, numbers - 1)

    # Act
    response = _query(inputs, _TWO_CAPACITIES_BY_COMPONENT_AND_BUS)

    # Assert
    assert fits.status_code == 200, fits.text
    _assert_problem(response, 422, "query-too-large")


def test_a_shared_grid_over_the_cap_is_refused_before_any_statement_runs(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 2 * grid - 1)
    answered = _record_statements(monkeypatch)

    # Act
    response = _query(inputs, _TWO_CAPACITIES_BY_COMPONENT_AND_BUS)

    # Assert
    _assert_problem(response, 422, "query-too-large")
    assert answered == []


_COUNT_OF_GENERATORS = {**_COUNT_BY_COMPONENT_AND_BUS, "group_by": []}
_COUNT_OF_ONE_HELD_BY_COMPONENT_AND_BUS = {
    "expression": "where(Generator.p_nom > 25, Generator.p_nom)",
    "aggregate": "count",
    "group_by": ["component", "bus"],
}
"""Only one of the four generators holds a value, and a count answers only the groups that
hold one, so its answer is one number."""


def test_the_read_cap_counts_each_component_a_count_of_a_filter_counts(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _set_largest_read(monkeypatch, 3)

    # Act
    response = _query(inputs, _COUNT_OF_GENERATORS)

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_count_is_not_refused_for_a_grid_of_the_groups_that_hold_no_value(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", grid - 1)
    # The read holds a number for each of the four generators, and the answer one more.
    _set_largest_read(monkeypatch, 5)

    # Act
    answer = _answer(inputs, _COUNT_OF_ONE_HELD_BY_COMPONENT_AND_BUS)

    # Assert
    assert [series["values"] for series in answer["series"]] == [[1.0]]


_COUNT_OF_CAPACITY_BY_COMPONENT_AND_BUS = ValueQuery(
    expression="Generator.p_nom", aggregate=Aggregate.COUNT, group_by=("component", "bus")
)


def test_the_reservation_of_a_count_counts_the_grid_it_may_lay_out(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    _set_largest_read(monkeypatch, 100)

    # Act
    planned = Project.get(PROJECT).read_value_plan(NETWORK, _COUNT_OF_CAPACITY_BY_COMPONENT_AND_BUS)

    # Assert
    assert planned.reservation_bytes == get_read_limits().calculate_reservation_bytes(4 + grid)


def test_a_count_whose_grid_may_outgrow_the_budget_reserves_all_of_it(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _set_largest_read(monkeypatch, 6)

    # Act
    planned = Project.get(PROJECT).read_value_plan(NETWORK, _COUNT_OF_CAPACITY_BY_COMPONENT_AND_BUS)

    # Assert
    assert planned.reservation_bytes == get_read_limits().calculate_reservation_bytes(6)


def test_a_count_whose_grid_outgrows_what_it_reserved_is_refused(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every generator holds a capacity, so the count answers each group and lays out the
    whole grid, which the two numbers left after its read cannot hold."""
    # Arrange
    grid = _calculate_grid_numbers(inputs, _CAPACITY_BY_COMPONENT_AND_BUS)
    assert grid > 2
    _set_largest_read(monkeypatch, 6)

    # Act
    response = _query(inputs, _CAPACITY_BY_COMPONENT_AND_BUS | {"aggregate": "count"})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_time_window_narrows_what_the_answer_cap_counts(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chart of a value over time opens on a window of the horizon, and the answer holds
    that window alone. The cap counts the window, so a chart that the whole horizon would
    not fit still draws."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", generators * snapshots - 1)
    body = {"expression": _AVAILABLE, "group_by": ["time", "component"]}

    # Act
    answer = _answer(inputs, {**body, "time": {"offset": 0, "limit": snapshots - 1}})

    # Assert
    assert answer["time"]["limit"] == snapshots - 1


def test_an_answer_with_no_time_key_counts_one_number_for_each_group(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chart with no time key reduces every timestep away, so its answer holds one number
    for each group. The cap counts that, and not the timesteps the read covered, so a cap
    below the read still draws the chart."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", generators * snapshots - 1)

    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, "group_by": ["component"]})

    # Assert
    assert len(answer["keys"][0]["values"]) == generators
    assert len(_series(answer)) == 1


def test_an_answer_of_one_number_for_each_group_past_the_cap_is_refused(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 3)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["component"]})

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_a_split_answer_counts_each_column_twice(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A split by sign answers the part below zero beside the whole figure, so the caller
    holds twice the columns. A cap that counted them once would let an answer of twice its
    own figure through."""
    # Arrange
    snapshots = len(_SNAPSHOTS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", snapshots * 2 - 1)
    body = {"expression": f"{_AVAILABLE} - 10", "group_by": ["time"]}

    # Act
    whole = _answer(inputs, body)
    split = _query(inputs, {**body, "split_by_sign": True})

    # Assert
    assert len(_series(whole)[0][1]) == snapshots
    _assert_problem(split, 422, "query-too-large")


def test_a_split_grid_of_two_keys_counts_each_column_twice(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The grid of two keys with no time key holds the first key's values against every
    combination of the rest, and a split by sign holds each of those twice. The cap that
    runs before that grid counts both, where the cap on the rows storage answered does
    not reach it."""
    # Arrange
    generators, buses = 4, 2
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", generators * buses * 2 - 1)
    body = {"expression": f"{_AVAILABLE} - 10", "group_by": ["component", "bus"]}

    # Act
    whole = _answer(inputs, body)
    split = _query(inputs, {**body, "split_by_sign": True})

    # Assert
    assert len(_series(whole)) == buses
    _assert_problem(split, 422, "query-too-large")


def test_an_input_the_version_holds_no_series_for_reads_one_number_but_answers_over_time(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The fixture stores no ``marginal_cost`` series, although the framework says it may
    vary over time. Storage reads one number for each component rather than a row for each
    component and timestep, but the answer says what the declared plan says: the value
    varies over time, and the mean covers the four snapshots."""
    # Arrange
    body = {"expression": "Generator.marginal_cost", "group_by": ["carrier"]}
    declared = _answer_on_the_declared_plan(inputs, body, monkeypatch)
    answered = _record_statements(monkeypatch)

    # Act
    flat = _answer(inputs, body)

    # Assert
    assert not any(plan.has_time for plan in answered)
    assert flat["varies_over_time"] is True
    assert flat["time"] == declared["time"]
    _assert_same_series(flat, declared)


def test_an_answer_of_no_groups_still_counts_its_columns(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A selection that matches nothing answers one series of nulls, one for each column, so
    a cap that counted its groups would count none of them and let any horizon through."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", len(_SNAPSHOTS) - 1)

    # Act
    response = _query(
        inputs, {"expression": 'Generator[carrier="none"].p_max_pu', "group_by": ["time"]}
    )

    # Assert
    _assert_problem(response, 422, "query-too-large")


def test_an_answer_of_few_numbers_is_read_however_many_values_it_covers(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cap counts the numbers the answer holds, not the values the formula reads. The
    four generators grouped by their three carriers answer fewer numbers than one group for
    each of them, so a cap that refuses the components answers the carriers."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", generators * snapshots - 1)

    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, "group_by": ["time", "carrier"]})

    # Assert
    assert [key["values"] for key in answer["keys"]] == [["wind", "gas", "solar"]]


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
    formula = _answer(client, {"expression": 'Generator[carrier="none"].p_nom', **body})

    # Assert
    for answer in (measure, formula):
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


def _read_figure(client: TestClient, name: str) -> dict[str, Any]:
    response = client.get("/api/frameworks/pypsa/figures")
    _expect_ok(response)
    found = next(held for held in response.json()["figures"] if held["name"] == name)
    assert isinstance(found, dict)
    return found


def _answer_the_declared_query(client: TestClient, name: str) -> dict[str, Any]:
    figure = _read_figure(client, name)
    return _answer(
        client,
        {
            "expression": figure["expression"],
            "group_by": [figure["group_by"]],
            "aggregate": figure["aggregate"],
        },
    )


def test_a_grouped_figure_s_declared_query_answers_one_row_for_each_key(
    inputs: TestClient,
) -> None:
    """The query the figures read tells a client to send, sent exactly as described.
    g1 is 10 MW of gas, g2 20 and g3 30 of wind, g4 5 of solar."""
    # Act
    answer = _answer_the_declared_query(inputs, "installed_generator_capacity_by_carrier")

    # Assert
    assert answer["keys"][0]["values"] == ["wind", "gas", "solar"]
    assert _series(answer) == [([], [50.0, 10.0, 5.0])]


def test_the_other_grouped_figure_s_declared_query_answers_its_own_component_type(
    inputs: TestClient,
) -> None:
    """Decision 17 declares one grouped figure for each component type, so each one's
    declaration must reach the query. s1 is 7 MW of battery, s2 3 and s3 4 of
    pumped-hydro."""
    # Arrange
    for response in add_components(
        inputs,
        (
            {
                "component_type": "StorageUnit",
                "name": "s1",
                "bus": "b1",
                "carrier": "battery",
                "p_nom": 7.0,
            },
            {
                "component_type": "StorageUnit",
                "name": "s2",
                "bus": "b2",
                "carrier": "battery",
                "p_nom": 3.0,
            },
            {
                "component_type": "StorageUnit",
                "name": "s3",
                "bus": "b2",
                "carrier": "pumped-hydro",
                "p_nom": 4.0,
            },
        ),
    ):
        _expect_ok(response)

    # Act
    answer = _answer_the_declared_query(inputs, "installed_storage_capacity_by_carrier")

    # Assert
    assert answer["component_types"] == ["StorageUnit"]
    assert answer["keys"][0]["values"] == ["battery", "pumped-hydro"]
    assert _series(answer) == [([], [10.0, 4.0])]


@pytest.mark.parametrize("name", ["curtailment"])
def test_a_scalar_figure_s_declared_query_is_answered_on_a_solved_network(
    client: TestClient, solved: str, name: str
) -> None:
    """The expression the figures read gives, sent as it describes, answers a number rather
    than a refusal or a gap."""
    # Arrange
    figure = _read_figure(client, name)
    assert figure["group_by"] is None
    assert figure["aggregate"] is None

    # Act
    answer = _answer(client, {"expression": figure["expression"], "group_by": []})

    # Assert
    assert answer["keys"] == []
    assert [len(held["values"]) for held in answer["series"]] == [1]
    assert isinstance(answer["series"][0]["values"][0], (int, float))


@pytest.mark.parametrize(
    ("name", "detail"),
    [
        ("co2_emissions", "Generator `sa_gas` names no carrier."),
        ("peak_line_loading", "The two sides share no component."),
    ],
)
def test_a_scalar_figure_this_network_cannot_answer_is_refused_rather_than_left_empty(
    client: TestClient, solved: str, name: str, detail: str
) -> None:
    """The other two scalar figures cannot run on this network. ``co2_emissions`` steps
    through ``Generator.carrier`` and ``sa_gas`` names none. ``peak_line_loading`` divides
    ``Line.p0`` by ``Line.s_nom_opt`` and this network models transmission as Links, so
    neither side matches a component."""
    # Arrange
    figure = _read_figure(client, name)

    # Act
    response = _query(client, {"expression": figure["expression"], "group_by": []})

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    assert problem["detail"].startswith(detail)


@pytest.fixture
def filtered_network(client: TestClient) -> TestClient:
    """Five generators on two buses, g5 with no carrier; only wind is a Carrier."""
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, timesteps=_SNAPSHOTS))
    buses = (
        {"component_type": "Bus", "name": "b1", "location": "DE", "v_nom": 380.0},
        {"component_type": "Bus", "name": "b2", "location": "FR", "v_nom": 220.0},
        {"component_type": "Carrier", "name": "wind", "co2_emissions": 0.0},
    )
    generators = (
        {"component_type": "Generator", "name": "g1", "carrier": "gas", "bus": "b1", "p_nom": 10.0},
        {
            "component_type": "Generator",
            "name": "g2",
            "carrier": "wind",
            "bus": "b1",
            "p_nom": 20.0,
            "p_nom_extendable": True,
        },
        {
            "component_type": "Generator",
            "name": "g3",
            "carrier": "wind",
            "bus": "b2",
            "p_nom": 30.0,
        },
        {
            "component_type": "Generator",
            "name": "g4",
            "carrier": "solar",
            "bus": "b2",
            "p_nom": 5.0,
        },
        {"component_type": "Generator", "name": "g5", "bus": "b2", "p_nom": 50.0},
    )
    for response in add_components(client, (*buses, *generators)):
        _expect_ok(response)
    return client


def _filter(
    *conditions: tuple[str, str, Sequence[str | None]], match: str = "all"
) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        "match": match,
        "conditions": [
            {"key": key, "operator": operator, "values": values}
            for key, operator, values in conditions
        ],
    }


@pytest.mark.parametrize(
    ("value_filter", "kept"),
    [
        pytest.param(_filter(("carrier", "in", ["wind"])), ["g2", "g3"], id="in"),
        pytest.param(
            _filter(("carrier", "not in", ["wind"])),
            ["g1", "g4", "g5"],
            id="not-in-keeps-a-component-with-no-value",
        ),
        pytest.param(_filter(("bus.location", "in", ["DE"])), ["g1", "g2"], id="in-through-bus"),
        pytest.param(
            _filter(("bus.location", "not in", ["DE"])), ["g3", "g4", "g5"], id="not-in-through-bus"
        ),
        pytest.param(_filter(("p_nom_extendable", "in", ["True"])), ["g2"], id="a-yes-no-key"),
        pytest.param(
            _filter(("carrier", "in", ["wind"]), ("bus.location", "in", ["FR"])),
            ["g3"],
            id="all-intersects",
        ),
        pytest.param(
            _filter(("carrier", "in", ["gas"]), ("bus.location", "in", ["FR"]), match="any"),
            ["g1", "g3", "g4", "g5"],
            id="any-unites",
        ),
        pytest.param(_filter(), ["g1", "g2", "g3", "g4", "g5"], id="no-conditions-keeps-all"),
        pytest.param(_filter(("p_nom", ">", ["20"])), ["g3", "g5"], id="greater"),
        pytest.param(_filter(("p_nom", ">=", ["20"])), ["g2", "g3", "g5"], id="greater-equal"),
        pytest.param(_filter(("p_nom", "<", ["20"])), ["g1", "g4"], id="less"),
        pytest.param(_filter(("p_nom", "<=", ["20"])), ["g1", "g2", "g4"], id="less-equal"),
        pytest.param(_filter(("p_nom", "=", ["20"])), ["g2"], id="equal"),
        pytest.param(_filter(("p_nom", "!=", ["20"])), ["g1", "g3", "g4", "g5"], id="not-equal"),
        pytest.param(_filter(("bus.v_nom", ">", ["300"])), ["g1", "g2"], id="greater-via-bus"),
        pytest.param(
            _filter(("bus.v_nom", ">=", ["220"])),
            ["g1", "g2", "g3", "g4", "g5"],
            id="greater-equal-via-bus",
        ),
        pytest.param(_filter(("bus.v_nom", "<", ["380"])), ["g3", "g4", "g5"], id="less-via-bus"),
        pytest.param(
            _filter(("bus.v_nom", "<=", ["220"])), ["g3", "g4", "g5"], id="less-equal-via-bus"
        ),
        pytest.param(_filter(("bus.v_nom", "=", ["380"])), ["g1", "g2"], id="equal-via-bus"),
        pytest.param(
            _filter(("bus.v_nom", "!=", ["380"])), ["g3", "g4", "g5"], id="not-equal-via-bus"
        ),
        pytest.param(_filter(("carrier", "in", [None])), ["g5"], id="in-null-keeps-no-value"),
        pytest.param(
            _filter(("carrier", "in", ["gas", None])), ["g1", "g5"], id="in-a-value-or-null"
        ),
        pytest.param(
            _filter(("carrier", "not in", [None])),
            ["g1", "g2", "g3", "g4"],
            id="not-in-null-drops-no-value",
        ),
        pytest.param(
            _filter(("p_nom_max", ">", ["100"])),
            ["g1", "g2", "g3", "g4", "g5"],
            id="a-number-default-compares-as-a-number",
        ),
        pytest.param(
            _filter(("carrier.co2_emissions", "!=", ["1"])),
            ["g2", "g3"],
            id="not-equal-keeps-only-a-target-that-holds-a-value",
        ),
    ],
)
def test_a_filter_keeps_only_the_components_its_conditions_match(
    filtered_network: TestClient, value_filter: dict[str, Any], kept: list[str]
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {"expression": "Generator.p_nom", "group_by": ["component"], "filter": value_filter},
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == kept


def test_a_filtered_formula_answers_what_the_same_selection_answers(
    filtered_network: TestClient,
) -> None:
    # Arrange
    body = {"group_by": ["bus"], "aggregate": "max"}
    value_filter = _filter(("carrier", "in", ["wind", "solar"]))

    # Act
    filtered = _answer(
        filtered_network, {"expression": "Generator.p_nom", "filter": value_filter, **body}
    )
    selected = _answer(
        filtered_network, {"expression": 'Generator[carrier in ("wind", "solar")].p_nom', **body}
    )

    # Assert
    assert filtered["keys"] == selected["keys"]
    assert filtered["series"] == selected["series"]


def test_a_filtered_plain_measure_is_grouped_in_storage_as_the_same_selection(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    body = {"group_by": ["carrier"]}
    value_filter = _filter(("bus", "in", ["SA"]))

    # Act
    filtered = _answer_in_storage(
        client, {"expression": "supply(Generator)", "filter": value_filter, **body}, monkeypatch
    )
    selected = _answer(client, {"expression": 'supply(Generator[bus in ("SA")])', **body})

    # Assert
    assert filtered["keys"] == selected["keys"]
    assert _series(filtered) == [
        (groups, pytest.approx(values)) for groups, values in _series(selected)
    ]


@pytest.mark.parametrize(
    ("body", "keys", "series"),
    [
        pytest.param({"filter": _filter()}, [], [([], [5.0])], id="every-component"),
        pytest.param(
            {"filter": _filter(("carrier", "in", ["wind"]))}, [], [([], [2.0])], id="matched"
        ),
        pytest.param(
            {"filter": _filter(), "group_by": ["bus"]},
            [{"by": "bus", "values": ["b2", "b1"], "total": 2, "has_other": False}],
            [([], [3.0, 2.0])],
            id="by-bus",
        ),
        pytest.param(
            {
                "filter": _filter(("bus.location", "in", ["DE"]), match="any"),
                "group_by": ["carrier"],
            },
            [{"by": "carrier", "values": ["gas", "wind"], "total": 2, "has_other": False}],
            [([], [1.0, 1.0])],
            id="by-carrier-matched",
        ),
        pytest.param(
            {
                "filter": _filter(),
                "group_by": ["carrier"],
                "limits": {"carrier": {"count": 1, "other": True}},
            },
            [{"by": "carrier", "values": ["wind"], "total": 4, "has_other": True}],
            [([], [2.0, 3.0])],
            id="a-limit-with-other",
        ),
        pytest.param(
            {"expression": "Generator.p_nom", "group_by": ["bus"]},
            [{"by": "bus", "values": ["b2", "b1"], "total": 2, "has_other": False}],
            [([], [3.0, 2.0])],
            id="a-formula-with-no-filter",
        ),
    ],
)
def test_a_count_answers_how_many_components_fall_in_each_group(
    filtered_network: TestClient,
    body: dict[str, Any],
    keys: list[dict[str, Any]],
    series: list[tuple[list[int], list[float]]],
) -> None:
    # Act
    answer = _answer(filtered_network, {"aggregate": "count", **body})

    # Assert
    assert answer["keys"] == keys
    assert _series(answer) == series
    assert answer["unit"] is None
    assert answer["varies_over_time"] is False
    assert answer["time"] is None
    assert answer["results_run_id"] is None
    assert answer["aggregate"] == "count"
    assert answer["component_types"] == ["Generator"]


def test_a_count_of_a_filter_that_keeps_nothing_answers_zero(filtered_network: TestClient) -> None:
    # Act
    answer = _answer(
        filtered_network, {"aggregate": "count", "filter": _filter(("carrier", "in", ["coal"]))}
    )

    # Assert
    assert _series(answer) == [([], [0.0])]
    assert answer["component_types"] == []


def test_a_count_of_a_filter_echoes_no_expression(filtered_network: TestClient) -> None:
    # Act
    answer = _answer(filtered_network, {"aggregate": "count", "filter": _filter()})

    # Assert
    assert answer["expression"] == ""


@pytest.mark.parametrize(
    ("body", "location"),
    [
        pytest.param(
            {"filter": _filter(("colour", "in", ["red"]))},
            "body.filter.conditions.0.key",
            id="a-key-the-type-does-not-hold",
        ),
        pytest.param(
            {"filter": _filter(("bus.location.x", "in", ["DE"]))},
            "body.filter.conditions.0.key",
            id="a-second-step",
        ),
        pytest.param(
            {"filter": _filter(("carrier.location", "in", ["DE"]))},
            "body.filter.conditions.0.key",
            id="a-step-through-no-reference",
        ),
        pytest.param(
            {"filter": _filter(("p_nom_opt", ">", ["1"]))},
            "body.filter.conditions.0.key",
            id="an-output-field",
        ),
        pytest.param(
            {"filter": _filter(("p_max_pu", ">", ["0.5"]))},
            "body.filter.conditions.0.key",
            id="a-key-that-varies-over-time",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", "in", ["10"]))},
            "body.filter.conditions.0.operator",
            id="in-on-a-number",
        ),
        pytest.param(
            {"filter": _filter(("carrier", ">", ["1"]))},
            "body.filter.conditions.0.operator",
            id="a-comparison-on-text",
        ),
        pytest.param(
            {"filter": _filter(("p_nom_extendable", "=", ["1"]))},
            "body.filter.conditions.0.operator",
            id="a-comparison-on-yes-no",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", "in", ["10"]), ("p_nom", ">", ["1", "2"]), match="any")},
            "body.filter.conditions.0.operator",
            id="the-first-refusal-is-answered",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", ">", ["1", "2"]))},
            "body.filter.conditions.0.values",
            id="a-comparison-of-two-values",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", ">", ["big"]))},
            "body.filter.conditions.0.values",
            id="a-comparison-of-text",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", ">", [None]))},
            "body.filter.conditions.0.values",
            id="a-comparison-with-null",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", "!=", ["NaN"]))},
            "body.filter.conditions.0.values",
            id="a-comparison-with-nan",
        ),
        pytest.param(
            {"filter": _filter(("p_nom", "<", ["inf"]))},
            "body.filter.conditions.0.values",
            id="a-comparison-with-infinity",
        ),
        pytest.param(
            {"filter": _filter(("carrier.", "in", ["gas"]))},
            "body.filter.conditions.0.key",
            id="a-key-with-an-empty-step",
        ),
        pytest.param(
            {"filter": {**_filter(), "component_type": "Bus"}},
            "body.filter.component_type",
            id="a-type-the-formula-does-not-read",
        ),
        pytest.param(
            {"filter": _filter(("carrier", "in", ["coal"])), "group_by": ["not_a_field"]},
            "body.group_by",
            id="a-key-the-formula-does-not-hold-when-nothing-is-kept",
        ),
    ],
)
def test_a_filter_the_network_refuses_answers_validation_failed_at_the_field(
    filtered_network: TestClient, body: dict[str, Any], location: str
) -> None:
    # Act
    response = _query(filtered_network, {"expression": "Generator.p_nom", **body})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


@pytest.mark.parametrize(
    ("body", "location"),
    [
        pytest.param({"aggregate": "count"}, "body.aggregate", id="a-count-of-nothing"),
        pytest.param(
            {"aggregate": "count", "filter": {**_filter(), "component_type": "Nowhere"}},
            "body.filter.component_type",
            id="a-type-the-framework-lacks",
        ),
        pytest.param({"filter": _filter()}, "body.expression", id="no-expression-and-no-count"),
        pytest.param(
            {"aggregate": "count", "filter": _filter(), "group_by": ["time"]},
            "body.group_by",
            id="a-count-by-time",
        ),
        pytest.param(
            {"aggregate": "count", "filter": _filter(), "time": {"offset": 1}},
            "body.time",
            id="a-count-in-a-window",
        ),
        pytest.param(
            {"aggregate": "count", "filter": _filter(), "split_by_sign": True},
            "body.split_by_sign",
            id="a-count-split-by-sign",
        ),
        pytest.param(
            {
                "aggregate": "count",
                "filter": _filter(("carrier", "in", ["coal"])),
                "group_by": ["not_a_field"],
            },
            "body.group_by",
            id="a-key-the-type-does-not-hold-when-nothing-is-kept",
        ),
        pytest.param(
            {
                "aggregate": "count",
                "expression": "Generator.p_nom",
                "filter": _filter(("carrier", "in", ["coal"])),
                "group_by": ["not_a_field"],
            },
            "body.group_by",
            id="a-key-the-formula-does-not-hold-when-nothing-is-kept",
        ),
        pytest.param(
            {"aggregate": "count", "filter": _filter(), "over_time": "sum"},
            "body.over_time",
            id="a-count-reduced-over-time",
        ),
        pytest.param(
            {"aggregate": "count", "expression": "Generator.p", "time": {"offset": 1}},
            "body.time",
            id="a-count-in-a-window-before-the-formula-is-read",
        ),
        pytest.param(
            {"aggregate": "count", "expression": "supply(Generator)", "group_by": ["time"]},
            "body.group_by",
            id="a-count-by-time-before-the-formula-is-read",
        ),
        pytest.param(
            {"aggregate": "count", "expression": "sum(Generator.p_nom)"},
            "body.aggregate",
            id="a-count-of-a-formula-with-no-components",
        ),
        pytest.param(
            {"aggregate": "count", "expression": 'Generator["g1"].p_nom'},
            "body.aggregate",
            id="a-count-of-one-named-component",
        ),
    ],
)
def test_a_count_the_query_cannot_answer_answers_validation_failed(
    filtered_network: TestClient, body: dict[str, Any], location: str
) -> None:
    # Act
    response = _query(filtered_network, body)

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


@pytest.mark.parametrize(
    ("carriers", "values"),
    [
        pytest.param(["gas", "wind"], {"g1": 20.0, "g2": 30.0, "g3": 40.0}, id="named-kept"),
        pytest.param(["wind"], {"g2": 30.0, "g3": 40.0}, id="named-left-out"),
    ],
)
def test_a_filter_leaves_a_reference_to_one_named_component_a_single_value(
    filtered_network: TestClient, carriers: list[str], values: dict[str, float]
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": 'Generator["g1"].p_nom + Generator.p_nom',
            "group_by": ["component"],
            "filter": _filter(("carrier", "in", carriers)),
        },
    )

    # Assert
    (key,) = answer["keys"]
    (series,) = answer["series"]
    assert dict(zip(key["values"], series["values"], strict=True)) == values


@pytest.mark.parametrize(
    ("value_filter", "keys", "series"),
    [
        pytest.param(
            _filter(),
            [{"by": "bus.location", "values": ["FR", "DE"], "total": 2, "has_other": False}],
            [([], [3.0, 2.0])],
            id="every-value",
        ),
        pytest.param(
            _filter(("carrier", "in", ["wind"])),
            [{"by": "bus.location", "values": ["DE", "FR"], "total": 2, "has_other": False}],
            [([], [1.0, 1.0])],
            id="under-the-other-rows",
        ),
    ],
)
def test_a_count_groups_by_a_key_one_step_through_a_reference(
    filtered_network: TestClient,
    value_filter: dict[str, Any],
    keys: list[dict[str, Any]],
    series: list[tuple[list[int], list[float]]],
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {"aggregate": "count", "group_by": ["bus.location"], "filter": value_filter},
    )

    # Assert
    assert answer["keys"] == keys
    assert _series(answer) == series


def test_a_formula_the_language_refuses_is_answered_before_its_filter(
    filtered_network: TestClient,
) -> None:
    # Act
    response = _query(
        filtered_network,
        {"expression": "Generator.p_nom +", "filter": _filter(("colour", "in", ["red"]))},
    )

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")


def test_a_filter_and_a_selection_of_the_formula_both_apply(filtered_network: TestClient) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": 'Generator[carrier in ("wind", "solar")].p_nom',
            "group_by": ["component"],
            "filter": _filter(("bus.location", "in", ["FR"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["g3", "g4"]


@pytest.mark.parametrize(
    ("expression", "carriers"),
    [
        pytest.param("Generator.p_nom + Generator.p_nom", ["coal"], id="keeps-nothing"),
        pytest.param(
            'Generator[carrier="gas"].p_nom + Generator[carrier in ("gas", "wind")].p_nom',
            ["wind"],
            id="removes-the-only-shared-component",
        ),
    ],
)
def test_a_filtered_formula_that_keeps_nothing_answers_no_rows(
    filtered_network: TestClient, expression: str, carriers: list[str]
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": expression,
            "group_by": ["carrier"],
            "filter": _filter(("carrier", "in", carriers)),
        },
    )

    # Assert
    assert answer["series"] == []
    assert answer["component_types"] == []


def test_a_count_of_a_filtered_formula_that_keeps_nothing_answers_zero(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "aggregate": "count",
            "expression": "Generator.p_nom + Generator.p_nom",
            "filter": _filter(("carrier", "in", ["coal"])),
        },
    )

    # Assert
    assert _series(answer) == [([], [0.0])]


def test_an_operator_a_number_key_cannot_take_is_refused_at_the_operator(
    filtered_network: TestClient,
) -> None:
    # Arrange
    query = ValueQuery(
        aggregate=Aggregate.COUNT,
        filter=ValueFilter(
            "Generator", conditions=(FilterCondition("p_nom", FilterOperator.LIKE, ("1*",)),)
        ),
    )

    # Act
    with pytest.raises(InvalidValueQueryError) as refused:
        Project.get(PROJECT).read_grouped_values(NETWORK, query)

    # Assert
    assert refused.value.field == "filter.conditions.0.operator"


def test_a_count_of_a_formula_counts_only_the_components_that_hold_a_value(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {"aggregate": "count", "expression": "where(Generator.p_nom > 15, Generator.p_nom)"},
    )

    # Assert
    assert _series(answer) == [([], [3.0])]


def test_a_number_held_as_a_constant_is_compared_as_its_value(client: TestClient) -> None:
    # Arrange
    network = Network(name=NETWORK, framework="pypsa")
    network.add_component("Bus", "b1")
    network.add_component("Generator", "constant", bus="b1")
    network.add_component("Generator", "static", bus="b1", p_nom=50.0)
    held = network.find_component("Generator", "constant")
    assert held is not None
    held.set_parameter(
        Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(1000.0,))
    )
    Project.create(PROJECT).save_network(network, title="inputs")

    # Act
    answer = _answer(
        client,
        {
            "expression": "Generator.p_nom",
            "group_by": ["component"],
            "filter": _filter(("p_nom", ">", ["100"])),
        },
    )

    # Assert
    assert answer["keys"][0]["values"] == ["constant"]


def test_a_number_s_text_default_reads_as_no_value_in_a_formula(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network, {"expression": "Generator.p_nom_max", "group_by": ["component"]}
    )

    # Assert
    assert _series(answer) == [([], [None] * 5)]


def test_a_count_of_a_formula_that_reads_results_names_their_run(
    client: TestClient, solved: str
) -> None:
    # Act
    answer = _answer(client, {"aggregate": "count", "expression": "supply(Generator)"})

    # Assert
    assert answer["results_run_id"] == solved


def test_a_key_is_not_checked_against_a_reference_to_one_named_component(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": 'Generator.p_nom * Bus["b1"].v_nom',
            "group_by": ["p_nom_extendable"],
            "filter": _filter(("carrier", "in", ["coal"])),
        },
    )

    # Assert
    assert answer["series"] == []


def test_a_plain_measure_grouped_through_a_reference_reads_the_target_s_values(
    client: TestClient, solved: str
) -> None:
    # Act
    answer = _answer(client, {"expression": "supply(Generator)", "group_by": ["bus.carrier"]})

    # Assert
    (key,) = answer["keys"]
    assert key["values"] == ["AC"]


def _page(*conditions: tuple[str, str, Sequence[str | None]]) -> list[dict[str, Any]]:
    return [
        {"key": key, "operator": operator, "values": values} for key, operator, values in conditions
    ]


_PRODUCT = "sum(Generator.p_nom * Generator.marginal_cost)"


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(
            {"expression": _PRODUCT, "filter": _filter(("carrier", "in", ["coal"]))}, id="filter"
        ),
        pytest.param(
            {"expression": _PRODUCT, "page_conditions": _page(("carrier", "in", ["coal"]))},
            id="page",
        ),
        pytest.param(
            {
                "expression": 'sum(Generator[carrier = "wind"].p_nom * Generator.marginal_cost)',
                "filter": _filter(("carrier", "in", ["gas"])),
            },
            id="selection",
        ),
    ],
)
def test_a_sum_of_a_product_narrowed_until_its_sides_share_no_component_answers_no_unit(
    filtered_network: TestClient, body: Mapping[str, Any]
) -> None:
    # Act
    answer = _answer(filtered_network, body)

    # Assert
    assert answer["unit"] is None


def test_a_page_condition_and_a_filter_that_matches_any_keep_what_meets_both(
    filtered_network: TestClient,
) -> None:
    """The panel keeps gas or wind, g1 to g3, and the page keeps bus b1, g1 and g2. Folding
    the page condition into a filter that matches any would keep all three."""
    # Arrange
    value_filter = _filter(("carrier", "in", ["gas"]), ("carrier", "in", ["wind"]), match="any")

    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": "Generator.p_nom",
            "group_by": ["component"],
            "filter": value_filter,
            "page_conditions": _page(("bus", "in", ["b1"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["g1", "g2"]
    assert answer["ignored_page_keys"] == []


def test_a_component_is_kept_only_if_it_meets_every_page_condition(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": "Generator.p_nom",
            "group_by": ["component"],
            "page_conditions": _page(("bus", "in", ["b2"]), ("carrier", "not in", ["wind"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["g4", "g5"]


def test_a_page_condition_reads_a_key_one_step_through_a_reference(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": "Generator.p_nom",
            "group_by": ["component"],
            "page_conditions": _page(("bus.location", "in", ["DE"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["g1", "g2"]


def test_a_page_condition_on_a_key_the_type_lacks_changes_nothing_and_is_named(
    filtered_network: TestClient,
) -> None:
    # Arrange
    body = {"expression": "Generator.p_nom", "group_by": ["carrier"]}
    conditions = _page(
        ("s_nom", ">", ["1"]),
        ("x", ">", ["1"]),
        ("max_hours", ">", ["1"]),
        ("s_nom", "<", ["9"]),
        ("r", ">", ["1"]),
        ("bus0", "in", ["b1"]),
    )

    # Act
    plain = _answer(filtered_network, body)
    paged = _answer(filtered_network, {**body, "page_conditions": conditions})

    # Assert
    assert paged["ignored_page_keys"] == ["bus0", "max_hours", "r", "s_nom", "x"]
    assert plain["ignored_page_keys"] == []
    assert {**paged, "ignored_page_keys": []} == plain


def test_a_page_condition_applies_to_each_type_that_holds_its_key_and_names_the_rest(
    filtered_network: TestClient,
) -> None:
    """The generators on b1 hold 30 MW, and the two buses 600 kV between them: a Bus holds
    no ``bus``, so every bus stays."""
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": "sum(Bus.v_nom) + sum(Generator.p_nom)",
            "page_conditions": _page(("bus", "in", ["b1"])),
        },
    )

    # Assert
    assert _series(answer) == [([], [630.0])]
    assert answer["ignored_page_keys"] == ["bus"]


def test_a_formula_that_reads_no_components_ignores_every_page_condition(
    client: TestClient, solved: str
) -> None:
    # Arrange
    conditions = _page(("carrier", "in", ["gas"]), ("bus", "in", ["SA"]))

    # Act
    plain = _answer(client, {"expression": "objective()"})
    paged = _answer(client, {"expression": "objective()", "page_conditions": conditions})

    # Assert
    assert paged["ignored_page_keys"] == ["bus", "carrier"]
    assert paged["series"] == plain["series"]


def test_a_count_of_a_filter_honours_the_page_conditions(filtered_network: TestClient) -> None:
    # Arrange
    body = {"aggregate": "count", "filter": _filter(("carrier", "in", ["wind"]))}

    # Act
    counted = _answer(filtered_network, {**body, "page_conditions": _page(("bus", "in", ["b1"]))})
    ignoring = _answer(
        filtered_network, {**body, "page_conditions": _page(("max_hours", ">", ["1"]))}
    )

    # Assert
    assert _series(counted) == [([], [1.0])]
    assert (_series(ignoring), ignoring["ignored_page_keys"]) == ([([], [2.0])], ["max_hours"])


def test_a_count_of_a_formula_honours_the_page_conditions(filtered_network: TestClient) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": "Generator.p_nom",
            "aggregate": "count",
            "group_by": ["carrier"],
            "page_conditions": _page(("bus", "in", ["b1"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["gas", "wind"]
    assert _series(answer) == [([], [1.0, 1.0])]


def test_a_plain_measure_under_a_page_condition_is_grouped_in_storage_as_the_same_selection(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    body = {"group_by": ["carrier"]}

    # Act
    paged = _answer_in_storage(
        client,
        {
            "expression": "supply(Generator)",
            "page_conditions": _page(("bus", "in", ["SA"])),
            **body,
        },
        monkeypatch,
    )
    selected = _answer(client, {"expression": 'supply(Generator[bus in ("SA")])', **body})

    # Assert
    assert paged["keys"] == selected["keys"]
    assert _series(paged) == [
        (groups, pytest.approx(values)) for groups, values in _series(selected)
    ]


@pytest.mark.parametrize(
    ("condition", "location"),
    [
        pytest.param(("p_nom", "in", ["10"]), "operator", id="a-number-key-with-a-membership"),
        pytest.param(("carrier", ">", ["1"]), "operator", id="a-text-key-with-a-comparison"),
        pytest.param(("p_nom", ">", ["1", "2"]), "values", id="a-comparison-with-two-numbers"),
    ],
)
def test_a_page_condition_its_key_s_type_refuses_answers_validation_failed_at_the_field(
    filtered_network: TestClient, condition: tuple[str, str, list[str]], location: str
) -> None:
    # Act
    response = _query(
        filtered_network,
        {
            "expression": "Generator.p_nom",
            "page_conditions": _page(("bus", "in", ["b1"]), condition),
        },
    )

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [
        f"body.page_conditions.1.{location}"
    ]


def test_a_page_condition_that_leaves_two_sides_nothing_in_common_answers_no_rows(
    filtered_network: TestClient,
) -> None:
    # Act
    answer = _answer(
        filtered_network,
        {
            "expression": (
                'Generator[carrier="gas"].p_nom + Generator[carrier in ("gas", "wind")].p_nom'
            ),
            "group_by": ["carrier"],
            "page_conditions": _page(("carrier", "in", ["wind"])),
        },
    )

    # Assert
    assert answer["series"] == []
    assert answer["component_types"] == []


def test_a_scalar_formula_worked_out_in_storage_honours_the_page_conditions(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Of the 313 the four generators hold over the 8 weighted hours, g1 and g2 on b1 hold
    35 and 130."""
    # Arrange
    body = {
        "expression": f"sum({_AVAILABLE})",
        "page_conditions": _page(("bus", "in", ["b1"]), ("s_nom", ">", ["1"])),
    }

    # Act
    response = _query_in_storage(inputs, body, monkeypatch)

    # Assert
    assert response.status_code == 200, response.text
    answer = response.json()
    assert _series(answer) == [([], [165.0])]
    assert answer["ignored_page_keys"] == ["s_nom"]


def test_a_query_with_neither_new_field_answers_as_it_did_with_two_empty_lists_more(
    inputs: TestClient,
) -> None:
    """Available power summed inside each snapshot and averaged over the 8 hours of the
    four: wind 10, 16, 32 and 50, gas 10, 5, 5 and 0, and solar 5 throughout."""
    # Act
    answer = _answer(inputs, {"expression": _AVAILABLE, "group_by": ["carrier"]})

    # Assert
    version_id = answer.pop("version_id")
    assert version_id == get(inputs, network_url()).json()["version_id"]
    assert answer == {
        "results_run_id": None,
        "expression": _AVAILABLE,
        "unit": None,
        "varies_over_time": True,
        "component_types": ["Generator"],
        "aggregate": "sum",
        "time": {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        "keys": [
            {"by": "carrier", "values": ["wind", "solar", "gas"], "total": 3, "has_other": False}
        ],
        "series": [{"groups": [], "values": [29.75, 5.0, 4.375], "negative": None}],
        "ignored_page_keys": [],
        "columns": [],
    }


_GAS_CAPACITY = 'Generator[carrier="gas"].p_nom'
_GAS_COST = 'Generator[carrier="gas"].marginal_cost'
_EVERY_CAPITAL_COST = "Generator.capital_cost"


def test_several_formulas_answer_a_column_each_over_one_set_of_rows(inputs: TestClient) -> None:
    """Gas is the one carrier the first two formulas hold; the third holds wind and solar
    too, which are rows with no value in the other two columns."""
    # Act
    answer = _answer(
        inputs,
        {
            "expressions": [_GAS_CAPACITY, _GAS_COST, _EVERY_CAPITAL_COST],
            "group_by": ["carrier"],
        },
    )

    # Assert
    assert answer["keys"] == [
        {"by": "carrier", "values": ["gas", "wind", "solar"], "total": 3, "has_other": False}
    ]
    assert [(column["expression"], column["series"]) for column in answer["columns"]] == [
        (_GAS_CAPACITY, [{"groups": [], "values": [10.0, None, None], "negative": None}]),
        (_GAS_COST, [{"groups": [], "values": [10.0, None, None], "negative": None}]),
        (_EVERY_CAPITAL_COST, [{"groups": [], "values": [10.0, 50.0, 5.0], "negative": None}]),
    ]


def test_each_column_answers_what_its_formula_answers_alone(inputs: TestClient) -> None:
    # Arrange
    formulas = [_EVERY_CAPITAL_COST, "Generator.p_nom", _AVAILABLE]
    body = {"group_by": ["carrier"], "aggregate": "max", "over_time": "mean"}

    # Act
    together = _answer(inputs, {"expressions": formulas, **body})
    alone = [_answer(inputs, {"expression": formula, **body}) for formula in formulas]

    # Assert
    assert [
        (column["expression"], column["unit"], column["component_types"])
        for column in together["columns"]
    ] == [(held["expression"], held["unit"], held["component_types"]) for held in alone]
    for column, held in zip(together["columns"], alone, strict=True):
        by_group = dict(zip(held["keys"][0]["values"], held["series"][0]["values"], strict=True))
        assert column["series"][0]["values"] == [
            by_group.get(group) for group in together["keys"][0]["values"]
        ]


def test_the_top_of_the_answer_repeats_the_first_column(inputs: TestClient) -> None:
    # Act
    answer = _answer(
        inputs, {"expressions": [_EVERY_CAPITAL_COST, _GAS_CAPACITY], "group_by": ["carrier"]}
    )

    # Assert
    first = answer["columns"][0]
    assert {name: answer[name] for name in first} == first


def test_several_formulas_over_two_keys_line_up_series_for_series(inputs: TestClient) -> None:
    """One series for each bus, its values along the carriers. Gas sits on b1 alone."""
    # Act
    answer = _answer(
        inputs,
        {"expressions": [_GAS_CAPACITY, _EVERY_CAPITAL_COST], "group_by": ["carrier", "bus"]},
    )

    # Assert
    assert [(key["by"], key["values"]) for key in answer["keys"]] == [
        ("carrier", ["gas", "wind", "solar"]),
        ("bus", ["b1", "b2"]),
    ]
    assert [_series(column) for column in answer["columns"]] == [
        [([0], [10.0, None, None]), ([1], [None, None, None])],
        [([0], [10.0, 20.0, None]), ([1], [None, 30.0, 5.0])],
    ]


def test_a_page_condition_and_a_filter_apply_to_every_formula(inputs: TestClient) -> None:
    # Act
    answer = _answer(
        inputs,
        {
            "expressions": ["Generator.p_nom", _EVERY_CAPITAL_COST],
            "group_by": ["component"],
            "filter": _filter(("carrier", "in", ["wind", "solar"])),
            "page_conditions": _page(("bus", "in", ["b2"]), ("s_nom", ">", ["1"])),
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == ["g3", "g4"]
    assert [sorted(column["series"][0]["values"]) for column in answer["columns"]] == [
        [5.0, 30.0],
        [5.0, 30.0],
    ]
    assert answer["ignored_page_keys"] == ["s_nom"]


def test_a_time_window_reaches_only_the_formulas_that_vary_over_time(inputs: TestClient) -> None:
    """Wind holds 10 and 16 in the first two snapshots, of 1 and 2 hours: a mean of 14. A
    capital cost holds no time, so the window leaves it as it is."""
    # Act
    answer = _answer(
        inputs,
        {
            "expressions": [_EVERY_CAPITAL_COST, _AVAILABLE],
            "group_by": ["carrier"],
            "time": {"offset": 0, "limit": 2},
        },
    )

    # Assert
    rows = answer["keys"][0]["values"]
    capital_cost, available = (
        dict(zip(rows, column["series"][0]["values"], strict=True)) for column in answer["columns"]
    )
    assert capital_cost == {"wind": 50.0, "gas": 10.0, "solar": 5.0}
    assert available["wind"] == pytest.approx(14.0)


@pytest.mark.parametrize(
    ("expression", "whole", "window"),
    [
        pytest.param(f"max(sum({_AVAILABLE}, over=components))", 55.0, 26.0, id="a-peak"),
        pytest.param(f"sum({_AVAILABLE}, over=time)", 313.0, 25.0 + 26.0 * 2, id="a-sum-over-time"),
        pytest.param("sum(Generator.capital_cost)", 65.0, 65.0, id="a-formula-of-no-time"),
    ],
)
def test_a_window_narrows_the_snapshots_a_formula_with_no_time_axis_reads(
    inputs: TestClient, expression: str, whole: float, window: float
) -> None:
    # Act
    answers = [
        _answer(inputs, {"expression": expression, **body})
        for body in ({}, {"time": {"offset": 0, "limit": 2}})
    ]

    # Assert
    assert [_series(answer) for answer in answers] == [[([], [whole])], [([], [window])]]
    assert [answer["time"] for answer in answers] == [None, None]


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        pytest.param(f"max(sum({_AVAILABLE}, over=components))", 42.0, id="a-peak"),
        pytest.param(f"sum({_AVAILABLE}, over=time)", 26.0 * 2 + 42.0 * 3, id="a-sum-over-time"),
    ],
)
def test_a_window_that_starts_later_reads_its_own_snapshots(
    inputs: TestClient, expression: str, expected: float
) -> None:
    """The second and third snapshots hold 26 and 42 at weights 2 and 3."""
    # Act
    answer = _answer(inputs, {"expression": expression, "time": {"offset": 1, "limit": 2}})

    # Assert
    assert _series(answer) == [([], [expected])]


def test_a_window_past_the_snapshots_of_a_formula_with_no_time_axis_is_refused(
    inputs: TestClient,
) -> None:
    # Act
    response = _query(inputs, {"expression": "Generator.capital_cost", "time": {"offset": 4}})

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.time.offset"]


def test_a_window_reaches_a_column_that_sums_over_time_as_it_reaches_one_over_time(
    inputs: TestClient,
) -> None:
    """Wind holds 10 and 16 in the first two snapshots, of 1 and 2 hours: 42 summed and
    a mean of 14."""
    # Act
    answer = _answer(
        inputs,
        {
            "expressions": [f"sum({_AVAILABLE}, over=time)", _AVAILABLE],
            "group_by": ["carrier"],
            "time": {"offset": 0, "limit": 2},
        },
    )

    # Assert
    rows = answer["keys"][0]["values"]
    summed, available = (
        dict(zip(rows, column["series"][0]["values"], strict=True)) for column in answer["columns"]
    )
    assert summed["wind"] == pytest.approx(42.0)
    assert available["wind"] == pytest.approx(14.0)


def test_each_column_states_the_time_reduction_its_formula_takes_alone(
    client: TestClient, solved: str
) -> None:
    """On snapshots of unequal weight, a measure sums over time and a formula of inputs
    averages."""
    # Arrange
    formulas = ["supply(Generator)", _AVAILABLE]

    # Act
    together = _answer(client, {"expressions": formulas, "group_by": ["carrier"]})
    alone = [
        _answer(client, {"expression": formula, "group_by": ["carrier"]}) for formula in formulas
    ]

    # Assert
    assert [column["time"] for column in together["columns"]] == [held["time"] for held in alone]
    assert [held["time"]["reduced_by"] for held in alone] == ["sum", "mean"]


@pytest.mark.parametrize(
    ("body", "location"),
    [
        pytest.param({"expression": _AVAILABLE}, "body.expressions", id="with-an-expression"),
        pytest.param({"group_by": []}, "body.group_by", id="with-no-key"),
        pytest.param(
            {"group_by": ["carrier", "bus", "component"]}, "body.group_by", id="with-three-keys"
        ),
        pytest.param(
            {"expressions": [_AVAILABLE, _AVAILABLE], "group_by": ["time"]},
            "body.group_by",
            id="by-time",
        ),
        pytest.param({"split_by_sign": True}, "body.split_by_sign", id="split-by-sign"),
        pytest.param({"limits": {"carrier": {"count": 2}}}, "body.limits", id="with-a-limit"),
        pytest.param({"aggregate": "count", "filter": _filter()}, "body.aggregate", id="a-count"),
    ],
)
def test_several_formulas_refuse_what_only_one_formula_takes(
    inputs: TestClient, body: dict[str, Any], location: str
) -> None:
    # Act
    response = _query(
        inputs,
        {"expressions": [_EVERY_CAPITAL_COST, _GAS_CAPACITY], "group_by": ["carrier"], **body},
    )

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


def test_twenty_four_formulas_answer_twenty_four_columns(inputs: TestClient) -> None:
    # Act
    response = _query(inputs, {"expressions": [_EVERY_CAPITAL_COST] * 24, "group_by": ["carrier"]})

    # Assert
    assert response.status_code == 200, response.text
    assert len(response.json()["columns"]) == 24


@pytest.mark.parametrize("count", [0, 1, 25], ids=["none", "one", "twenty-five"])
def test_fewer_than_two_or_more_than_twenty_four_formulas_are_refused(
    inputs: TestClient, count: int
) -> None:
    # Act
    response = _query(
        inputs, {"expressions": [_EVERY_CAPITAL_COST] * count, "group_by": ["carrier"]}
    )

    # Assert
    _assert_problem(response, 422, "validation-failed")


def test_a_formula_the_language_refuses_among_several_is_located_at_its_place(
    inputs: TestClient,
) -> None:
    # Act
    response = _query(
        inputs, {"expressions": [_EVERY_CAPITAL_COST, "Generator.nope"], "group_by": ["carrier"]}
    )

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    assert [error["location"] for error in problem["errors"]] == ["body.expressions.1"]


def test_each_of_several_formulas_is_answered_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    answered = _record_statements(monkeypatch)

    # Act
    response = _query(
        inputs,
        {"expressions": [_EVERY_CAPITAL_COST, _AVAILABLE, "Generator.p_nom"], "group_by": ["bus"]},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert len(answered) == 3


def test_the_answer_size_limit_counts_every_column_of_several_formulas(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Three carriers: two columns hold 6 numbers and three hold 9."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 8)
    formulas = [_EVERY_CAPITAL_COST, "Generator.p_nom", "Generator.marginal_cost"]

    # Act
    two = _query(inputs, {"expressions": formulas[:2], "group_by": ["carrier"]})
    three = _query(inputs, {"expressions": formulas, "group_by": ["carrier"]})

    # Assert
    assert two.status_code == 200, two.text
    _assert_problem(three, 422, "query-too-large")


@pytest.mark.parametrize("count", [1, 25], ids=["one", "twenty-five"])
def test_a_query_built_in_python_takes_two_to_twenty_four_formulas_too(
    inputs: TestClient, count: int
) -> None:
    # Arrange
    query = ValueQuery(expressions=(_EVERY_CAPITAL_COST,) * count, group_by=("carrier",))

    # Act
    with pytest.raises(InvalidValueQueryError) as refused:
        Project.get(PROJECT).read_grouped_values(NETWORK, query)

    # Assert
    assert refused.value.field == "expressions"


def test_an_empty_formula_among_several_is_refused(inputs: TestClient) -> None:
    # Arrange
    query = ValueQuery(
        expressions=(_EVERY_CAPITAL_COST, ""),
        group_by=("carrier",),
        filter=ValueFilter("Generator"),
    )

    # Act
    with pytest.raises(InvalidValueQueryError) as refused:
        Project.get(PROJECT).read_grouped_values(NETWORK, query)

    # Assert
    assert refused.value.field == "expressions"


_EVERY_SUPPLIER_BUT_SA_GAS = [
    "sa_load",
    "sa_solar",
    "vic_battery",
    "vic_charger",
    "vic_discharger",
    "vic_gas",
    "vic_load",
    "vic_sa",
    "vic_wind",
]


@pytest.mark.parametrize(
    "body", [{}, {"aggregate": "max"}], ids=["grouped-in-storage", "worked-out-by-the-engine"]
)
def test_a_page_condition_narrows_a_measure_called_with_no_selection(
    client: TestClient, solved: str, body: dict[str, Any]
) -> None:
    """``supply()`` reads generators, links, loads and a store, and each type holds a
    carrier. Only the solar generator's is solar."""
    # Act
    answer = _answer(
        client,
        {
            "expression": "supply()",
            "group_by": ["component"],
            "page_conditions": _page(("carrier", "in", ["solar"])),
            **body,
        },
    )

    # Assert
    assert answer["keys"][0]["values"] == ["sa_solar"]
    assert answer["component_types"] == ["Generator"]
    assert answer["ignored_page_keys"] == []


@pytest.mark.parametrize(
    "body", [{}, {"aggregate": "max"}], ids=["grouped-in-storage", "worked-out-by-the-engine"]
)
def test_a_measure_with_no_selection_keeps_whole_each_type_that_lacks_the_page_key(
    client: TestClient, solved: str, body: dict[str, Any]
) -> None:
    """Generators and links hold ``p_nom_extendable``, and sa_gas alone is not extendable. A
    load and a store hold no such key, so they stay and the key is named."""
    # Act
    answer = _answer(
        client,
        {
            "expression": "supply()",
            "group_by": ["component"],
            "page_conditions": _page(("p_nom_extendable", "in", ["True"])),
            **body,
        },
    )

    # Assert
    assert sorted(answer["keys"][0]["values"]) == _EVERY_SUPPLIER_BUT_SA_GAS
    assert answer["component_types"] == ["Generator", "Link", "Load", "Store"]
    assert answer["ignored_page_keys"] == ["p_nom_extendable"]


@pytest.mark.parametrize("built_in", ["curtailment()", "capacity_factor()"])
def test_a_page_condition_narrows_a_built_in_called_with_no_selection(
    client: TestClient, solved: str, built_in: str
) -> None:
    """``curtailment()`` is worked out for generators and for links, and
    ``capacity_factor()`` for every type that holds a supply and a capacity. Each of those
    types holds a carrier, and only the solar generator's is solar."""
    # Act
    answer = _answer(
        client,
        {
            "expression": built_in,
            "group_by": ["component"],
            "page_conditions": _page(("carrier", "in", ["solar"])),
        },
    )

    # Assert
    assert answer["keys"][0]["values"] == ["sa_solar"]
    assert answer["component_types"] == ["Generator"]
    assert answer["ignored_page_keys"] == []


def test_a_page_condition_leaves_a_built_in_of_one_named_component_as_it_is(
    client: TestClient, solved: str
) -> None:
    # Arrange
    body = {"expression": 'curtailment(Generator["vic_wind"])'}

    # Act
    plain = _answer(client, body)
    paged = _answer(client, {**body, "page_conditions": _page(("carrier", "in", ["solar"]))})

    # Assert
    assert _series(paged) == _series(plain)
    assert _series(paged) != []


def test_a_measure_with_no_selection_is_read_whole_without_a_page_condition(
    client: TestClient, solved: str
) -> None:
    # Act
    answer = _answer(client, {"expression": "supply()", "group_by": ["component"]})

    # Assert
    assert sorted(answer["keys"][0]["values"]) == sorted([*_EVERY_SUPPLIER_BUT_SA_GAS, "sa_gas"])


def test_several_formulas_whose_rows_are_all_filtered_away_answer_no_series(
    inputs: TestClient,
) -> None:
    # Arrange
    body = {"group_by": ["carrier"], "filter": _filter(("carrier", "in", ["coal"]))}

    # Act
    alone = _answer(inputs, {"expression": _EVERY_CAPITAL_COST, **body})
    together = _answer(inputs, {"expressions": [_EVERY_CAPITAL_COST, "Generator.p_nom"], **body})

    # Assert
    assert alone["series"] == []
    assert together["series"] == []
    assert [column["series"] for column in together["columns"]] == [[], []]


def test_the_top_of_a_several_formula_answer_says_whether_any_formula_varies_over_time(
    inputs: TestClient,
) -> None:
    """A capital cost holds no time and available power does, whichever comes first."""
    # Arrange
    window = {"offset": 0, "limit": 2}

    # Act
    static_first = _answer(
        inputs,
        {
            "expressions": [_EVERY_CAPITAL_COST, _AVAILABLE],
            "group_by": ["carrier"],
            "time": window,
        },
    )
    all_static = _answer(
        inputs, {"expressions": [_EVERY_CAPITAL_COST, "Generator.p_nom"], "group_by": ["carrier"]}
    )

    # Assert
    assert static_first["varies_over_time"] is True
    assert static_first["time"] == {**window, "reduced_by": "mean", "starts": None}
    assert (all_static["varies_over_time"], all_static["time"]) == (False, None)


@pytest.fixture
def every_preset(client: TestClient) -> TestClient:
    """The three-node network with a carrier for each generator, a line cheaper to build
    than the link, a storage unit and a built wind farm, so each PyPSA preset has
    components to read; solved."""
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, timesteps=THREE_NODE_TIMESTEPS))
    added = (
        *build_three_node_components(),
        *(
            {"component_type": "Carrier", "name": name, "co2_emissions": co2}
            for name, co2 in (("gas", 0.2), ("wind", 0.0), ("solar", 0.0), ("hydro", 0.0))
        ),
        {
            "component_type": "Line",
            "name": "vic_sa_line",
            "bus0": "VIC",
            "bus1": "SA",
            "x": 0.1,
            "s_nom_extendable": True,
            "capital_cost": 0.1,
        },
        {
            "component_type": "Generator",
            "name": "sa_wind",
            "bus": "SA",
            "carrier": "wind",
            "p_nom": 50.0,
            "p_max_pu": [0.2, 0.9, 0.4],
        },
        {
            "component_type": "StorageUnit",
            "name": "sa_pumped",
            "bus": "SA",
            "carrier": "hydro",
            "p_nom": 10.0,
            "max_hours": 4.0,
        },
    )
    series: dict[str, dict[str, dict[str, Any]]] = {}
    for held in added:
        for attribute, value in held.items():
            if isinstance(value, list):
                token = URL_TOKENS[held["component_type"]]
                series.setdefault(token, {}).setdefault(attribute, {})[held["name"]] = value
    bodies = tuple(
        {key: value for key, value in held.items() if not isinstance(value, list)} for held in added
    )
    for response in add_components(client, bodies):
        _expect_ok(response)
    _expect_ok(patch(client, f"{network_url()}/series", series))
    _write_weightings(client, _THREE_NODE_WEIGHTS)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return client


def _preset_body(preset_id: str) -> dict[str, Any]:
    preset = next(held for held in PyPSAFramework().view_presets if held.id == preset_id)
    return preset.query.model_dump(mode="json", exclude_none=True, exclude={"component_type"})


def test_every_pypsa_preset_answers_a_number_on_a_solved_network(every_preset: TestClient) -> None:
    # Act
    answered = {
        preset.id: _answer(every_preset, _preset_body(preset.id))
        for preset in PyPSAFramework().view_presets
    }

    # Assert
    blank = [
        preset_id
        for preset_id, answer in answered.items()
        if not any(
            value is not None
            for held in answer["columns"] or [answer]
            for series in held["series"]
            for value in series["values"]
        )
    ]
    assert blank == []


@pytest.mark.parametrize(
    ("preset_id", "collapsed"),
    [
        (
            "co2",
            "sum(where(Generator.efficiency > 0, "
            "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))",
        ),
        (
            "total-curtailment",
            "sum(where(max(Generator.p_max_pu, over=time) > min(Generator.p_max_pu, over=time),"
            " curtailment(Generator)))",
        ),
    ],
)
def test_a_trended_metric_preset_answers_over_time_and_its_number_is_the_collapsed_formulas(
    every_preset: TestClient, preset_id: str, collapsed: str
) -> None:
    # Arrange
    body = _preset_body(preset_id)

    # Act
    number = _answer(every_preset, body)["series"][0]["values"]
    over_time = _answer(every_preset, {**body, "group_by": ["time"]})["series"][0]["values"]
    before = _answer(every_preset, {"expression": collapsed})["series"][0]["values"]

    # Assert
    assert number == pytest.approx(before)
    assert len(over_time) == len(THREE_NODE_TIMESTEPS)


def test_a_table_preset_s_total_column_counts_investment_once(every_preset: TestClient) -> None:
    # Act
    columns = _answer(every_preset, _preset_body("cost-by-carrier"))["columns"]

    # Assert
    investment, operating, total = (column["series"][0]["values"] for column in columns)
    assert total == pytest.approx([a + b for a, b in zip(investment, operating, strict=True)])


@pytest.mark.parametrize("preset_id", ["capture-price", "curtailment-by-bus"])
def test_a_preset_by_varying_availability_reads_no_generator_whose_availability_is_flat(
    every_preset: TestClient, preset_id: str
) -> None:
    # Act
    answer = _answer(every_preset, _preset_body(preset_id))

    # Assert
    carriers = next(key for key in answer["keys"] if key["by"] == "carrier")["values"]
    read = {
        carriers[series["groups"][0]]
        for series in answer["series"]
        if any(value is not None for value in series["values"])
    }
    assert read == {"solar", "wind"}


def test_curtailment_by_carrier_leaves_out_a_generator_whose_availability_is_flat(
    every_preset: TestClient,
) -> None:
    # Act
    answer = _answer(every_preset, _preset_body("curtailment"))

    # Assert
    carriers = answer["keys"][0]["values"]
    values = dict(zip(carriers, answer["series"][0]["values"], strict=True))
    assert {carrier for carrier, value in values.items() if value is not None} == {
        "solar",
        "wind",
    }


def _count_parses(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    parsed: list[str] = []

    def _parse(text: str) -> Any:
        parsed.append(text)
        return parse_derived_value(text)

    monkeypatch.setattr(value_queries, "parse_derived_value", _parse)
    return parsed


_CAPACITY_BY_CARRIER = {"expression": "Generator.p_nom", "group_by": ["carrier"]}


def test_a_query_asked_again_parses_its_formula_once(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each request builds its own project factory, so the kept plans must outlive it."""
    # Arrange
    parsed = _count_parses(monkeypatch)

    # Act
    first = _answer(inputs, _CAPACITY_BY_CARRIER)
    second = _answer(inputs, _CAPACITY_BY_CARRIER)

    # Assert
    assert parsed == ["Generator.p_nom"]
    assert second == first


def test_a_query_asked_again_after_an_edit_answers_the_new_version(inputs: TestClient) -> None:
    # Arrange
    before = _answer(inputs, _CAPACITY_BY_CARRIER)
    added = {"component_type": "Generator", "name": "g5", "carrier": "gas", "bus": "b1"}
    for response in add_components(inputs, ({**added, "p_nom": 7.0},)):
        _expect_ok(response)

    # Act
    after = _answer(inputs, _CAPACITY_BY_CARRIER)

    # Assert
    gas = after["keys"][0]["values"].index("gas")
    assert after["version_id"] != before["version_id"]
    assert after["series"][0]["values"][gas] == pytest.approx(17.0)


@pytest.mark.parametrize(
    ("expression", "group_by"),
    [("supply(Generator)", ["carrier"]), ('supply(Generator["sa_solar"])', [])],
    ids=["read-by-storage", "one-component"],
)
def test_a_formula_that_reads_a_measure_is_planned_on_every_request(
    client: TestClient,
    solved: str,
    monkeypatch: pytest.MonkeyPatch,
    expression: str,
    group_by: list[str],
) -> None:
    """A measure backfill adds rows to the version's run values under the same id. A
    measure of one component is read into the plan itself."""
    # Arrange
    body = {"expression": expression, "group_by": group_by}
    parsed = _count_parses(monkeypatch)

    # Act
    _answer(client, body)
    _answer(client, body)

    # Assert
    assert parsed == [expression, expression]


def test_an_answer_past_the_cap_is_refused_before_any_statement_runs(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", generators * snapshots - 1)
    answered = _record_statements(monkeypatch)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["time", "component"]})

    # Assert
    _assert_problem(response, 422, "query-too-large")
    assert answered == [], "a statement ran before the cap refused the answer"


def test_buckets_narrow_what_the_read_cap_counts(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The statement folds each bucket, so the process holds one number for each group and
    bucket, and the cap counts those rather than the timesteps under them."""
    # Arrange
    generators, snapshots = 4, len(_SNAPSHOTS)
    _set_largest_read(monkeypatch, generators * snapshots - 1)
    window = {"offset": 0, "limit": snapshots, "bucket_starts": [0, 2]}

    # Act
    answer = _answer(
        inputs, {"expression": _AVAILABLE, "group_by": ["time", "component"], "time": window}
    )

    # Assert
    assert [len(values) for _, values in _series(answer)] == [2] * generators


_POWER_LESS_FIFTEEN = "Generator.p_nom * Generator.p_max_pu - 15"

_BUCKETED_REQUESTS = [
    pytest.param(_AVAILABLE, "sum", None, False, id="sum"),
    pytest.param(_AVAILABLE, "mean", "mean", False, id="mean-of-means"),
    pytest.param(_AVAILABLE, "max", None, False, id="max"),
    pytest.param(_AVAILABLE, "min", None, False, id="min"),
    pytest.param(_POWER_LESS_FIFTEEN, "sum", "sum", True, id="split-sum-over-time"),
    pytest.param(_POWER_LESS_FIFTEEN, "sum", "mean", True, id="split-mean-over-time"),
]


@pytest.mark.parametrize("window", [(0, 4, [0, 1, 3]), (1, 3, [1, 3])], ids=["whole", "window"])
@pytest.mark.parametrize(("expression", "aggregate", "over_time", "is_split"), _BUCKETED_REQUESTS)
def test_buckets_folded_in_storage_answer_as_the_caller_folds_them(
    inputs: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    expression: str,
    aggregate: str,
    over_time: str | None,
    is_split: bool,
    window: tuple[int, int, list[int]],
) -> None:
    # Arrange
    offset, limit, starts = window
    body = {
        "expression": expression,
        "group_by": ["time", "carrier"],
        "aggregate": aggregate,
        "over_time": over_time,
        "split_by_sign": is_split,
        "time": {"offset": offset, "limit": limit, "bucket_starts": starts},
    }
    answered = _record_statements(monkeypatch)

    # Act
    folded = _answer(inputs, body)
    _fold_buckets_in_the_caller(monkeypatch)
    expected = _answer(inputs, body)

    # Assert
    assert answered[0].grouping is not None
    assert answered[0].grouping.bucket_starts == tuple(starts)
    assert folded == expected


def _fold_buckets_in_the_caller(monkeypatch: pytest.MonkeyPatch) -> None:
    reduce_in_storage = value_queries._find_statement_reduction

    def reduce_no_bucket(plan: AggregatePlan, query: Any) -> str | None:
        if TIME_KEY in query.group_by:
            return None
        return reduce_in_storage(plan, query)

    monkeypatch.setattr(value_queries, "_find_statement_reduction", reduce_no_bucket)
    monkeypatch.setattr(dependencies, "_planned_reads", PlannedReads())


def test_a_bucketed_read_runs_in_slices_of_whole_buckets(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each slice holds whole buckets, so slicing changes no number of the answer."""
    # Arrange
    body = {
        "expression": _AVAILABLE,
        "group_by": ["time", "component"],
        "time": {"offset": 0, "limit": 4, "bucket_starts": [0, 1, 3]},
    }
    whole = _answer(inputs, body)
    monkeypatch.setattr(value_queries, "_SLICE_ROWS", 1)
    monkeypatch.setattr(dependencies, "_planned_reads", PlannedReads())
    answered = _record_statements(monkeypatch)

    # Act
    sliced = _answer(inputs, body)

    # Assert
    assert [plan.grouping.window for plan in answered if plan.grouping] == [(0, 1), (1, 3), (3, 4)]
    assert sliced == whole


def test_a_value_query_writes_its_numbers_without_a_python_object_for_each(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The route writes each row of numbers from its arrays. A response model reads the row
    as a list of Python floats, which a year of a large network cannot afford."""
    # Arrange
    listed: list[NumberRow] = []
    list_numbers = NumberRow.list_numbers

    def record(row: NumberRow) -> list[float | None]:
        listed.append(row)
        return list_numbers(row)

    monkeypatch.setattr(NumberRow, "list_numbers", record)
    written: list[type] = []
    dumps = orjson.dumps

    def record_dumps(content: Any, **options: Any) -> bytes:
        written.append(type(content))
        return dumps(content, **options)

    monkeypatch.setattr(
        json_numbers,
        "orjson",
        SimpleNamespace(
            dumps=record_dumps,
            Fragment=orjson.Fragment,
            OPT_SERIALIZE_NUMPY=orjson.OPT_SERIALIZE_NUMPY,
        ),
    )
    body = {"expression": _AVAILABLE, "group_by": ["time", "component"]}

    # Act
    answer = _answer(inputs, body)

    # Assert
    assert len(_series(answer)) == 4
    assert listed == []
    assert written and set(written) == {np.ndarray}


_HELD_QUERIES = (
    {"expression": _AVAILABLE, "group_by": ["bus"], "over_time": "sum"},
    {"expression": _AVAILABLE, "group_by": ["carrier"], "over_time": "sum"},
    {"expression": _AVAILABLE, "aggregate": "max", "time": {"offset": 1, "limit": 2}},
)


@dataclass
class _HeldReads:
    """Each storage read of a value query waits for ``release``."""

    release: threading.Event = field(default_factory=threading.Event)
    running: int = 0
    peak: int = 0
    lock: threading.Lock = field(default_factory=threading.Lock)

    def enter(self) -> None:
        with self.lock:
            self.running += 1
            self.peak = max(self.peak, self.running)

    def leave(self) -> None:
        with self.lock:
            self.running -= 1


def _hold_storage_reads(monkeypatch: pytest.MonkeyPatch) -> _HeldReads:
    held = _HeldReads()
    networks = get_warehouse().networks
    read = type(networks).read_expression_aggregate

    def hold(self: Any, key: NetworkKey, plan: AggregatePlan, **options: Any) -> Any:
        held.enter()
        try:
            held.release.wait(TIMEOUT_SECONDS)
            return read(self, key, plan, **options)
        finally:
            held.leave()

    monkeypatch.setattr(type(networks), "read_expression_aggregate", hold)
    return held


_DUCKDB_LIMIT_BYTES = 1_000_000
"""The DuckDB limit a read reserves in these tests, far above what a test's few numbers
add to it."""


def _set_read_budget(monkeypatch: pytest.MonkeyPatch, total_bytes: int) -> ReadBudget:
    budget = ReadBudget(total_bytes)
    monkeypatch.setattr(dependencies, "_read_limits", ReadLimits(total_bytes, _DUCKDB_LIMIT_BYTES))
    monkeypatch.setattr(dependencies, "_read_budget", budget)
    return budget


def _set_largest_read(monkeypatch: pytest.MonkeyPatch, numbers: int) -> None:
    _set_read_budget(monkeypatch, _DUCKDB_LIMIT_BYTES + numbers * BYTES_PER_HELD_NUMBER)


def _count_pool_threads(client: TestClient) -> float:
    """The threads the server's event loop has borrowed from its default pool."""
    assert client.portal is not None
    return client.portal.call(
        lambda: anyio.to_thread.current_default_thread_limiter().borrowed_tokens
    )


def test_no_more_reads_run_at_once_than_the_read_budget_holds_and_a_further_read_waits(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    budget = _set_read_budget(monkeypatch, 2 * _DUCKDB_LIMIT_BYTES + 10_000)
    held = _hold_storage_reads(monkeypatch)

    # Act
    with ThreadPoolExecutor(len(_HELD_QUERIES)) as pool:
        sent = [pool.submit(_query, inputs, body) for body in _HELD_QUERIES]
        wait_until(
            lambda: held.running + budget.waiting_reads == len(_HELD_QUERIES),
            "every read running or waiting for its bytes",
        )
        held.release.set()
        statuses = [answer.result().status_code for answer in sent]

    # Assert
    assert held.peak == 2
    assert statuses == [200, 200, 200]


def test_a_read_of_more_numbers_takes_more_of_the_read_budget(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The budget holds two DuckDB limits and ten numbers more, so a read of sixteen
    numbers waits beside a read of a few."""
    # Arrange
    budget = _set_read_budget(monkeypatch, 2 * _DUCKDB_LIMIT_BYTES + 10 * BYTES_PER_HELD_NUMBER)
    held = _hold_storage_reads(monkeypatch)
    each_snapshot = {"expression": _AVAILABLE, "group_by": ["time", "component"]}

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(_query, inputs, _HELD_QUERIES[0])
        wait_until(lambda: held.running == 1, "the first read running")
        second = pool.submit(_query, inputs, each_snapshot)
        wait_until(
            lambda: held.running == 2 or budget.waiting_reads == 1, "the second read's start"
        )
        running_while_waiting = held.running
        held.release.set()
        statuses = [first.result().status_code, second.result().status_code]

    # Assert
    assert running_while_waiting == 1
    assert statuses == [200, 200]


def test_a_query_holds_its_bytes_until_its_answer_is_written(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The answer's JSON holds every number again beside the arrays, so the next read must
    not start until the write ends."""
    # Arrange
    budget = _set_read_budget(monkeypatch, _DUCKDB_LIMIT_BYTES + 10_000)
    writes: list[None] = []
    release = threading.Event()
    serialize = grouped_values_json.serialize_grouped_values

    def hold_the_write(grouped: Any) -> bytes:
        writes.append(None)
        release.wait(TIMEOUT_SECONDS)
        return serialize(grouped)

    monkeypatch.setattr(routes, "serialize_grouped_values", hold_the_write)

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(_query, inputs, _HELD_QUERIES[0])
        wait_until(lambda: len(writes) == 1, "the first answer's write")
        second = pool.submit(_query, inputs, _HELD_QUERIES[1])
        wait_until(lambda: len(writes) == 2 or budget.waiting_reads == 1, "the second read's start")
        waiting_while_writing = budget.waiting_reads
        release.set()
        statuses = [first.result().status_code, second.result().status_code]

    # Assert
    assert waiting_while_writing == 1
    assert statuses == [200, 200]


class _TracedMapping(dict[str, Any]):
    """A stored document a weak reference can follow."""


def test_a_planned_value_query_holds_no_stored_document(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A query waits for room in the read budget holding its plan, and nothing bounds how
    many wait."""
    # Arrange
    networks = get_warehouse().networks
    read = type(networks).get_document
    documents: list[weakref.ref[NetworkDocument]] = []
    mappings: list[weakref.ref[Mapping[str, Any]]] = []

    def record(self: Any, key: NetworkKey, **options: Any) -> NetworkDocument:
        stored = read(self, key, **options)
        document = replace(stored, document=_TracedMapping(stored.document))
        documents.append(weakref.ref(document))
        mappings.append(weakref.ref(document.document))
        return document

    monkeypatch.setattr(type(networks), "get_document", record)
    query = ValueQuery(expression="Generator.p_nom", group_by=("carrier",))

    # Act
    planned = Project.get(PROJECT).read_value_plan(NETWORK, query)
    gc.collect()

    # Assert
    assert planned.reservation_bytes > 0
    assert documents
    assert [document() for document in documents] == [None] * len(documents)
    assert [mapping() for mapping in mappings] == [None] * len(mappings)


def test_a_value_query_whose_client_has_gone_runs_no_read(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The client sends its body and leaves before the route reads anything."""
    # Arrange
    answered = _record_statements(monkeypatch)
    body = json.dumps(_CAPACITY_BY_CARRIER).encode()
    messages: list[Message] = [{"type": "http.request", "body": body, "more_body": False}]
    sent: list[Message] = []

    async def receive() -> Message:
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        sent.append(message)

    path = f"{network_url()}/values:query"
    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"testserver"), (b"content-type", b"application/json")],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }
    assert inputs.portal is not None

    async def send_request() -> None:
        await inputs.app(scope, receive, send)

    # Act
    inputs.portal.call(send_request)

    # Assert
    started = next(message for message in sent if message["type"] == "http.response.start")
    assert started["status"] == CLIENT_CLOSED_REQUEST
    assert answered == []


def test_a_value_query_holds_no_thread_from_the_pool_while_it_waits_for_its_bytes(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read that runs holds one thread; the read that waits holds none."""
    # Arrange
    budget = _set_read_budget(monkeypatch, _DUCKDB_LIMIT_BYTES + 10_000)
    held = _hold_storage_reads(monkeypatch)
    before = _count_pool_threads(inputs)

    # Act
    with ThreadPoolExecutor(2) as pool:
        sent = [pool.submit(_query, inputs, body) for body in _HELD_QUERIES[:2]]
        wait_until(
            lambda: held.running == 1 and budget.waiting_reads == 1,
            "one read running and one waiting for its bytes",
        )
        waiting = _count_pool_threads(inputs)
        held.release.set()
        statuses = [answer.result().status_code for answer in sent]

    # Assert
    assert waiting == before + 1
    assert statuses == [200, 200]
