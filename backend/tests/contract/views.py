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
from tz_ps_models import NetworkKey, Panel, PanelQuery, View, ViewContent, ViewPreset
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
from tz_ps_conductor import project, views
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
        "query": None,
        "display": {"kind": "text", "cols": 6, "rows": 2, "heading": "Heading", "note": note},
    }


def _query(expression: str | None = None, **fields: Any) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        **({} if expression is None else {"expression": expression}),
        "expressions": None,
        "group_by": [],
        "aggregate": "sum",
        "over_time": None,
        "filter": None,
        "time": None,
        "limits": {},
        "split_by_sign": False,
        **fields,
    }


def _metric_panel(expression: str) -> dict[str, Any]:
    return {
        "id": "metric",
        "query": _query(expression),
        "display": {"kind": "metric", "cols": 3, "rows": 2, "label": "Value", "trend": True},
    }


def _table_panel() -> dict[str, Any]:
    return {
        "id": "table",
        "query": _query(
            expressions=["Generator.p_nom", "supply(Generator)"],
            group_by=["carrier"],
            filter={
                "component_type": "Generator",
                "match": "any",
                "conditions": [{"key": "carrier", "operator": "in", "values": ["gas", None]}],
            },
        ),
        "display": {
            "kind": "table",
            "cols": 12,
            "rows": 8,
            "title": None,
            "sort": {"column": None, "descending": True},
            "total": True,
            "row_filter": [{"column": "c1", "operator": ">=", "values": ["100"]}],
        },
    }


def _chart_panel() -> dict[str, Any]:
    return {
        "id": "chart",
        "query": _query("Generator.p_nom", group_by=["carrier", "bus"], aggregate="max"),
        "display": {
            "kind": "chart",
            "cols": 8,
            "rows": 7,
            "type": "stacked-area",
            "x": "carrier",
            "facet": "bus",
            "x_limit": "all",
            "resolution": "weekly",
        },
    }


def _with_query(**fields: Any) -> dict[str, Any]:
    return {
        "name": "Costs",
        "display": {},
        "panels": [{**_chart_panel(), "query": _query(**fields)}],
    }


def _add(
    client: TestClient,
    name: str,
    panels: list[dict[str, Any]] | None = None,
    **fields: Any,
) -> Response:
    body = {"name": name, "display": {}, "panels": panels or [], **fields}
    return post(client, _views_url(), body)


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
    written = put(client, _view_url(view_id), {"name": "  Costs ", "display": {}, "panels": panels})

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
    body = {"name": "Costs", "display": {}, "panels": [_text_panel()]}
    first = network.put(_view_url(view_id), json=body, headers={"If-Match": read})
    assert first.status_code == 200, first.text

    # Act
    stale = network.put(
        _view_url(view_id),
        json={"name": "Late", "display": {}, "panels": []},
        headers={"If-Match": read},
    )
    current = network.put(
        _view_url(view_id),
        json={"name": "On time", "display": {}, "panels": []},
        headers={"If-Match": first.headers["ETag"]},
    )

    # Assert
    _assert_problem(stale, 412, "precondition-failed")
    assert current.status_code == 200, current.text
    assert _list(network)[0]["name"] == "On time"


def test_a_delete_that_names_a_stale_revision_is_refused(network: TestClient) -> None:
    # Arrange
    created = _add(network, "Costs")
    renamed = put(
        network, _view_url(created.json()["id"]), {"name": "Spend", "display": {}, "panels": []}
    )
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
    second = put(network, _view_url(view_id), {"name": "Second", "display": {}, "panels": []})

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
    renamed = put(
        network, _view_url(created.json()["id"]), {"name": taken, "display": {}, "panels": []}
    )

    # Assert
    _assert_problem(added, 409, "view-exists")
    _assert_problem(renamed, 409, "view-exists")
    assert [held["name"] for held in _list(network)] == ["Overview", "Costs"]


def test_a_view_may_keep_its_own_name_in_another_case(network: TestClient) -> None:
    # Arrange
    view_id = _create(network, "Overview")

    # Act
    renamed = put(network, _view_url(view_id), {"name": "OVERVIEW", "display": {}, "panels": []})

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
        put(network, _view_url("absent"), {"name": "Costs", "display": {}, "panels": []}),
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
        json={"name": "Spend", "display": {}, "panels": []},
        headers={"If-Match": created.headers["ETag"]},
    )

    # Assert
    assert saved.status_code == 200, saved.text


def test_a_display_holds_what_the_client_sent_and_reads_back_unchanged(
    network: TestClient,
) -> None:
    # Arrange
    display = {"needs_results": True, "a-key-no-client-knows": [1, {"nested": None}, "x"]}
    panels = [{**_chart_panel(), "display": {**_chart_panel()["display"], "colour": "🎨"}}]

    # Act
    created = _add(network, "Prices", panels, display=display)

    # Assert
    assert created.status_code == 201, created.text
    read = get(network, _view_url(created.json()["id"])).json()
    assert (read["display"], read["panels"]) == (display, panels)


def test_a_view_over_256_kib_as_stored_is_too_large(network: TestClient) -> None:
    # Arrange
    view_id = _create(network)
    before = _list(network)
    body = {"name": "Costs", "display": {"blob": "x" * 256 * 1024}, "panels": []}

    # Act
    answers = [post(network, _views_url(), body), put(network, _view_url(view_id), body)]

    # Assert
    for answer in answers:
        _assert_problem(answer, 413, "view-too-large")
    assert _list(network) == before


def test_a_view_just_under_256_kib_as_stored_is_saved(network: TestClient) -> None:
    # Arrange
    body = {"name": "Costs", "display": {"blob": "x" * (255 * 1024)}, "panels": []}

    # Act
    created = post(network, _views_url(), body)

    # Assert
    assert created.status_code == 201, created.text


def test_a_view_of_exactly_256_kib_as_stored_saves_and_saves_again_unchanged(
    network: TestClient,
) -> None:
    # Arrange
    body = _body_stored_at(256 * 1024)

    # Act
    created = post(network, _views_url(), body)
    resaved = put(network, _view_url(created.json()["id"]), body)

    # Assert
    assert (created.status_code, resaved.status_code) == (201, 200), resaved.text


def test_a_new_view_one_byte_over_256_kib_as_stored_is_too_large(network: TestClient) -> None:
    # Act
    answer = post(network, _views_url(), _body_stored_at(256 * 1024 + 1))

    # Assert
    _assert_problem(answer, 413, "view-too-large")


def _body_stored_at(size: int) -> dict[str, Any]:
    stored_id = "0" * 32
    empty = View(id=stored_id, revision=stored_id, name="Costs", display={"blob": ""}, panels=())
    padding = size - len(empty.model_dump_json().encode("utf-8"))
    return {"name": "Costs", "display": {"blob": "x" * padding}, "panels": []}


@pytest.mark.parametrize(
    "body",
    [
        {"name": "Costs", "display": {"note": "a\u0000b"}, "panels": []},
        {"name": "Costs", "display": {"a\u0000b": 1}, "panels": []},
        {"name": "Costs", "display": {"deep": [{"list": ["\u0000"]}]}, "panels": []},
        {
            "name": "Costs",
            "display": {},
            "panels": [{**_text_panel(), "display": {"note": "\u0000"}}],
        },
        _with_query(expression="Generator.p_nom\u0000"),
        _with_query(
            expression="Generator.p_nom",
            filter={
                "component_type": "Generator",
                "conditions": [{"key": "carrier", "operator": "in", "values": ["g\u0000"]}],
            },
        ),
    ],
    ids=[
        "a-display-value",
        "a-display-key",
        "deep-in-a-display",
        "a-panel-display",
        "a-query-expression",
        "a-filter-value",
    ],
)
def test_a_nul_character_anywhere_in_a_view_is_refused(
    network: TestClient, body: dict[str, Any]
) -> None:
    # Arrange
    view_id = _create(network)
    before = _list(network)

    # Act
    answers = [put(network, _view_url(view_id), body), post(network, _views_url(), body)]

    # Assert
    for answer in answers:
        _assert_problem(answer, 422, "validation-failed")
    assert _list(network) == before


def test_a_table_of_twenty_four_formulas_reads_back_as_sent(network: TestClient) -> None:
    # Arrange
    expressions = [f"Generator.p_nom * {index}" for index in range(24)]
    panels = [{**_table_panel(), "query": {**_table_panel()["query"], "expressions": expressions}}]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "display": {}, "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    _validate(written.json(), "View")
    assert get(network, _view_url(view_id)).json()["panels"] == panels


def test_a_panel_whose_formula_does_not_parse_is_saved_and_read_back(network: TestClient) -> None:
    # Arrange
    panels = [_metric_panel("sum(((")]

    # Act
    view_id = _create(network)
    written = put(network, _view_url(view_id), {"name": "Costs", "display": {}, "panels": panels})

    # Assert
    assert written.status_code == 200, written.text
    assert get(network, _view_url(view_id)).json()["panels"] == panels


@pytest.mark.parametrize(
    "body",
    [
        {
            "name": "Costs",
            "display": {},
            "panels": [_text_panel(f"note-{index}") for index in range(41)],
        },
        {"name": "Costs", "display": {}, "panels": [_text_panel(), _text_panel()]},
        {"name": " ", "display": {}, "panels": []},
        {"name": "x" * 61, "display": {}, "panels": []},
        {"name": "Costs", "panels": []},
        {"name": "Costs", "display": [], "panels": []},
        {"name": "Costs", "display": {}, "panels": [{"id": "note", "display": {}}]},
        {"name": "Costs", "display": {}, "panels": [{**_text_panel(), "width": "half"}]},
        _with_query(expression="Generator.p_nom", aggregate="median"),
        _with_query(expression="Generator.p_nom", over_time="max"),
        _with_query(expressions=["Generator.p_nom"]),
        _with_query(expressions=[f"Generator.p_nom * {index}" for index in range(25)]),
        _with_query(expression="Generator.p_nom", group_by=["a", "b", "c", "d"]),
        _with_query(expression="Generator.p_nom", time={"offset": -1}),
        _with_query(
            expression="Generator.p_nom",
            filter={
                "component_type": "Generator",
                "conditions": [{"key": "carrier", "operator": "between", "values": ["1"]}],
            },
        ),
        {"name": "Costs", "display": {}, "panels": [], "id": "mine"},
    ],
    ids=[
        "a-41st-panel",
        "two-panels-with-one-id",
        "a-blank-name",
        "a-name-of-61-characters",
        "no-display",
        "a-display-that-is-no-object",
        "a-panel-with-no-query",
        "a-field-no-panel-holds",
        "an-unknown-aggregate",
        "an-unknown-over-time",
        "one-expression-in-expressions",
        "25-expressions",
        "four-group-keys",
        "a-time-window-with-a-negative-offset",
        "a-condition-with-an-operator-no-filter-takes",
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
    body = {"name": name, "display": {}, "panels": []}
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
    _expect_ok(
        put(
            client,
            f"{_views_url('copy')}/{copied_id}",
            {"name": "Mine", "display": {}, "panels": []},
        )
    )
    assert _list(client) == saved


def test_a_copy_keeps_its_source_s_views_and_one_saved_to_it_before_they_arrive(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    saved = _save_two_views(client)
    copy_after_a_save = views.copy_views

    def save_first(warehouse: Any, source: NetworkKey, target: NetworkKey) -> None:
        _expect_ok(
            post(client, _views_url(target.name), {"name": "Early", "display": {}, "panels": []})
        )
        copy_after_a_save(warehouse, source, target)

    monkeypatch.setattr(project, "copy_views", save_first)

    # Act
    copied = post(client, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    held = [_without_revision(view) for view in _list(client, "copy")]
    assert held[:2] == [_without_revision(view) for view in saved]
    assert [view["name"] for view in held[2:]] == ["Early"]


def _without_revision(view: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in view.items() if key != "revision"}


def test_a_copy_of_a_network_that_has_saved_none_has_saved_none(network: TestClient) -> None:
    # Act
    copied = post(network, f"{network_url()}:copy", {"name": "copy"})

    # Assert
    assert copied.status_code == 201, copied.text
    assert get_warehouse().views.find(NetworkKey(project=PROJECT, name="copy")) is None
    assert _list(network, "copy") == []


def test_pypsa_answers_its_thirty_eight_view_presets_with_no_drawing(client: TestClient) -> None:
    # Act
    response = get(client, "/api/frameworks/pypsa/view-presets")

    # Assert
    assert response.status_code == 200, response.text
    _validate(response.json(), "ViewPresetPage")
    items = response.json()["items"]
    assert len(items) == 38
    assert {key for item in items for key in item} == {"id", "title", "query"}
    assert {key for item in items for key in item["query"]} == set(PanelQuery.model_fields)
    assert (items[0]["id"], items[0]["title"]) == ("dispatch", "Dispatch over time by carrier")
    assert items == [preset.model_dump(mode="json") for preset in PyPSAFramework().view_presets]
    unchanged = client.get(
        "/api/frameworks/pypsa/view-presets", headers={"If-None-Match": response.headers["ETag"]}
    )
    assert unchanged.status_code == 304


def test_pypsa_answers_its_starting_views_with_the_drawing_the_server_never_reads(
    client: TestClient,
) -> None:
    # Act
    response = get(client, "/api/frameworks/pypsa/starting-views")

    # Assert
    assert response.status_code == 200, response.text
    _validate(response.json(), "StartingViewPage")
    items = response.json()["items"]
    assert [(item["name"], len(item["panels"])) for item in items] == [
        ("Overview", 12),
        ("Results", 17),
    ]
    assert {key for item in items for key in item} == {"name", "display", "panels"}
    assert items == [view.model_dump(mode="json") for view in PyPSAFramework().starting_views.views]
    unchanged = client.get(
        "/api/frameworks/pypsa/starting-views", headers={"If-None-Match": response.headers["ETag"]}
    )
    assert unchanged.status_code == 304


def test_the_first_starting_view_is_the_one_a_page_opens_on(client: TestClient) -> None:
    # Act
    items = get(client, "/api/frameworks/pypsa/starting-views").json()["items"]

    # Assert
    assert items[0]["display"]["needs_results"] is False
    assert items[1]["display"]["needs_results"] is True


def test_the_starting_views_of_a_framework_that_is_not_installed_are_not_found(
    client: TestClient,
) -> None:
    _assert_problem(
        get(client, "/api/frameworks/absent/starting-views"), 404, "framework-not-found"
    )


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
    expressions = [
        expression
        for preset in _read_presets(network)
        for expression in preset["query"].get("expressions") or [preset["query"]["expression"]]
    ]
    derived = [
        {"name": f"formula-{index}", "expression": expression}
        for index, expression in enumerate(expressions)
    ]

    # Act
    checked = post(network, f"{network_url()}/derived-values:check", {"derived_values": derived})

    # Assert
    assert checked.status_code == 200, checked.text
    assert len(derived) == 46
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
        ("Panel", Panel),
        ("PanelQuery", PanelQuery),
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
    assert set(documented.get("required", [])) == set(held.get("required", []))
    undescribed = [
        name for name, written in documented["properties"].items() if "description" not in written
    ]
    assert undescribed == []
    for name, written in documented["properties"].items():
        expected = _find_enum(held["properties"][name], held.get("$defs", {}))
        assert _find_enum(written, _CONTRACT["components"]["schemas"]) == expected, name
