from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient
from httpx2 import Response
from jsonschema import Draft202012Validator
from pydantic import BaseModel
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_models import (
    CardPreset,
    ChartCard,
    ChartCardContent,
    Dashboard,
    DashboardContent,
    Formula,
    FormulaSource,
    MetricCard,
    MetricCardContent,
    NetworkKey,
    RunFactSource,
    TableCard,
    TableCardContent,
    TableRowCondition,
    TableSort,
    TextCard,
    TextCardContent,
)
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    add_components,
    build_client,
    build_client_on,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    patch,
    poll_until_terminal,
    post,
    put,
    store_dispatch_network,
)
from tz_ps_conductor.dependencies import get_warehouse

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_KEY = NetworkKey(project=PROJECT, name=NETWORK)


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


@pytest.fixture
def network(client: TestClient) -> TestClient:
    _expect_ok(create_project(client))
    _expect_ok(create_network(client))
    return client


@pytest.fixture
def client_on_each_kind(warehouse_kind: WarehouseKind) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client(stack)


def _dashboards_url(network: str = NETWORK, project: str = PROJECT) -> str:
    return f"{network_url(project, network)}/dashboards"


def _dashboard_url(dashboard_id: str) -> str:
    return f"{_dashboards_url()}/{dashboard_id}"


def _expect_ok(response: Response) -> None:
    assert response.is_success, f"{response.request.url} answered {response.text}"


def _assert_problem(response: Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == "application/problem+json"
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def _validate(body: Any, schema: str) -> None:
    rooted = {"$ref": f"#/components/schemas/{schema}", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(body)


def _list(client: TestClient, network: str = NETWORK) -> list[dict[str, Any]]:
    response = get(client, _dashboards_url(network))
    assert response.status_code == 200, response.text
    _validate(response.json(), "DashboardPage")
    items: list[dict[str, Any]] = response.json()["items"]
    return items


def _text_card(card_id: str = "note", note: str = "") -> dict[str, Any]:
    return {
        "id": card_id,
        "kind": "text",
        "cols": 6,
        "rows": 2,
        "heading": "Heading",
        "note": note,
    }


def _formula(expression: str) -> dict[str, Any]:
    return {"id": "f1", "name": "Value", "expression": expression, "unit": None}


def _metric_card(expression: str) -> dict[str, Any]:
    return {
        "id": "metric",
        "kind": "metric",
        "cols": 3,
        "rows": 2,
        "label": "Value",
        "source": {
            "kind": "formula",
            "component_type": "Generator",
            "value": _formula(expression),
            "aggregate": "sum",
            "filter": None,
        },
        "trend": True,
    }


def _table_card() -> dict[str, Any]:
    return {
        "id": "table",
        "kind": "table",
        "cols": 12,
        "rows": 8,
        "title": "Capacity and supply by carrier",
        "component_type": "Generator",
        "group_by": "carrier",
        "columns": [_formula("Generator.p_nom"), _formula("supply(Generator)")],
        "sort": {"column": 1, "descending": True},
        "total": True,
        "filter": {
            "component_type": "Generator",
            "match": "any",
            "conditions": [{"key": "carrier", "operator": "in", "values": ["gas", None]}],
        },
        "row_filter": [],
    }


def _chart_card() -> dict[str, Any]:
    return {
        "id": "chart",
        "kind": "chart",
        "cols": 8,
        "rows": 7,
        "preset": None,
        "result": False,
        "component_type": "Generator",
        "value": _formula("Generator.p_nom"),
        "x": "carrier",
        "colour": None,
        "facet": "bus",
        "aggregate": "max",
        "resolution": "weekly",
        "type": "stacked-area",
        "x_limit": "all",
        "filter": None,
    }


def _add(
    client: TestClient,
    name: str,
    cards: list[dict[str, Any]] | None = None,
    **fields: Any,
) -> Response:
    return post(client, _dashboards_url(), {"name": name, "cards": cards or [], **fields})


def _default_cards(dashboard_id: str = "default") -> list[dict[str, Any]]:
    default = next(held for held in PyPSAFramework().default_dashboards if held.id == dashboard_id)
    return [card.model_dump(mode="json") for card in default.cards]


_DEFAULTS = [("default", "Overview", True, False), ("results", "Results", True, True)]


def _describe(listed: list[dict[str, Any]]) -> list[tuple[str, str, bool, bool]]:
    return [
        (held["id"], held["name"], held["is_default"], held["needs_results"]) for held in listed
    ]


def test_a_network_that_has_saved_none_answers_its_frameworks_defaults_and_writes_nothing(
    network: TestClient,
) -> None:
    # Act
    listed = _list(network)
    one = get(network, _dashboard_url("results"))

    # Assert
    assert _describe(listed) == _DEFAULTS
    assert [held["cards"] for held in listed] == [_default_cards(), _default_cards("results")]
    assert one.json() == listed[1]
    assert one.headers["ETag"] == f'"{listed[1]["revision"]}"'
    assert get_warehouse().dashboards.find(_KEY) is None


@pytest.mark.calliope
def test_a_calliope_network_starts_with_an_empty_overview_then_its_run_facts(
    client: TestClient,
) -> None:
    # Arrange
    _expect_ok(create_project(client))
    _expect_ok(create_network(client, framework="calliope"))

    # Act
    listed = _list(client)

    # Assert
    assert _describe(listed) == _DEFAULTS
    assert listed[0]["cards"] == []
    assert [(card["label"], card["source"]) for card in listed[1]["cards"]] == [
        ("Objective", {"kind": "run_fact", "name": "objective"}),
        ("Solve time", {"kind": "run_fact", "name": "solve_seconds"}),
    ]
    assert get_warehouse().dashboards.find(_KEY) is None


def test_a_saved_dashboard_reads_back_and_leaves_the_networks_version_and_results_alone(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    store_dispatch_network(client)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    before = get(client, network_url()).json()
    versions = get(client, f"{network_url()}/versions").json()
    cards = [_text_card(), _metric_card("sum((("), _table_card(), _chart_card()]

    # Act
    written = put(client, _dashboard_url("default"), {"name": "  Costs ", "cards": cards})

    # Assert
    assert written.status_code == 200, written.text
    read = get(client, _dashboard_url("default"))
    assert read.json() == written.json()
    assert read.headers["ETag"] == written.headers["ETag"] == f'"{read.json()["revision"]}"'
    assert (read.json()["name"], read.json()["cards"]) == ("Costs", cards)
    assert _list(client)[0] == read.json()
    after = get(client, network_url()).json()
    assert before["results_run_id"] == run_id
    assert (after["version_id"], after["results_run_id"]) == (
        before["version_id"],
        before["results_run_id"],
    )
    assert get(client, f"{network_url()}/versions").json() == versions


def test_the_first_write_keeps_the_default_as_an_ordinary_dashboard(network: TestClient) -> None:
    # Act
    created = _add(network, "Costs", [_text_card()])

    # Assert
    assert created.status_code == 201, created.text
    _validate(created.json(), "Dashboard")
    assert created.headers["ETag"] == f'"{created.json()["revision"]}"'
    assert created.json()["id"] != "default"
    assert (created.json()["is_default"], created.json()["cards"]) == (False, [_text_card()])
    listed = _list(network)
    assert _describe(listed) == [*_DEFAULTS, (created.json()["id"], "Costs", False, False)]
    assert [held["cards"] for held in listed[:2]] == [
        _default_cards(),
        _default_cards("results"),
    ]
    assert delete(network, _dashboard_url("default")).status_code == 204
    assert [held["id"] for held in _list(network)] == ["results", created.json()["id"]]


def test_a_save_that_names_a_stale_revision_is_refused(network: TestClient) -> None:
    # Arrange
    read = get(network, _dashboard_url("default")).headers["ETag"]
    body = {"name": "Costs", "cards": [_text_card()]}
    first = network.put(_dashboard_url("default"), json=body, headers={"If-Match": read})
    assert first.status_code == 200, first.text

    # Act
    stale = network.put(
        _dashboard_url("default"),
        json={"name": "Late", "cards": []},
        headers={"If-Match": read},
    )
    current = network.put(
        _dashboard_url("default"),
        json={"name": "On time", "cards": []},
        headers={"If-Match": first.headers["ETag"]},
    )

    # Assert
    _assert_problem(stale, 412, "precondition-failed")
    assert current.status_code == 200, current.text
    assert _list(network)[0]["name"] == "On time"


def test_a_delete_that_names_a_stale_revision_is_refused(network: TestClient) -> None:
    # Arrange
    created = _add(network, "Costs")
    renamed = put(network, _dashboard_url(created.json()["id"]), {"name": "Spend", "cards": []})
    assert renamed.status_code == 200, renamed.text

    # Act
    stale = network.delete(
        _dashboard_url(created.json()["id"]), headers={"If-Match": created.headers["ETag"]}
    )

    # Assert
    _assert_problem(stale, 412, "precondition-failed")
    assert len(_list(network)) == 3


def test_a_save_without_if_match_is_unconditional(network: TestClient) -> None:
    # Arrange
    put(network, _dashboard_url("default"), {"name": "First", "cards": []})

    # Act
    second = put(network, _dashboard_url("default"), {"name": "Second", "cards": []})

    # Assert
    assert second.status_code == 200, second.text
    assert _list(network)[0]["name"] == "Second"


@pytest.mark.parametrize("taken", ["overview", "OVERVIEW", " Overview "])
def test_a_name_another_dashboard_holds_ignoring_case_is_refused(
    network: TestClient, taken: str
) -> None:
    # Arrange
    created = _add(network, "Costs")

    # Act
    added = _add(network, taken)
    renamed = put(network, _dashboard_url(created.json()["id"]), {"name": taken, "cards": []})

    # Assert
    _assert_problem(added, 409, "dashboard-exists")
    _assert_problem(renamed, 409, "dashboard-exists")
    assert [held["name"] for held in _list(network)] == ["Overview", "Results", "Costs"]


def test_a_dashboard_may_keep_its_own_name_in_another_case(network: TestClient) -> None:
    # Act
    renamed = put(network, _dashboard_url("default"), {"name": "OVERVIEW", "cards": []})

    # Assert
    assert renamed.status_code == 200, renamed.text


def test_a_thirteenth_dashboard_is_refused_counting_both_defaults(network: TestClient) -> None:
    # Arrange
    for index in range(10):
        _expect_ok(_add(network, f"Dashboard {index}"))

    # Act
    thirteenth = _add(network, "One too many")

    # Assert
    _assert_problem(thirteenth, 422, "too-many-dashboards")
    assert len(_list(network)) == 12


def test_the_only_dashboard_cannot_be_deleted(network: TestClient) -> None:
    # Arrange
    _expect_ok(delete(network, _dashboard_url("results")))

    # Act
    last = delete(network, _dashboard_url("default"))

    # Assert
    _assert_problem(last, 422, "last-dashboard")
    assert [held["name"] for held in _list(network)] == ["Overview"]


def test_a_dashboard_the_network_does_not_hold_is_not_found(network: TestClient) -> None:
    # Act
    answers = [
        get(network, _dashboard_url("absent")),
        put(network, _dashboard_url("absent"), {"name": "Costs", "cards": []}),
        delete(network, _dashboard_url("absent")),
        post(network, f"{_dashboard_url('absent')}:restore-default"),
    ]

    # Assert
    for answer in answers:
        _assert_problem(answer, 404, "dashboard-not-found")
    assert get_warehouse().dashboards.find(_KEY) is None


def test_the_dashboards_of_a_network_that_does_not_exist_are_not_found(client: TestClient) -> None:
    # Arrange
    _expect_ok(create_project(client))

    # Act
    answers = [get(client, _dashboards_url()), _add(client, "Costs")]

    # Assert
    for answer in answers:
        _assert_problem(answer, 404, "network-not-found")


def test_a_reorder_answers_the_dashboards_in_the_order_sent(network: TestClient) -> None:
    # Arrange
    costs = _add(network, "Costs").json()["id"]
    prices = _add(network, "Prices").json()["id"]

    # Act
    order = [prices, "results", "default", costs]
    reordered = post(network, f"{_dashboards_url()}:reorder", {"ids": order})

    # Assert
    assert reordered.status_code == 200, reordered.text
    _validate(reordered.json(), "DashboardPage")
    assert [held["id"] for held in reordered.json()["items"]] == order
    assert _list(network) == reordered.json()["items"]


@pytest.mark.parametrize(
    "ids",
    [
        ["default", "results"],
        ["default", "results", "{costs}", "{costs}"],
        ["default", "results", "{costs}", "absent"],
        [],
    ],
    ids=["one-left-out", "one-twice", "one-unknown", "none"],
)
def test_a_reorder_that_does_not_name_every_dashboard_once_is_refused(
    network: TestClient, ids: list[str]
) -> None:
    # Arrange
    costs: str = _add(network, "Costs").json()["id"]

    # Act
    refused = post(
        network,
        f"{_dashboards_url()}:reorder",
        {"ids": [costs if held == "{costs}" else held for held in ids]},
    )

    # Assert
    problem = _assert_problem(refused, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.ids"]
    assert [held["id"] for held in _list(network)] == ["default", "results", costs]


def test_a_reorder_leaves_the_revision_of_each_dashboard_valid(network: TestClient) -> None:
    # Arrange
    created = _add(network, "Costs")
    _expect_ok(
        post(
            network,
            f"{_dashboards_url()}:reorder",
            {"ids": [created.json()["id"], "results", "default"]},
        )
    )

    # Act
    saved = network.put(
        _dashboard_url(created.json()["id"]),
        json={"name": "Spend", "cards": []},
        headers={"If-Match": created.headers["ETag"]},
    )

    # Assert
    assert saved.status_code == 200, saved.text


def test_a_dashboard_stays_the_default_until_its_cards_change(network: TestClient) -> None:
    # Act
    renamed = put(network, _dashboard_url("default"), {"name": "Home", "cards": _default_cards()})
    edited = put(network, _dashboard_url("default"), {"name": "Home", "cards": [_text_card()]})
    put_back = put(network, _dashboard_url("default"), {"name": "Home", "cards": _default_cards()})

    # Assert
    assert [renamed.json()["is_default"], edited.json()["is_default"]] == [True, False]
    assert put_back.json()["is_default"] is False


def test_restoring_the_default_puts_back_the_cards_of_the_default_that_matches(
    network: TestClient,
) -> None:
    # Arrange
    put(network, _dashboard_url("default"), {"name": "Home", "cards": [_text_card()]})
    put(network, _dashboard_url("results"), {"name": "Run", "cards": [_text_card()]})
    costs = _add(network, "Costs", [_text_card()]).json()["id"]
    prices = _add(network, "Prices", [_text_card()], needs_results=True).json()["id"]

    # Act
    restored = [
        post(network, f"{_dashboard_url(dashboard_id)}:restore-default")
        for dashboard_id in ("default", "results", costs, prices)
    ]

    # Assert
    for answer in restored:
        assert answer.status_code == 200, answer.text
        _validate(answer.json(), "Dashboard")
        assert answer.headers["ETag"] == f'"{answer.json()["revision"]}"'
    assert _describe([answer.json() for answer in restored]) == [
        ("default", "Home", True, False),
        ("results", "Run", True, True),
        (costs, "Costs", True, False),
        (prices, "Prices", True, True),
    ]
    assert [answer.json()["cards"] for answer in restored] == [
        _default_cards(),
        _default_cards("results"),
        _default_cards(),
        _default_cards("results"),
    ]
    assert _list(network) == [answer.json() for answer in restored]


def test_needs_results_is_saved_as_sent_and_kept_by_a_write_that_leaves_it_out(
    network: TestClient,
) -> None:
    # Act
    created = _add(network, "Prices", needs_results=True)
    kept = put(network, _dashboard_url(created.json()["id"]), {"name": "Spend", "cards": []})
    results_kept = put(network, _dashboard_url("results"), {"name": "Run", "cards": []})
    cleared = put(
        network,
        _dashboard_url(created.json()["id"]),
        {"name": "Spend", "cards": [], "needs_results": False},
    )
    plain = _add(network, "Costs")

    # Assert
    assert created.status_code == 201, created.text
    assert [
        answer.json()["needs_results"] for answer in (created, kept, results_kept, cleared, plain)
    ] == [True, True, True, False, False]
    assert cleared.json()["revision"] != kept.json()["revision"]
    assert [held["needs_results"] for held in _list(network)] == [False, True, False, False]


def test_a_table_of_twenty_four_columns_and_its_row_filter_read_back_as_sent(
    network: TestClient,
) -> None:
    # Arrange
    columns = [{**_formula("Generator.p_nom"), "id": f"c{index}"} for index in range(24)]
    row_filter = [
        {"column": "c0", "operator": ">=", "values": ["100"]},
        {"column": "c23", "operator": "not in", "values": [None]},
        {"column": "a-column-the-table-lost", "operator": "<", "values": ["5"]},
    ]
    cards = [{**_table_card(), "columns": columns, "row_filter": row_filter}]

    # Act
    written = put(network, _dashboard_url("default"), {"name": "Costs", "cards": cards})

    # Assert
    assert written.status_code == 200, written.text
    _validate(written.json(), "Dashboard")
    assert get(network, _dashboard_url("default")).json()["cards"] == cards


def test_a_table_sent_without_a_row_filter_reads_back_with_an_empty_one(
    network: TestClient,
) -> None:
    # Arrange
    sent = {key: held for key, held in _table_card().items() if key != "row_filter"}

    # Act
    written = put(network, _dashboard_url("default"), {"name": "Costs", "cards": [sent]})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _dashboard_url("default")).json()["cards"] == [_table_card()]


def test_a_card_whose_formula_does_not_parse_is_saved_and_read_back(network: TestClient) -> None:
    # Arrange
    cards = [_metric_card("sum(((")]

    # Act
    written = put(network, _dashboard_url("default"), {"name": "Costs", "cards": cards})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _dashboard_url("default")).json()["cards"] == cards


def test_a_table_card_with_no_title_of_its_own_keeps_null(network: TestClient) -> None:
    # Arrange
    cards = [{**_table_card(), "title": None}]

    # Act
    written = put(network, _dashboard_url("default"), {"name": "Costs", "cards": cards})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _dashboard_url("default")).json()["cards"] == cards


def test_a_table_card_sorted_by_its_rows_keeps_a_null_column(network: TestClient) -> None:
    # Arrange
    cards = [{**_table_card(), "sort": {"column": None, "descending": False}}]

    # Act
    written = put(network, _dashboard_url("default"), {"name": "Costs", "cards": cards})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _dashboard_url("default")).json()["cards"] == cards


@pytest.mark.parametrize(
    "body",
    [
        {"name": "Costs", "cards": [_text_card(f"note-{index}") for index in range(41)]},
        {"name": "Costs", "cards": [_text_card(), _text_card()]},
        {"name": " ", "cards": []},
        {"name": "x" * 61, "cards": []},
        {"name": "Costs", "cards": [{**_text_card(), "cols": 5}]},
        {"name": "Costs", "cards": [{**_text_card(), "rows": 25}]},
        {"name": "Costs", "cards": [{**_text_card(), "width": "half"}]},
        {"name": "Costs", "cards": [{**_table_card(), "columns": []}]},
        {
            "name": "Costs",
            "cards": [
                {
                    **_table_card(),
                    "columns": [{**_formula("1"), "id": f"c{index}"} for index in range(25)],
                }
            ],
        },
        {
            "name": "Costs",
            "cards": [
                {
                    **_table_card(),
                    "row_filter": [{"column": "f1", "operator": "between", "values": ["1"]}],
                }
            ],
        },
        {"name": "Costs", "cards": [{**_table_card(), "title": "x" * 81}]},
        {
            "name": "Costs",
            "cards": [{key: held for key, held in _table_card().items() if key != "title"}],
        },
        {"name": "Costs", "cards": [], "id": "mine"},
    ],
    ids=[
        "a-41st-card",
        "two-cards-with-one-id",
        "a-blank-name",
        "a-name-of-61-characters",
        "a-width-off-the-grid",
        "25-rows",
        "a-field-no-card-holds",
        "a-table-with-no-column",
        "a-table-of-25-columns",
        "a-row-condition-with-an-operator-no-filter-takes",
        "a-table-title-of-81-characters",
        "a-table-with-no-title",
        "an-id-set-by-the-client",
    ],
)
def test_a_body_the_schema_refuses_is_a_validation_problem(
    network: TestClient, body: dict[str, Any]
) -> None:
    # Act
    answers = [
        put(network, _dashboard_url("default"), body),
        post(network, _dashboards_url(), body),
    ]

    # Assert
    for answer in answers:
        _assert_problem(answer, 422, "validation-failed")
    assert get_warehouse().dashboards.find(_KEY) is None


@pytest.mark.parametrize(
    ("name", "is_taken"),
    [
        ("x" * 60, True),
        (" " + "x" * 58 + " ", True),
        (" " + "x" * 60 + " ", False),
        ("   ", False),
    ],
    ids=["sixty", "sixty-with-its-spaces", "sixty-between-two-spaces", "only-spaces"],
)
def test_the_published_schema_and_the_route_take_the_same_names(
    network: TestClient, name: str, is_taken: bool
) -> None:
    # Arrange
    body = {"name": name, "cards": []}
    rooted = {"$ref": "#/components/schemas/DashboardWrite", "components": _CONTRACT["components"]}

    # Act
    written = put(network, _dashboard_url("default"), body)

    # Assert
    assert Draft202012Validator(rooted).is_valid(body) is is_taken
    assert written.status_code == (200 if is_taken else 422), written.text
    if is_taken:
        assert written.json()["name"] == name.strip()


def _save_two_dashboards(client: TestClient) -> list[dict[str, Any]]:
    _expect_ok(create_project(client))
    _expect_ok(create_network(client))
    _expect_ok(put(client, _dashboard_url("default"), {"name": "Home", "cards": [_text_card()]}))
    _expect_ok(_add(client, "Costs", [_chart_card()]))
    return _list(client)


def test_a_renamed_network_keeps_its_dashboards(
    client_on_each_kind: TestClient, warehouse_kind: WarehouseKind
) -> None:
    # Arrange
    client = client_on_each_kind
    saved = _save_two_dashboards(client)

    # Act
    renamed = patch(client, network_url(), {"name": "central"})

    # Assert
    if warehouse_kind is WarehouseKind.POSTGRESQL:
        _assert_problem(renamed, 501, "network-rename-not-supported")
        assert _list(client) == saved
        return
    assert renamed.status_code == 200, renamed.text
    assert _list(client, "central") == saved
    _assert_problem(get(client, _dashboards_url()), 404, "network-not-found")


def test_a_deleted_network_takes_its_dashboards_with_it(client_on_each_kind: TestClient) -> None:
    # Arrange
    client = client_on_each_kind
    _save_two_dashboards(client)

    # Act
    assert delete(client, network_url()).status_code == 204

    # Assert
    _assert_problem(get(client, _dashboards_url()), 404, "network-not-found")
    _expect_ok(create_network(client))
    assert _describe(_list(client)) == _DEFAULTS
    assert get_warehouse().dashboards.find(_KEY) is None


def test_a_copy_has_the_dashboards_of_its_source_with_the_same_ids(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    saved = _save_two_dashboards(client)

    # Act
    copied = post(client, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    assert _list(client, "copy") == saved
    _expect_ok(put(client, f"{_dashboards_url('copy')}/default", {"name": "Mine", "cards": []}))
    assert _list(client) == saved


def test_a_copy_of_a_network_that_has_saved_none_has_saved_none(network: TestClient) -> None:
    # Act
    copied = post(network, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    assert get_warehouse().dashboards.find(NetworkKey(project=PROJECT, name="copy")) is None
    assert _describe(_list(network, "copy")) == _DEFAULTS


def test_pypsa_answers_its_nineteen_card_presets(client: TestClient) -> None:
    # Act
    response = get(client, "/api/frameworks/pypsa/card-presets")

    # Assert
    assert response.status_code == 200, response.text
    _validate(response.json(), "CardPresetPage")
    items = response.json()["items"]
    assert len(items) == 19
    assert (items[0]["id"], items[0]["title"]) == ("dispatch", "Dispatch over time by carrier")
    assert items == [preset.model_dump(mode="json") for preset in PyPSAFramework().card_presets]
    unchanged = client.get(
        "/api/frameworks/pypsa/card-presets", headers={"If-None-Match": response.headers["ETag"]}
    )
    assert unchanged.status_code == 304


@pytest.mark.calliope
def test_calliope_answers_no_card_preset(client: TestClient) -> None:
    # Act
    response = get(client, "/api/frameworks/calliope/card-presets")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json() == {"items": []}


def test_the_card_presets_of_a_framework_that_is_not_installed_are_not_found(
    client: TestClient,
) -> None:
    _assert_problem(get(client, "/api/frameworks/absent/card-presets"), 404, "framework-not-found")


_ONE_OF_EACH_TYPE: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "b1"},
    {"component_type": "Bus", "name": "b2"},
    {"component_type": "Carrier", "name": "gas", "co2_emissions": 0.2},
    {"component_type": "Generator", "name": "g1", "bus": "b1", "carrier": "gas"},
    {"component_type": "Load", "name": "l1", "bus": "b2"},
    {"component_type": "Line", "name": "ln1", "bus0": "b1", "bus1": "b2", "x": 0.1},
    {"component_type": "Link", "name": "lk1", "bus0": "b1", "bus1": "b2"},
    {"component_type": "StorageUnit", "name": "s1", "bus": "b1"},
)


def test_every_formula_of_the_pypsa_default_and_presets_passes_the_check(
    network: TestClient,
) -> None:
    # Arrange
    for added in add_components(network, _ONE_OF_EACH_TYPE):
        _expect_ok(added)
    cards = [
        *_default_cards(),
        *_default_cards("results"),
        *(preset["card"] for preset in _read_presets(network)),
    ]
    formulas = [
        card["value"] if card["kind"] == "chart" else card["source"].get("value") for card in cards
    ]
    derived = [
        {"name": f"formula-{index}", "expression": formula["expression"]}
        for index, formula in enumerate(held for held in formulas if held is not None)
    ]

    # Act
    checked = post(network, f"{network_url()}/derived-values:check", {"derived_values": derived})

    # Assert
    assert checked.status_code == 200, checked.text
    assert len(derived) == 41
    refused = {
        sent["expression"]: [problem["message"] for problem in held["problems"]]
        for sent, held in zip(derived, checked.json()["derived_values"], strict=True)
        if held["problems"]
    }
    assert refused == {}


def _read_presets(client: TestClient) -> list[dict[str, Any]]:
    presets: list[dict[str, Any]] = get(client, "/api/frameworks/pypsa/card-presets").json()[
        "items"
    ]
    return presets


def test_the_dashboards_of_another_network_of_the_project_are_its_own(network: TestClient) -> None:
    # Arrange
    _expect_ok(post(network, networks_url(), {"name": "other", "framework": "pypsa"}))
    _expect_ok(put(network, _dashboard_url("default"), {"name": "Costs", "cards": []}))

    # Act
    listed = _list(network, "other")

    # Assert
    assert _describe(listed) == _DEFAULTS


def _find_enum(held: dict[str, Any], definitions: dict[str, Any]) -> list[Any] | None:
    branches = [branch for branch in held.get("anyOf", [held]) if branch.get("type") != "null"]
    if len(branches) != 1:
        return None
    reference = branches[0].get("$ref")
    resolved = branches[0] if reference is None else definitions[reference.rsplit("/", 1)[-1]]
    values: list[Any] | None = resolved.get("enum")
    return values


@pytest.mark.parametrize(
    ("schema", "model"),
    [
        ("Dashboard", Dashboard),
        ("DashboardWrite", DashboardContent),
        ("ChartCard", ChartCard),
        ("ChartCardContent", ChartCardContent),
        ("TableCard", TableCard),
        ("TableCardContent", TableCardContent),
        ("MetricCard", MetricCard),
        ("MetricCardContent", MetricCardContent),
        ("TextCard", TextCard),
        ("TextCardContent", TextCardContent),
        ("Formula", Formula),
        ("TableSort", TableSort),
        ("TableRowCondition", TableRowCondition),
        ("RunFactSource", RunFactSource),
        ("FormulaSource", FormulaSource),
        ("CardPreset", CardPreset),
    ],
)
def test_the_contract_writes_each_dashboard_schema_as_the_app_holds_it(
    schema: str, model: type[BaseModel]
) -> None:
    # Arrange
    documented = _CONTRACT["components"]["schemas"][schema]
    held = model.model_json_schema()

    # Assert
    assert set(documented["properties"]) == set(held["properties"])
    assert set(documented["required"]) == set(held["required"])
    undescribed = [
        name for name, written in documented["properties"].items() if "description" not in written
    ]
    assert undescribed == []
    for name, written in documented["properties"].items():
        expected = _find_enum(held["properties"][name], held.get("$defs", {}))
        assert written.get("enum") == expected, name
