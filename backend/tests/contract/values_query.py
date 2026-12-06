from __future__ import annotations

import json
import shutil
import weakref
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import duckdb
import pytest
import yaml
from dbos import DBOS, WorkflowStatusString
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from tz_ps_datawarehouse import AggregateOutOfMemoryError, ExpressionAggregate, SolveResult
from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH
from tz_ps_duckdb_filesystem import RUN_VALUES_URL, SERIES_URL, StoredObjectFileSystem
from tz_ps_expression_sql import UnsupportedPart
from tz_ps_expressions import (
    MAX_EXPRESSION_CELLS,
    VersionValues,
)
from tz_ps_models import (
    Aggregate,
    BuiltIn,
    FilterCondition,
    NetworkKey,
    ObjectKey,
    Parameter,
    RunAttempt,
    ValueFilter,
    ValueKind,
    ValueQuery,
)
from tz_ps_models.expressions import Cells, FilterOperator
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.paths import REPOSITORY
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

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
from tests.support.waits import wait_until
from tz_ps_conductor import Network, Project, grouped_values, value_queries
from tz_ps_conductor.dependencies import (
    clear_dependencies,
    get_evaluation_lock,
    get_warehouse,
    start_runner,
)
from tz_ps_conductor.errors import InvalidValueQueryError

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
    _start_runner_without_backfills()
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
            _start_runner_without_backfills()
            with ExitStack() as stack:
                solved_template.run_id = _build_solved(build_client(stack))
                # A workflow still pending in the copied system database would run again
                # in every copy.
                wait_until(_has_no_unfinished_workflow, "the template's workflows to end")
            clear_dependencies()
        solved_template.root = template_home / _ROOT_FOLDER
    shutil.copytree(solved_template.root, isolated_home / _ROOT_FOLDER)
    return solved_template.run_id


def _start_runner_without_backfills() -> None:
    # A fresh solve holds every measure and figure, so the start-up's backfills would only
    # read the warehouse to find that, which takes minutes on a loaded Windows runner. One
    # still running when its test ends outlives the runner's stop, and builds storage again
    # under the next test's home, where a seeded root is then copied.
    start_runner(submits_the_backfills=False)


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


def _build_solved(client: TestClient) -> str:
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
    """A request only a compiled statement can answer: one cell is over the limit a read
    that builds a grid meets, so a 200 proves the statement answered it. The limit goes
    back, so a later request of the same test is held to the real one."""
    held = MAX_EXPRESSION_CELLS
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    answer = _query(client, body)
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", held)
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


_CARRIER_KEYS = [
    {"by": "carrier", "values": ["solar", "gas", "wind", None], "total": 4, "has_other": False}
]
_SUPPLIED = 618.7654320987654
"""What the solved three-node network's solar generator supplies over its three snapshots.

Only sa_solar runs, so every other carrier answers zero.
"""


@pytest.mark.parametrize(
    ("body", "keys", "series"),
    [
        pytest.param(
            {"group_by": ["carrier"]},
            _CARRIER_KEYS,
            [([], [_SUPPLIED, 0.0, 0.0, 0.0])],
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
            id="by-component-mean",
        ),
        pytest.param(
            {"group_by": ["control"]},
            [{"by": "control", "values": ["PQ"], "total": 1, "has_other": False}],
            [([], [_SUPPLIED])],
            id="by-a-key-with-a-default",
        ),
    ],
)
def test_a_plain_measure_answers_the_same_numbers_as_a_formula_that_reads_it(
    client: TestClient,
    solved: str,
    body: dict[str, Any],
    keys: list[dict[str, Any]],
    series: list[tuple[list[int], list[float]]],
) -> None:
    """A measure on its own is read from the run values the solve wrote. The same measure
    inside a formula is compiled into one statement. Both answer these numbers."""
    # Act
    measure = _answer(client, {"expression": "supply(Generator)", **body})
    formula = _answer(client, {"expression": "supply(Generator) * 1", **body})

    # Assert
    expected = [(groups, pytest.approx(values)) for groups, values in series]
    assert measure["keys"] == keys
    assert measure["unit"] == "MWh"
    assert _series(measure) == expected
    assert formula["keys"] == keys
    assert formula["time"] == measure["time"]
    assert _series(formula) == expected


_NO_PLAN = "no plan answers this formula"


def _refuse_every_plan(*_: object) -> UnsupportedPart:
    """No plan answers the formula, which is the one way a request now fails."""
    return UnsupportedPart(_NO_PLAN, 0, 0)


def test_a_plain_measure_is_grouped_in_storage_and_not_counted_as_cells(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"group_by": ["carrier"]}

    # Act
    measure = _query(client, {"expression": "supply(Generator)", **body})

    # Assert
    assert measure.status_code == 200, measure.text


def test_a_formula_no_plan_answers_is_refused(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage is the one way a value query is answered, so a formula no plan compiles
    fails and names the part that stops it."""
    # Arrange
    monkeypatch.setattr(value_queries, "build_aggregate_plan", _refuse_every_plan)

    # Act
    response = _query(client, {"expression": "supply(Generator) * 1", "group_by": ["carrier"]})

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")
    assert _NO_PLAN in response.text


def test_a_scalar_formula_is_worked_out_in_storage_and_not_counted_as_cells(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A formula that states its own reduction answers however many values it reads."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)

    # Act
    compiled = _query(inputs, {"expression": f"sum({_AVAILABLE})"})

    # Assert
    assert compiled.status_code == 200, compiled.text


GROUPED_ANSWERS = [
    pytest.param(
        {},
        [],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": None},
        [([], [39.125])],
        id="no-keys-a-power-averaged-over-time",
    ),
    pytest.param(
        {"over_time": "sum"},
        [],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([], [313.0])],
        id="no-keys-summed-over-time",
    ),
    pytest.param(
        {"group_by": ["time"]},
        [],
        {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": [0, 1, 2, 3]},
        [([], [25.0, 26.0, 42.0, 55.0])],
        id="by-time",
    ),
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
        {"group_by": ["carrier"], "over_time": "sum", "limits": {"carrier": {"count": 1}}},
        [{"by": "carrier", "values": ["wind"], "total": 3, "has_other": False}],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([], [238.0])],
        id="a-limit-without-other",
    ),
    pytest.param(
        {
            "group_by": ["carrier"],
            "over_time": "sum",
            "limits": {"carrier": {"count": 1, "other": True}},
        },
        [{"by": "carrier", "values": ["wind"], "total": 3, "has_other": True}],
        {"offset": 0, "limit": 4, "reduced_by": "sum", "starts": None},
        [([], [238.0, 75.0])],
        id="a-limit-with-other",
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
    answer = _answer(inputs, {"expression": _AVAILABLE, **body})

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


def test_a_grouped_formula_is_worked_out_in_storage_and_not_counted_as_cells(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chart of one figure per carrier reads however many values it needs.

    The three carriers answer 238, 40 and 35, largest first: the two wind generators
    together put out 130 and 108 over the weighted hours, solar 40 and gas 35.
    """
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": _AVAILABLE, "group_by": ["carrier"], "over_time": "sum"}

    # Act
    compiled = _query(inputs, body)

    # Assert
    assert compiled.status_code == 200, compiled.text
    assert _series(compiled.json()) == [([], [238.0, 40.0, 35.0])]


def test_a_count_is_worked_out_in_storage_and_not_counted_as_cells(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage counts the components of each group that hold a cell. One cell is over the
    limit a read that builds a grid meets, so an answer proves that storage counted them."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": _AVAILABLE, "aggregate": "count", "group_by": ["carrier"]}

    # Act
    answer = _answer(inputs, body)

    # Assert
    assert [key["values"] for key in answer["keys"]] == [["wind", "gas", "solar"]]
    assert _series(answer) == [([], [2.0, 1.0, 1.0])]


def test_a_sign_split_is_worked_out_in_storage_and_not_counted_as_cells(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage answers each group's whole figure and the part of it below zero beside it,
    and the caller takes the part above zero as the difference. Over the four snapshots
    the cells above zero add up to 0, 0, 12 and 30, and those below to -15, -14, -10 and
    -15; the mean over snapshots that weigh 1, 2, 3 and 2 reduces each part.
    """
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": f"{_AVAILABLE} - 10", "split_by_sign": True}

    # Act
    answer = _answer(inputs, body)

    # Assert
    assert answer["series"] == [
        {"groups": [], "values": [pytest.approx(12.0)], "negative": [pytest.approx(-12.875)]}
    ]


def test_a_mean_over_two_keys_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage answers each group's sum and the cells behind it, so a mean of groups the
    query folds together divides by their cells and not by their groups."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": _AVAILABLE, "aggregate": "mean", "group_by": ["carrier", "bus"]}

    # Act
    response = _query(inputs, body)

    # Assert
    assert response.status_code == 200, response.text


def test_a_formula_naming_one_component_in_every_reference_is_worked_out_in_storage(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Such a formula answers one value the whole network shares, so it is one group with
    no component axis. g1 is 10, 5, 5 and 0 over snapshots that weigh 1, 2, 3 and 2, whose
    mean is 4.375."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": "Generator['g1'].marginal_cost * Generator['g1'].p_max_pu"}

    # Act
    answer = _answer(inputs, body)

    # Assert
    assert _series(answer) == [([], [pytest.approx(4.375)])]


def test_a_grouped_formula_reads_no_series_into_memory(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Storage answers each group where the values sit, so nothing reads a series into the
    process that serves the request."""

    # Arrange
    def read_nothing(*_: object) -> None:
        raise AssertionError("a series was read into memory")

    monkeypatch.setattr(Project, "_read_result_series", read_nothing)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE, "group_by": ["carrier"]})

    # Assert
    assert response.status_code == 200, response.text


def test_a_limit_narrows_the_groups_storage_answered(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A limit names the groups the answer keeps, and storage answers every group before
    it. One cell is over the limit a read that builds a grid meets, so an answer proves
    that storage read it and built none."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {
        "expression": _AVAILABLE,
        "group_by": ["time", "carrier"],
        "limits": {"carrier": {"count": 1}},
    }

    # Act
    response = _answer(inputs, body)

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
    share of the time a plant runs. Storage works it out, so the cell limit never applies.

    The four generators hold a p_max_pu above 0.4 for 6, 8, 2 and 8 of the 8 weighted hours
    each, which is 24 of 32, so the share is 0.75.
    """
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"expression": "mean(Generator.p_max_pu > 0.4)"}

    # Act
    compiled = _query(inputs, body)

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


def test_a_formula_no_plan_answers_is_refused_before_any_series_is_read(
    inputs: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The refusal comes from the plan alone, so nothing is read to decide it."""
    # Arrange
    monkeypatch.setattr(value_queries, "build_aggregate_plan", _refuse_every_plan)

    def read_nothing(*_: object) -> None:
        raise AssertionError("a series was read")

    monkeypatch.setattr(Project, "_read_result_series", read_nothing)

    # Act
    response = _query(inputs, {"expression": _AVAILABLE})

    # Assert
    _assert_problem(response, 422, "invalid-derived-values")


def test_an_answer_of_a_number_for_every_component_and_snapshot_is_not_refused(
    inputs: TestClient,
) -> None:
    """Storage is the one way a value query is answered, so no limit caps how many numbers
    the answer holds. Four generators over four snapshots answer four series of four."""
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
    selection reads every type that holds it. ``supply()`` written on its own takes the
    plain measure read and not a statement, so the two paths answer the same numbers."""
    # Act
    answered = _answer(client, {"expression": "supply() * 1", "group_by": ["component_type"]})

    # Assert
    plain = _answer(client, {"expression": "supply()", "group_by": ["component_type"]})
    assert answered["keys"] == plain["keys"]
    assert answered["series"] == plain["series"]
    assert answered["component_types"] == plain["component_types"]


def test_a_built_in_the_framework_declares_is_worked_out_in_storage(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``curtailment`` is a formula PyPSA declares over other values, so the planner
    expands it and storage answers it. One cell is over the limit a read that builds a
    grid meets, so a 200 proves that storage answered and built none."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)

    # Act
    response = _query(client, {"expression": "curtailment(Generator)"})

    # Assert
    assert response.status_code == 200, response.text


def test_a_generic_built_in_is_worked_out_in_storage(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``capacity_factor`` adds a value up over the horizon inside the formula, which the
    plan reads as cells of its own. One cell is over the limit a read that builds a grid
    meets, so a 200 proves that storage answered and built none."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)

    # Act
    response = _query(client, {"expression": "capacity_factor(Generator)"})

    # Assert
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    ("built_in", "unit"),
    [("curtailment", "MWh"), ("capacity_factor", "p.u."), ("market_value", "currency/MWh")],
)
def test_a_built_in_answers_its_unit(
    client: TestClient, solved: str, built_in: str, unit: str
) -> None:
    # Act
    answer = _answer(client, {"expression": f"{built_in}(Generator)", "group_by": ["component"]})

    # Assert
    assert answer["unit"] == unit


@pytest.mark.parametrize(
    ("body", "entered"),
    [
        pytest.param({"group_by": ["carrier"]}, 0, id="summed-in-storage"),
        pytest.param({"group_by": ["carrier"], "over_time": "mean"}, 1, id="by-step-in-storage"),
        pytest.param(
            {"group_by": ["component"], "over_time": "mean"}, 0, id="by-step-by-component"
        ),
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


def test_a_measure_read_from_storage_over_time_is_counted_before_it_is_read(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", generators * snapshots - 1)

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


def test_a_mean_of_opex_is_answered_in_storage(client: TestClient, solved: str) -> None:
    """A start-up is charged once rather than for every hour a plant runs, so a mean of
    opex divides that part of the cost by the cells and the rest by the weighting. Only
    sa_solar runs here, and it costs nothing to run, so the mean is zero."""
    # Act
    answer = _answer(client, {"expression": "mean(opex(Generator))"})

    # Assert
    assert _series(answer) == [([], [0.0])]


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
    """Storage answers each group's whole figure and the part of it below zero beside it,
    so one statement splits by sign. One cell is over the limit a read that builds a grid
    meets, so an answer proves that storage read it and built none."""
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)

    # Act
    response = _query(client, {"expression": "supply(Generator)", "split_by_sign": True})

    # Assert
    assert response.status_code == 200, response.text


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


def test_opex_outside_a_mean_is_counted_as_one_grid(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", generators * snapshots)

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
    """A measure read by time step is the one read that still builds a grid, so it is the
    one read that takes the lock. A refusal's traceback holds the grid's frame, so the
    request must drop that traceback before it leaves the lock."""
    # Arrange
    held: list[weakref.ref[Cells]] = []

    def build(cells: Cells, *arguments: Any, **options: Any) -> Any:
        held.append(weakref.ref(cells))
        return grouped_values.build_grouped_values(cells, *arguments, **options)

    monkeypatch.setattr(value_queries, "build_grouped_values", build)
    released: list[bool] = []
    lock = _CountedLock(on_exit=lambda: released.append(held[-1]() is None))
    client.app.dependency_overrides[get_evaluation_lock] = lambda: lock  # type: ignore[attr-defined]

    # Act
    response = _query(
        client, {"expression": "supply(Generator)", "group_by": ["time", "carrier"], **body}
    )

    # Assert
    assert response.status_code == status, response.text
    assert released == [True]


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
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"group_by": ["carrier"]}
    value_filter = _filter(("bus", "in", ["SA"]))

    # Act
    filtered = _answer(client, {"expression": "supply(Generator)", "filter": value_filter, **body})
    selected = _answer(client, {"expression": 'supply(Generator[bus in ("SA")])', **body})

    # Assert
    assert filtered["keys"] == selected["keys"]
    assert _series(filtered) == [
        (groups, pytest.approx(values)) for groups, values in _series(selected)
    ]


def test_a_filter_brings_a_measure_under_the_cell_limit(
    client: TestClient, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A measure read by time step holds one number for each component and snapshot, and
    the limit caps that grid. A filter narrows the components, so the same read fits."""
    # Arrange
    generators, snapshots = 4, len(THREE_NODE_TIMESTEPS)
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", generators * snapshots - 1)
    value_filter = _filter(("bus", "in", ["SA"]))
    body = {"expression": "supply(Generator)", "group_by": ["time"]}

    # Act
    unfiltered = _query(client, body)
    filtered = _query(client, {**body, "filter": value_filter})

    # Assert
    _assert_problem(unfiltered, 422, "query-too-large")
    assert filtered.status_code == 200, filtered.text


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


def test_a_count_of_a_filter_is_read_outside_the_evaluation_lock(
    filtered_network: TestClient,
) -> None:
    # Arrange
    lock = _CountedLock()
    filtered_network.app.dependency_overrides[get_evaluation_lock] = lambda: lock  # type: ignore[attr-defined]

    # Act
    response = _query(
        filtered_network,
        {"aggregate": "count", "group_by": ["carrier"], "filter": _filter(("p_nom", ">", ["1"]))},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert lock.entered == 0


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
    monkeypatch.setattr(grouped_values, "MAX_EXPRESSION_CELLS", 1)
    body = {"group_by": ["carrier"]}

    # Act
    paged = _answer(
        client,
        {
            "expression": "supply(Generator)",
            "page_conditions": _page(("bus", "in", ["SA"])),
            **body,
        },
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


def test_several_formulas_are_answered_in_storage_outside_the_evaluation_lock(
    inputs: TestClient,
) -> None:
    # Arrange
    lock = _CountedLock()
    inputs.app.dependency_overrides[get_evaluation_lock] = lambda: lock  # type: ignore[attr-defined]

    # Act
    response = _query(
        inputs,
        {"expressions": [_EVERY_CAPITAL_COST, _AVAILABLE, "Generator.p_nom"], "group_by": ["bus"]},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert lock.entered == 0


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


def test_a_page_condition_narrows_a_built_in_called_with_no_selection(
    client: TestClient, solved: str
) -> None:
    """``capacity_factor()`` is worked out for every type that holds a supply and a
    capacity. Each of those types holds a carrier, and only the solar generator's is
    solar."""
    # Act
    answer = _answer(
        client,
        {
            "expression": "capacity_factor()",
            "group_by": ["component"],
            "page_conditions": _page(("carrier", "in", ["solar"])),
        },
    )

    # Assert
    assert answer["keys"][0]["values"] == ["sa_solar"]
    assert answer["component_types"] == ["Generator"]
    assert answer["ignored_page_keys"] == []


def test_a_built_in_whose_formula_differs_by_type_is_refused_with_no_selection(
    client: TestClient, solved: str
) -> None:
    """``curtailment()`` has one formula for generators and another for links, and one
    statement reads one formula."""
    # Act
    response = _query(
        client,
        {
            "expression": "curtailment()",
            "group_by": ["component"],
            "page_conditions": _page(("carrier", "in", ["solar"])),
        },
    )

    # Assert
    problem = _assert_problem(response, 422, "invalid-derived-values")
    assert "2 component types" in problem["errors"][0]["message"]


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
