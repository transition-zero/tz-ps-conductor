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
    ChartPanel,
    ChartPanelContent,
    Formula,
    FormulaSource,
    MetricPanel,
    MetricPanelContent,
    NetworkKey,
    RunFactSource,
    TablePanel,
    TablePanelContent,
    TableRowCondition,
    TableSort,
    TextPanel,
    TextPanelContent,
    View,
    ViewContent,
    ViewPreset,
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


def _views_url(network: str = NETWORK, project: str = PROJECT) -> str:
    return f"{network_url(project, network)}/views"


def _view_url(view_id: str) -> str:
    return f"{_views_url()}/{view_id}"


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
    response = get(client, _views_url(network))
    assert response.status_code == 200, response.text
    _validate(response.json(), "ViewPage")
    items: list[dict[str, Any]] = response.json()["items"]
    return items


def _text_panel(panel_id: str = "note", note: str = "") -> dict[str, Any]:
    return {
        "id": panel_id,
        "kind": "text",
        "cols": 6,
        "rows": 2,
        "heading": "Heading",
        "note": note,
    }


def _formula(expression: str) -> dict[str, Any]:
    return {"id": "f1", "name": "Value", "expression": expression, "unit": None}


def _metric_panel(expression: str) -> dict[str, Any]:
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


def _table_panel() -> dict[str, Any]:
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


def _chart_panel() -> dict[str, Any]:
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
    panels: list[dict[str, Any]] | None = None,
    **fields: Any,
) -> Response:
    return post(client, _views_url(), {"name": name, "panels": panels or [], **fields})


def _create(client: TestClient, name: str = "Home", **fields: Any) -> str:
    created = _add(client, name, **fields)
    assert created.status_code == 201, created.text
    view_id: str = created.json()["id"]
    return view_id


def test_a_network_that_has_saved_none_answers_no_view_and_writes_nothing(
    network: TestClient,
) -> None:
    # Act
    response = get(network, _views_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json() == {"items": [], "total": 0}
    assert get_warehouse().views.find(_KEY) is None


def test_a_saved_view_reads_back_and_leaves_the_networks_version_and_results_alone(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    store_dispatch_network(client)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    before = get(client, network_url()).json()
    versions = get(client, f"{network_url()}/versions").json()
    panels = [_text_panel(), _metric_panel("sum((("), _table_panel(), _chart_panel()]
    view_id = _create(client)

    # Act
    written = put(client, _view_url(view_id), {"name": "  Costs ", "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    read = get(client, _view_url(view_id))
    assert read.json() == written.json()
    assert read.headers["ETag"] == written.headers["ETag"] == f'"{read.json()["revision"]}"'
    assert (read.json()["name"], read.json()["panels"]) == ("Costs", panels)
    assert _list(client)[0] == read.json()
    after = get(client, network_url()).json()
    assert before["results_run_id"] == run_id
    assert (after["version_id"], after["results_run_id"]) == (
        before["version_id"],
        before["results_run_id"],
    )
    assert get(client, f"{network_url()}/versions").json() == versions


def test_a_created_view_is_placed_last_under_an_id_the_server_gives(
    network: TestClient,
) -> None:
    # Arrange
    first = _create(network)

    # Act
    created = _add(network, "Costs", [_text_panel()])

    # Assert
    assert created.status_code == 201, created.text
    _validate(created.json(), "View")
    assert created.headers["ETag"] == f'"{created.json()["revision"]}"'
    assert created.json()["panels"] == [_text_panel()]
    assert [held["id"] for held in _list(network)] == [first, created.json()["id"]]


def test_a_save_that_names_a_stale_revision_is_refused(network: TestClient) -> None:
    # Arrange
    view_id = _create(network)
    read = get(network, _view_url(view_id)).headers["ETag"]
    body = {"name": "Costs", "panels": [_text_panel()]}
    first = network.put(_view_url(view_id), json=body, headers={"If-Match": read})
    assert first.status_code == 200, first.text

    # Act
    stale = network.put(
        _view_url(view_id),
        json={"name": "Late", "panels": []},
        headers={"If-Match": read},
    )
    current = network.put(
        _view_url(view_id),
        json={"name": "On time", "panels": []},
        headers={"If-Match": first.headers["ETag"]},
    )

    # Assert
    _assert_problem(stale, 412, "precondition-failed")
    assert current.status_code == 200, current.text
    assert _list(network)[0]["name"] == "On time"


def test_a_delete_that_names_a_stale_revision_is_refused(network: TestClient) -> None:
    # Arrange
    created = _add(network, "Costs")
    renamed = put(network, _view_url(created.json()["id"]), {"name": "Spend", "panels": []})
    assert renamed.status_code == 200, renamed.text

    # Act
    stale = network.delete(
        _view_url(created.json()["id"]), headers={"If-Match": created.headers["ETag"]}
    )

    # Assert
    _assert_problem(stale, 412, "precondition-failed")
    assert len(_list(network)) == 1


def test_a_save_without_if_match_is_unconditional(network: TestClient) -> None:
    # Arrange
    view_id = _create(network, "First")

    # Act
    second = put(network, _view_url(view_id), {"name": "Second", "panels": []})

    # Assert
    assert second.status_code == 200, second.text
    assert _list(network)[0]["name"] == "Second"


@pytest.mark.parametrize("taken", ["overview", "OVERVIEW", " Overview "])
def test_a_name_another_view_holds_ignoring_case_is_refused(
    network: TestClient, taken: str
) -> None:
    # Arrange
    _create(network, "Overview")
    created = _add(network, "Costs")

    # Act
    added = _add(network, taken)
    renamed = put(network, _view_url(created.json()["id"]), {"name": taken, "panels": []})

    # Assert
    _assert_problem(added, 409, "view-exists")
    _assert_problem(renamed, 409, "view-exists")
    assert [held["name"] for held in _list(network)] == ["Overview", "Costs"]


def test_a_view_may_keep_its_own_name_in_another_case(network: TestClient) -> None:
    # Arrange
    view_id = _create(network, "Overview")

    # Act
    renamed = put(network, _view_url(view_id), {"name": "OVERVIEW", "panels": []})

    # Assert
    assert renamed.status_code == 200, renamed.text


def test_a_thirteenth_view_is_refused(network: TestClient) -> None:
    # Arrange
    for index in range(12):
        _expect_ok(_add(network, f"View {index}"))

    # Act
    thirteenth = _add(network, "One too many")

    # Assert
    _assert_problem(thirteenth, 422, "too-many-views")
    assert len(_list(network)) == 12


def test_the_only_view_cannot_be_deleted(network: TestClient) -> None:
    # Arrange
    _create(network, "Overview")
    results = _create(network, "Results")
    _expect_ok(delete(network, _view_url(results)))

    # Act
    last = delete(network, _view_url(_list(network)[0]["id"]))

    # Assert
    _assert_problem(last, 422, "last-view")
    assert [held["name"] for held in _list(network)] == ["Overview"]


def test_a_view_the_network_does_not_hold_is_not_found(network: TestClient) -> None:
    # Act
    answers = [
        get(network, _view_url("absent")),
        put(network, _view_url("absent"), {"name": "Costs", "panels": []}),
        delete(network, _view_url("absent")),
    ]

    # Assert
    for answer in answers:
        _assert_problem(answer, 404, "view-not-found")
    assert get_warehouse().views.find(_KEY) is None


def test_no_route_restores_a_default(network: TestClient) -> None:
    # Arrange
    view_id = _create(network)

    # Act
    answer = post(network, f"{_view_url(view_id)}:restore-default")

    # Assert
    assert answer.status_code in (404, 405), answer.text
    assert (
        "/projects/{project}/networks/{name}/views/{view}:restore-default"
        not in (_CONTRACT["paths"])
    )


def test_the_views_of_a_network_that_does_not_exist_are_not_found(client: TestClient) -> None:
    # Arrange
    _expect_ok(create_project(client))

    # Act
    answers = [get(client, _views_url()), _add(client, "Costs")]

    # Assert
    for answer in answers:
        _assert_problem(answer, 404, "network-not-found")


def test_a_reorder_answers_the_views_in_the_order_sent(network: TestClient) -> None:
    # Arrange
    overview = _create(network, "Overview")
    results = _create(network, "Results")
    costs = _create(network, "Costs")
    prices = _create(network, "Prices")

    # Act
    order = [prices, results, overview, costs]
    reordered = post(network, f"{_views_url()}:reorder", {"ids": order})

    # Assert
    assert reordered.status_code == 200, reordered.text
    _validate(reordered.json(), "ViewPage")
    assert [held["id"] for held in reordered.json()["items"]] == order
    assert _list(network) == reordered.json()["items"]


@pytest.mark.parametrize(
    "ids",
    [
        ["{overview}"],
        ["{overview}", "{costs}", "{costs}"],
        ["{overview}", "{costs}", "absent"],
        [],
    ],
    ids=["one-left-out", "one-twice", "one-unknown", "none"],
)
def test_a_reorder_that_does_not_name_every_view_once_is_refused(
    network: TestClient, ids: list[str]
) -> None:
    # Arrange
    named = {"{overview}": _create(network, "Overview"), "{costs}": _create(network, "Costs")}

    # Act
    refused = post(
        network, f"{_views_url()}:reorder", {"ids": [named.get(held, held) for held in ids]}
    )

    # Assert
    problem = _assert_problem(refused, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.ids"]
    assert [held["id"] for held in _list(network)] == list(named.values())


def test_a_reorder_leaves_the_revision_of_each_view_valid(network: TestClient) -> None:
    # Arrange
    overview = _create(network, "Overview")
    created = _add(network, "Costs")
    _expect_ok(post(network, f"{_views_url()}:reorder", {"ids": [created.json()["id"], overview]}))

    # Act
    saved = network.put(
        _view_url(created.json()["id"]),
        json={"name": "Spend", "panels": []},
        headers={"If-Match": created.headers["ETag"]},
    )

    # Assert
    assert saved.status_code == 200, saved.text


def test_needs_results_is_saved_as_sent_and_kept_by_a_write_that_leaves_it_out(
    network: TestClient,
) -> None:
    # Act
    overview = _create(network, "Overview")
    created = _add(network, "Prices", needs_results=True)
    kept = put(network, _view_url(created.json()["id"]), {"name": "Spend", "panels": []})
    overview_kept = put(network, _view_url(overview), {"name": "Home", "panels": []})
    cleared = put(
        network,
        _view_url(created.json()["id"]),
        {"name": "Spend", "panels": [], "needs_results": False},
    )
    plain = _add(network, "Costs")

    # Assert
    assert created.status_code == 201, created.text
    assert [
        answer.json()["needs_results"] for answer in (created, kept, overview_kept, cleared, plain)
    ] == [True, True, False, False, False]
    assert cleared.json()["revision"] != kept.json()["revision"]
    assert [held["needs_results"] for held in _list(network)] == [False, False, False]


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
    panels = [{**_table_panel(), "columns": columns, "row_filter": row_filter}]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    _validate(written.json(), "View")
    assert get(network, _view_url(view_id)).json()["panels"] == panels


def test_a_table_sent_without_a_row_filter_reads_back_with_an_empty_one(
    network: TestClient,
) -> None:
    # Arrange
    sent = {key: held for key, held in _table_panel().items() if key != "row_filter"}

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "panels": [sent]})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _view_url(view_id)).json()["panels"] == [_table_panel()]


def test_a_panel_whose_formula_does_not_parse_is_saved_and_read_back(network: TestClient) -> None:
    # Arrange
    panels = [_metric_panel("sum(((")]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _view_url(view_id)).json()["panels"] == panels


def test_a_table_panel_with_no_title_of_its_own_keeps_null(network: TestClient) -> None:
    # Arrange
    panels = [{**_table_panel(), "title": None}]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _view_url(view_id)).json()["panels"] == panels


def test_a_table_panel_sorted_by_its_rows_keeps_a_null_column(network: TestClient) -> None:
    # Arrange
    panels = [{**_table_panel(), "sort": {"column": None, "descending": False}}]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _view_url(view_id)).json()["panels"] == panels


@pytest.mark.parametrize(
    "body",
    [
        {"name": "Costs", "panels": [_text_panel(f"note-{index}") for index in range(41)]},
        {"name": "Costs", "panels": [_text_panel(), _text_panel()]},
        {"name": " ", "panels": []},
        {"name": "x" * 61, "panels": []},
        {"name": "Costs", "panels": [{**_text_panel(), "cols": 5}]},
        {"name": "Costs", "panels": [{**_text_panel(), "rows": 25}]},
        {"name": "Costs", "panels": [{**_text_panel(), "width": "half"}]},
        {"name": "Costs", "panels": [{**_table_panel(), "columns": []}]},
        {
            "name": "Costs",
            "panels": [
                {
                    **_table_panel(),
                    "columns": [{**_formula("1"), "id": f"c{index}"} for index in range(25)],
                }
            ],
        },
        {
            "name": "Costs",
            "panels": [
                {
                    **_table_panel(),
                    "row_filter": [{"column": "f1", "operator": "between", "values": ["1"]}],
                }
            ],
        },
        {"name": "Costs", "panels": [{**_table_panel(), "title": "x" * 81}]},
        {
            "name": "Costs",
            "panels": [{key: held for key, held in _table_panel().items() if key != "title"}],
        },
        {"name": "Costs", "panels": [], "id": "mine"},
    ],
    ids=[
        "a-41st-panel",
        "two-panels-with-one-id",
        "a-blank-name",
        "a-name-of-61-characters",
        "a-width-off-the-grid",
        "25-rows",
        "a-field-no-panel-holds",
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
    # Arrange
    view_id = _create(network)
    before = _list(network)

    # Act
    answers = [
        put(network, _view_url(view_id), body),
        post(network, _views_url(), body),
    ]

    # Assert
    for answer in answers:
        _assert_problem(answer, 422, "validation-failed")
    assert _list(network) == before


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
    body = {"name": name, "panels": []}
    rooted = {"$ref": "#/components/schemas/ViewWrite", "components": _CONTRACT["components"]}

    view_id = _create(network)

    # Act
    written = put(network, _view_url(view_id), body)

    # Assert
    assert Draft202012Validator(rooted).is_valid(body) is is_taken
    assert written.status_code == (200 if is_taken else 422), written.text
    if is_taken:
        assert written.json()["name"] == name.strip()


def _save_two_views(client: TestClient) -> list[dict[str, Any]]:
    _expect_ok(create_project(client))
    _expect_ok(create_network(client))
    _expect_ok(_add(client, "Home", [_text_panel()]))
    _expect_ok(_add(client, "Costs", [_chart_panel()]))
    return _list(client)


def test_a_renamed_network_keeps_its_views(
    client_on_each_kind: TestClient, warehouse_kind: WarehouseKind
) -> None:
    # Arrange
    client = client_on_each_kind
    saved = _save_two_views(client)

    # Act
    renamed = patch(client, network_url(), {"name": "central"})

    # Assert
    if warehouse_kind is WarehouseKind.POSTGRESQL:
        _assert_problem(renamed, 501, "network-rename-not-supported")
        assert _list(client) == saved
        return
    assert renamed.status_code == 200, renamed.text
    assert _list(client, "central") == saved
    _assert_problem(get(client, _views_url()), 404, "network-not-found")


def test_a_deleted_network_takes_its_views_with_it(client_on_each_kind: TestClient) -> None:
    # Arrange
    client = client_on_each_kind
    _save_two_views(client)

    # Act
    assert delete(client, network_url()).status_code == 204

    # Assert
    _assert_problem(get(client, _views_url()), 404, "network-not-found")
    _expect_ok(create_network(client))
    assert _list(client) == []
    assert get_warehouse().views.find(_KEY) is None


def test_a_copy_has_the_views_of_its_source_with_the_same_ids(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    saved = _save_two_views(client)

    # Act
    copied = post(client, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    assert _list(client, "copy") == saved
    copied_id = saved[0]["id"]
    _expect_ok(put(client, f"{_views_url('copy')}/{copied_id}", {"name": "Mine", "panels": []}))
    assert _list(client) == saved


def test_a_copy_of_a_network_that_has_saved_none_has_saved_none(network: TestClient) -> None:
    # Act
    copied = post(network, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    assert get_warehouse().views.find(NetworkKey(project=PROJECT, name="copy")) is None
    assert _list(network, "copy") == []


def test_pypsa_answers_its_nineteen_view_presets(client: TestClient) -> None:
    # Act
    response = get(client, "/api/frameworks/pypsa/view-presets")

    # Assert
    assert response.status_code == 200, response.text
    _validate(response.json(), "ViewPresetPage")
    items = response.json()["items"]
    assert len(items) == 19
    assert (items[0]["id"], items[0]["title"]) == ("dispatch", "Dispatch over time by carrier")
    assert items == [preset.model_dump(mode="json") for preset in PyPSAFramework().view_presets]
    unchanged = client.get(
        "/api/frameworks/pypsa/view-presets", headers={"If-None-Match": response.headers["ETag"]}
    )
    assert unchanged.status_code == 304


@pytest.mark.calliope
def test_calliope_answers_no_panel_preset(client: TestClient) -> None:
    # Act
    response = get(client, "/api/frameworks/calliope/view-presets")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json() == {"items": []}


def test_the_view_presets_of_a_framework_that_is_not_installed_are_not_found(
    client: TestClient,
) -> None:
    _assert_problem(get(client, "/api/frameworks/absent/view-presets"), 404, "framework-not-found")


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


def test_every_formula_of_the_pypsa_presets_passes_the_check(
    network: TestClient,
) -> None:
    # Arrange
    for added in add_components(network, _ONE_OF_EACH_TYPE):
        _expect_ok(added)
    panels = [preset["panel"] for preset in _read_presets(network)]
    formulas = [
        panel["value"] if panel["kind"] == "chart" else panel["source"].get("value")
        for panel in panels
    ]
    derived = [
        {"name": f"formula-{index}", "expression": formula["expression"]}
        for index, formula in enumerate(held for held in formulas if held is not None)
    ]

    # Act
    checked = post(network, f"{network_url()}/derived-values:check", {"derived_values": derived})

    # Assert
    assert checked.status_code == 200, checked.text
    assert len(derived) == 19
    refused = {
        sent["expression"]: [problem["message"] for problem in held["problems"]]
        for sent, held in zip(derived, checked.json()["derived_values"], strict=True)
        if held["problems"]
    }
    assert refused == {}


def _read_presets(client: TestClient) -> list[dict[str, Any]]:
    presets: list[dict[str, Any]] = get(client, "/api/frameworks/pypsa/view-presets").json()[
        "items"
    ]
    return presets


def test_the_views_of_another_network_of_the_project_are_its_own(network: TestClient) -> None:
    # Arrange
    _expect_ok(post(network, networks_url(), {"name": "other", "framework": "pypsa"}))
    _create(network, "Costs")

    # Act
    listed = _list(network, "other")

    # Assert
    assert listed == []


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
        ("View", View),
        ("ViewWrite", ViewContent),
        ("ChartPanel", ChartPanel),
        ("ChartPanelContent", ChartPanelContent),
        ("TablePanel", TablePanel),
        ("TablePanelContent", TablePanelContent),
        ("MetricPanel", MetricPanel),
        ("MetricPanelContent", MetricPanelContent),
        ("TextPanel", TextPanel),
        ("TextPanelContent", TextPanelContent),
        ("Formula", Formula),
        ("TableSort", TableSort),
        ("TableRowCondition", TableRowCondition),
        ("RunFactSource", RunFactSource),
        ("FormulaSource", FormulaSource),
        ("ViewPreset", ViewPreset),
    ],
)
def test_the_contract_writes_each_view_schema_as_the_app_holds_it(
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
