import json
import re
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_REQUEST_NOTE = re.compile(r"request urn:uuid:[0-9a-f-]{36}")
_CREATE_B: dict[str, Any] = {"op": "create", "type": "buses", "name": "b"}
_DISPATCH: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "zone_1"},
    {
        "op": "create",
        "type": "generators",
        "name": "gas",
        "body": {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0},
    },
    {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}},
]
_BUS_B_AND_ITS_REFERRERS: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "b"},
    {"op": "create", "type": "buses", "name": "x"},
    {"op": "create", "type": "buses", "name": "y"},
    {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b"}},
    {"op": "create", "type": "loads", "name": "d", "body": {"bus": "b"}},
    {"op": "create", "type": "lines", "name": "ln", "body": {"bus0": "x", "bus1": "b"}},
    {"op": "create", "type": "links", "name": "l", "body": {"bus0": "y", "bus1": "b"}},
    {
        "op": "create",
        "type": "shapes",
        "name": "s",
        "body": {"component": "Bus", "idx": "b"},
    },
]
_SERIES_FOR_DEMAND = {"loads": {"p_set": {"demand": [10.0, 5.0]}}}


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    path: str

    def read_version_id(self) -> str:
        response = self.client.get(self.path)
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def send(self, body: object, if_match: str | None = None) -> httpx.Response:
        return self.client.post(
            f"{self.path}/components:batch",
            content=json.dumps(body),
            headers={"Content-Type": "application/json", **_guard(if_match)},
        )

    def apply(self, operations: list[dict[str, Any]]) -> str:
        response = self.send({"operations": operations})
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def send_form(
        self, parts: list[tuple[str, bytes]], *, as_files: bool = False, if_match: str | None = None
    ) -> httpx.Response:
        boundary = "component-batch-form-boundary"
        form = b""
        for name, content in parts:
            file_name = f'; filename="{name}.json"' if as_files else ""
            form += (
                (
                    f"--{boundary}\r\n"
                    f'Content-Disposition: form-data; name="{name}"{file_name}\r\n'
                    "Content-Type: application/json\r\n\r\n"
                ).encode()
                + content
                + b"\r\n"
            )
        form += f"--{boundary}--\r\n".encode()
        return self.client.post(
            f"{self.path}/components:batch",
            content=form,
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                **_guard(if_match),
            },
        )

    def send_with_series(
        self, batch: object, series: object, *, as_files: bool = False, if_match: str | None = None
    ) -> httpx.Response:
        parts = [("batch", json.dumps(batch).encode()), ("series", json.dumps(series).encode())]
        return self.send_form(parts, as_files=as_files, if_match=if_match)

    def find_component(self, segment: str, name: str) -> dict[str, Any] | None:
        response = self.client.get(
            f"{self.path}/components/{segment}", params={"name_prefix": name}
        )
        assert response.status_code == httpx.codes.OK, response.text
        matching = [item for item in response.json()["items"] if item["name"] == name]
        return matching[0] if matching else None

    def read_version(self, version_id: str) -> dict[str, Any]:
        response = self.client.get(f"{self.path}/versions/{version_id}")
        assert response.status_code == httpx.codes.OK, response.text
        body: dict[str, Any] = response.json()
        return body

    def read_series(self, segment: str, attribute: str, name: str) -> list[float]:
        response = self.client.get(f"{self.path}/series")
        assert response.status_code == httpx.codes.OK, response.text
        values: list[float] = response.json()["series"][segment][attribute][name]
        return values


def _guard(if_match: str | None) -> dict[str, str]:
    return {} if if_match is None else {"If-Match": f'"{if_match}"'}


def _create_network(
    client: httpx.Client, aliases: Aliases, timesteps: list[str] | None, name: str = "baseline"
) -> _Network:
    project = aliases.alias("batches")
    if client.get(f"/projects/{project}").status_code == httpx.codes.NOT_FOUND:
        assert client.post("/projects", json={"name": project}).is_success
    body: dict[str, Any] = {"name": name, "framework": "PyPSA"}
    if timesteps is not None:
        body["timesteps"] = timesteps
    created = client.post(f"/projects/{project}/networks", json=body)
    assert created.is_success, created.text
    return _Network(client, f"/projects/{project}/networks/{name}")


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    return _create_network(client, aliases, None)


@pytest.fixture
def dispatch(network: _Network) -> _Network:
    network.apply(_DISPATCH)
    return network


@pytest.fixture
def dispatch_over_two(client: httpx.Client, aliases: Aliases) -> _Network:
    created = _create_network(client, aliases, ["t0", "t1"])
    created.apply(_DISPATCH)
    return created


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem


def _list_locations(problem: dict[str, Any]) -> list[str]:
    return [error["location"] for error in problem["errors"]]


def _list_answered(body: dict[str, Any]) -> list[str | None]:
    return [
        None if component is None else f"{component['component_type']} {component['name']}"
        for component in body["components"]
    ]


def _list_removed(body: dict[str, Any]) -> list[str]:
    return [f"{removed['type']}/{removed['name']}" for removed in body["removed"]]


def test_a_batch_answers_200_with_each_component_no_warnings_and_its_version(
    network: _Network,
) -> None:
    # Act
    response = network.send(
        {
            "operations": [
                _CREATE_B,
                {
                    "op": "create",
                    "type": "generators",
                    "name": "g",
                    "body": {"bus": "b", "p_nom": 100.0},
                },
            ]
        }
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert _list_answered(body) == ["Bus b", "Generator g"]
    assert body["warnings"] == []
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    assert body["version_id"] == network.read_version_id()


def test_a_batch_create_writes_a_curve_in_its_body(network: _Network) -> None:
    # Act
    network.apply(
        [
            _CREATE_B,
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"bus": "b", "capital_cost": {"0": 0.0, "500": 4.0}},
            },
        ]
    )

    # Assert
    held = network.find_component("generators", "g")
    assert held is not None
    assert held["capital_cost"] == {"0.0": 0.0, "500.0": 4.0}


@pytest.mark.parametrize(
    ("operations", "title"),
    [
        (
            [_CREATE_B, {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b"}}],
            "edit 2 components",
        ),
        ([_CREATE_B], "edit 1 component"),
    ],
    ids=["two", "one"],
)
def test_a_batch_is_titled_with_the_count_of_its_operations(
    network: _Network, operations: list[dict[str, Any]], title: str
) -> None:
    # Act
    version_id = network.apply(operations)

    # Assert
    assert network.read_version(version_id)["title"] == title


def test_a_batch_saves_the_title_and_description_it_is_given(network: _Network) -> None:
    # Act
    response = network.send(
        {"title": "Add the north bus", "description": "For the 2030 run", "operations": [_CREATE_B]}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = network.read_version(response.json()["version_id"])
    assert (version["title"], version["description"]) == ("Add the north bus", "For the 2030 run")


@pytest.mark.parametrize(
    ("fields", "title"),
    [
        ({}, "edit 1 component"),
        ({"title": "Add b", "description": None}, "Add b"),
        ({"title": "Add b", "description": ""}, "Add b"),
        ({"title": "Add b", "description": "  "}, "Add b"),
    ],
    ids=["neither", "null", "empty", "blank"],
)
def test_a_batch_without_a_description_is_described_by_its_request_note(
    network: _Network, fields: dict[str, Any], title: str
) -> None:
    # Act
    response = network.send({**fields, "operations": [_CREATE_B]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = network.read_version(response.json()["version_id"])
    assert version["title"] == title
    assert _REQUEST_NOTE.fullmatch(version["description"]), version


@pytest.mark.parametrize(
    "title", ["", "   ", "line one\nline two", "line one\rline two", "line one\n"]
)
def test_a_title_that_is_blank_or_not_one_line_is_refused_and_nothing_is_written(
    network: _Network, title: str
) -> None:
    # Arrange
    before = network.read_version_id()

    # Act
    response = network.send({"title": title, "operations": [_CREATE_B]})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert _list_locations(problem) == ["body.title"]
    assert network.read_version_id() == before


def test_a_failing_operation_is_named_in_the_refusal(dispatch: _Network) -> None:
    # Arrange
    before = dispatch.read_version_id()

    # Act
    response = dispatch.send(
        {
            "operations": [
                _CREATE_B,
                {
                    "op": "update",
                    "type": "generators",
                    "name": "gas",
                    "body": {"marginal_cost": 40.0},
                },
                {
                    "op": "create",
                    "type": "generators",
                    "name": "g",
                    "body": {"bus": "b", "p_nom": "lots"},
                },
            ]
        }
    )

    # Assert
    problem = _assert_problem(
        response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-component-attributes"
    )
    assert _list_locations(problem) == ["operations[2].p_nom"]
    assert problem["detail"].startswith("operations[2]")
    assert dispatch.read_version_id() == before
    assert dispatch.find_component("buses", "b") is None
    gas = dispatch.find_component("generators", "gas")
    assert gas is not None
    assert gas["marginal_cost"] == 50.0


@pytest.mark.parametrize(
    ("operation", "status", "slug", "location"),
    [
        (
            {"op": "create", "type": "buses", "name": "zone_1"},
            409,
            "component-exists",
            "operations[1].name",
        ),
        (
            {"op": "update", "type": "buses", "name": "b", "body": {"name": "zone_1"}},
            409,
            "component-exists",
            "operations[1].name",
        ),
        (
            {"op": "update", "type": "buses", "name": "nowhere", "body": {}},
            404,
            "component-not-found",
            "operations[1].name",
        ),
        (
            {"op": "delete", "type": "buses", "name": "nowhere"},
            404,
            "component-not-found",
            "operations[1].name",
        ),
        (
            {"op": "create", "type": "widgets", "name": "w"},
            422,
            "unknown-component-type",
            "operations[1].type",
        ),
        (
            {"op": "create", "type": "buses", "name": ".."},
            422,
            "component-name-reserved",
            "operations[1].name",
        ),
        (
            {"op": "create", "type": "buses", "name": "c", "body": {"component_type": "Generator"}},
            422,
            "component-type-mismatch",
            "operations[1].component_type",
        ),
        (
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"bus": "b", "p_max_pu": [0.5, 0.6]},
            },
            422,
            "invalid-component-attributes",
            "operations[1].p_max_pu",
        ),
        (
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"bus": "b", "capital_cost": {"0": 0.0, "0.0": 1.0}},
            },
            422,
            "invalid-component-attributes",
            "operations[1].capital_cost",
        ),
        (
            {"op": "update", "type": "generators", "name": "gas", "body": {"bus": None}},
            422,
            "invalid-component-attributes",
            "operations[1].bus",
        ),
        (
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"bus": "b", "marginal_cost": True},
            },
            422,
            "invalid-component-attributes",
            "operations[1].marginal_cost",
        ),
        (
            {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": float("nan")}},
            422,
            "invalid-component-attributes",
            "operations[1].p_nom",
        ),
        (
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"bus": "b", "capital_cost": {"0": True, "1": 2.0}},
            },
            422,
            "invalid-component-attributes",
            "operations[1].capital_cost",
        ),
        (
            {
                "op": "update",
                "type": "generators",
                "name": "gas",
                "body": {"capital_cost": {"0": True, "1": 2.0}},
            },
            422,
            "invalid-component-attributes",
            "operations[1].capital_cost",
        ),
        (
            {"op": "delete", "type": "buses", "name": "b", "body": {}},
            422,
            "validation-failed",
            "body.operations.1",
        ),
    ],
    ids=[
        "create taken",
        "rename taken",
        "update missing",
        "delete missing",
        "undeclared type",
        "reserved name",
        "type mismatch",
        "series in a body",
        "curve with a repeated breakpoint",
        "required reference cleared",
        "boolean number",
        "NaN",
        "boolean in a created curve",
        "boolean in an updated curve",
        "delete with a body",
    ],
)
def test_a_refused_operation_is_located_at_the_field_that_names_the_cause(
    dispatch: _Network, operation: dict[str, Any], status: int, slug: str, location: str
) -> None:
    # Act
    response = dispatch.send({"operations": [_CREATE_B, operation]})

    # Assert
    problem = _assert_problem(response, status, slug)
    assert location in _list_locations(problem), problem


@pytest.mark.parametrize(
    ("operation", "locations", "detail"),
    [
        (
            {
                "op": "create",
                "type": "generators",
                "name": "g",
                "body": {"foo": 1, "capital_cost": {"0": True, "1": 2.0}},
            },
            ["operations[1].bus", "operations[1].foo", "operations[1].capital_cost"],
            "operations[1]: invalid attributes for Generator 'g': bus - Field required, "
            "foo - Extra inputs are not permitted, "
            "capital_cost - breakpoint 0: a boolean is not a number",
        ),
        (
            {
                "op": "update",
                "type": "generators",
                "name": "gas",
                "body": {"foo": 1, "capital_cost": True},
            },
            ["operations[1].foo", "operations[1].capital_cost"],
            "operations[1]: invalid attributes for Generator 'gas': "
            "foo - Extra inputs are not permitted, capital_cost - a boolean is not a number",
        ),
    ],
    ids=["create", "update"],
)
def test_a_refused_number_is_reported_together_with_the_models_refusals(
    dispatch: _Network, operation: dict[str, Any], locations: list[str], detail: str
) -> None:
    # Arrange
    before = dispatch.read_version_id()

    # Act
    response = dispatch.send({"operations": [_CREATE_B, operation]})

    # Assert
    problem = _assert_problem(
        response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-component-attributes"
    )
    assert _list_locations(problem) == locations
    assert problem["detail"] == detail
    assert dispatch.read_version_id() == before


def test_an_empty_batch_is_refused(network: _Network) -> None:
    # Act
    response = network.send({"operations": []})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert _list_locations(problem) == ["body.operations"]


@pytest.mark.parametrize("name", ["g", "g.1"], ids=["plain name", "name with a dot"])
def test_a_curve_the_batch_leaves_unsolvable_is_refused_at_the_operation_that_wrote_it(
    network: _Network, name: str
) -> None:
    # Arrange
    before = network.read_version_id()
    generator = {
        "op": "create",
        "type": "generators",
        "name": name,
        "body": {"bus": "b", "p_nom": 100, "marginal_cost": {"0": 0.0, "0.5": 50.0}},
    }

    # Act
    response = network.send({"operations": [_CREATE_B, generator]})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-network-values")
    assert "operations[1].marginal_cost" in _list_locations(problem), problem
    assert network.read_version_id() == before


def test_a_required_reference_the_batch_leaves_naming_nothing_is_located_at_its_operation(
    network: _Network,
) -> None:
    # Act
    response = network.send(
        {
            "operations": [
                _CREATE_B,
                {"op": "create", "type": "generators", "name": "g", "body": {"bus": "nowhere"}},
            ]
        }
    )

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-network-values")
    assert _list_locations(problem) == ["operations[1].bus"]


def test_a_delete_the_rest_of_the_batch_leaves_required_answers_409_at_the_delete(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.send(
        {
            "operations": [
                {"op": "delete", "type": "generators", "name": "gas"},
                {"op": "delete", "type": "buses", "name": "zone_1"},
            ]
        }
    )

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "component-has-referrers")
    assert _list_locations(problem) == ["Load.demand.bus"]
    assert problem["detail"].startswith("operations[1]")


def test_a_batch_that_changes_nothing_answers_the_current_version_even_with_a_stale_if_match(
    dispatch: _Network,
) -> None:
    # Arrange
    stale = dispatch.read_version_id()
    update = {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}
    current = dispatch.apply([update])

    # Act
    response = dispatch.send({"operations": [update]}, if_match=stale)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == current
    assert response.headers["etag"] == f'"{current}"'


@pytest.mark.parametrize(
    "operations",
    [
        [_CREATE_B, {"op": "delete", "type": "buses", "name": "b"}],
        [
            {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 30.0}},
            {"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 50.0}},
        ],
    ],
    ids=["create then delete", "update then undo"],
)
def test_a_batch_whose_operations_undo_each_other_writes_nothing(
    dispatch: _Network, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    before = dispatch.read_version_id()

    # Act
    response = dispatch.send({"operations": operations})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == before
    assert dispatch.read_version_id() == before


@pytest.mark.parametrize(
    "body",
    [{"carrier": "nope"}, {"p_nom": -5.0}],
    ids=["advisory reference naming nothing", "capacity below zero"],
)
def test_a_batch_that_changes_nothing_answers_no_warning_of_what_it_leaves_alone(
    dispatch: _Network, body: dict[str, Any]
) -> None:
    # Arrange
    update = {"op": "update", "type": "generators", "name": "gas", "body": body}
    before = dispatch.apply([update])

    # Act
    response = dispatch.send({"operations": [update]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == before
    assert response.json()["warnings"] == []


def test_a_stale_if_match_is_answered_before_an_operations_refusal(dispatch: _Network) -> None:
    # Arrange
    read = dispatch.read_version_id()
    dispatch.apply(
        [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]
    )

    # Act
    response = dispatch.send(
        {
            "operations": [
                {
                    "op": "update",
                    "type": "generators",
                    "name": "missing",
                    "body": {"marginal_cost": 30.0},
                }
            ]
        },
        if_match=read,
    )

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_cascade_answers_nothing_for_its_operation_lists_what_it_removed_and_is_one_edit(
    network: _Network,
) -> None:
    # Arrange
    network.apply(_BUS_B_AND_ITS_REFERRERS)

    # Act
    response = network.send(
        {"operations": [{"op": "delete", "type": "buses", "name": "b", "cascade": True}]}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert _list_answered(body) == [None]
    assert _list_removed(body) == [
        "buses/b",
        "generators/g",
        "lines/ln",
        "links/l",
        "loads/d",
    ]
    assert network.read_version(body["version_id"])["title"] == "edit 1 component"


def test_a_batch_cascade_removes_what_the_item_cascade_removes(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    by_item = _create_network(client, aliases, None)
    by_batch = _create_network(client, aliases, None, "twin")
    for created in (by_item, by_batch):
        created.apply(_BUS_B_AND_ITS_REFERRERS)
    item = client.delete(f"{by_item.path}/components/buses/b", params={"cascade": "true"})
    assert item.status_code == httpx.codes.OK, item.text

    # Act
    response = by_batch.send(
        {"operations": [{"op": "delete", "type": "buses", "name": "b", "cascade": True}]}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert _list_removed(response.json()) == _list_removed(item.json())


def test_every_delete_is_listed_in_removed_in_operation_order_each_cascade_after_its_target(
    network: _Network,
) -> None:
    # Arrange
    network.apply([*_BUS_B_AND_ITS_REFERRERS, {"op": "create", "type": "carriers", "name": "wind"}])

    # Act
    response = network.send(
        {
            "operations": [
                {"op": "delete", "type": "carriers", "name": "wind"},
                {"op": "delete", "type": "buses", "name": "b", "cascade": True},
                {"op": "delete", "type": "buses", "name": "x"},
            ]
        }
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert _list_answered(body) == [None, None, None]
    assert _list_removed(body) == [
        "carriers/wind",
        "buses/b",
        "generators/g",
        "lines/ln",
        "links/l",
        "loads/d",
        "buses/x",
    ]


def test_a_batch_with_no_delete_removes_nothing(dispatch: _Network) -> None:
    # Act
    response = dispatch.send(
        {
            "operations": [
                {
                    "op": "update",
                    "type": "generators",
                    "name": "gas",
                    "body": {"marginal_cost": 40.0},
                }
            ]
        }
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["removed"] == []


def test_a_cascade_answers_only_what_it_removed_once_an_earlier_operation_moved_a_referrer(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.send(
        {
            "operations": [
                {"op": "create", "type": "buses", "name": "zone_2"},
                {"op": "update", "type": "generators", "name": "gas", "body": {"bus": "zone_2"}},
                {"op": "delete", "type": "buses", "name": "zone_1", "cascade": True},
            ]
        }
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert _list_removed(response.json()) == ["buses/zone_1", "loads/demand"]


def test_a_later_operation_on_a_component_a_cascade_removed_is_located_at_its_name(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.send(
        {
            "operations": [
                {"op": "delete", "type": "buses", "name": "zone_1", "cascade": True},
                {
                    "op": "update",
                    "type": "generators",
                    "name": "gas",
                    "body": {"marginal_cost": 40.0},
                },
            ]
        }
    )

    # Assert
    problem = _assert_problem(response, httpx.codes.NOT_FOUND, "component-not-found")
    assert _list_locations(problem) == ["operations[1].name"]


@pytest.mark.parametrize(
    "operation",
    [
        {"op": "create", "type": "buses", "name": "b", "cascade": True},
        {
            "op": "update",
            "type": "generators",
            "name": "gas",
            "body": {"p_nom": 1.0},
            "cascade": True,
        },
    ],
    ids=["create", "update"],
)
def test_cascade_on_an_operation_that_is_not_a_delete_is_refused(
    dispatch: _Network, operation: dict[str, Any]
) -> None:
    # Act
    response = dispatch.send({"operations": [operation]})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert _list_locations(problem) == ["body.operations.0"]


def test_a_form_answers_each_component_and_the_version_that_holds_them_and_their_series(
    dispatch_over_two: _Network,
) -> None:
    # Act
    response = dispatch_over_two.send_with_series(
        {
            "operations": [
                {
                    "op": "create",
                    "type": "generators",
                    "name": "solar",
                    "body": {"bus": "zone_1", "p_nom": 50.0},
                },
                {"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}},
                {"op": "delete", "type": "generators", "name": "gas"},
            ]
        },
        {
            "generators": {"p_max_pu": {"solar": [0.25, 0.75]}},
            "loads": {"p_set": {"city": [30.0, 20.0]}},
        },
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert _list_answered(body) == ["Generator solar", "Load city", None]
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    assert body["version_id"] == dispatch_over_two.read_version_id()
    assert dispatch_over_two.read_series("generators", "p_max_pu", "solar") == [0.25, 0.75]
    assert dispatch_over_two.read_series("loads", "p_set", "city") == [30.0, 20.0]


@pytest.mark.parametrize(
    ("operation", "series", "named"),
    [
        (
            {"op": "delete", "type": "generators", "name": "gas"},
            {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}},
            "Generator.gas.p_max_pu",
        ),
        (
            {"op": "update", "type": "loads", "name": "demand", "body": {"name": "city"}},
            {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
            "Load.demand.p_set",
        ),
    ],
    ids=["deleted", "renamed away"],
)
def test_a_series_of_a_component_the_batch_leaves_without_that_name_is_refused(
    dispatch_over_two: _Network, operation: dict[str, Any], series: dict[str, Any], named: str
) -> None:
    # Arrange
    before = dispatch_over_two.read_version_id()

    # Act
    response = dispatch_over_two.send_with_series({"operations": [operation]}, series)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-uploaded-series")
    assert _list_locations(problem) == [named]
    assert dispatch_over_two.read_version_id() == before


@pytest.mark.parametrize(
    "series",
    [_SERIES_FOR_DEMAND, {"loads": {"p_set": {"ghost": [10.0, 5.0]}}}],
    ids=["a series it could write", "a series it would refuse"],
)
def test_a_form_with_a_stale_if_match_answers_412(
    dispatch_over_two: _Network, series: dict[str, Any]
) -> None:
    # Arrange
    read = dispatch_over_two.read_version_id()
    dispatch_over_two.apply(
        [{"op": "update", "type": "generators", "name": "gas", "body": {"marginal_cost": 40.0}}]
    )
    current = dispatch_over_two.read_version_id()

    # Act
    response = dispatch_over_two.send_with_series(
        {"operations": [_CREATE_B]}, series, if_match=read
    )

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert dispatch_over_two.read_version_id() == current


def test_a_form_that_changes_nothing_answers_the_current_version(
    dispatch_over_two: _Network,
) -> None:
    # Arrange
    first = dispatch_over_two.send_with_series(
        {
            "operations": [
                {
                    "op": "update",
                    "type": "generators",
                    "name": "gas",
                    "body": {"marginal_cost": 40.0},
                }
            ]
        },
        {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
    )
    assert first.status_code == httpx.codes.OK, first.text
    before = first.json()["version_id"]

    # Act
    response = dispatch_over_two.send_with_series(
        {
            "operations": [
                {
                    "op": "update",
                    "type": "generators",
                    "name": "gas",
                    "body": {"marginal_cost": 40.0},
                }
            ]
        },
        {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == before
    assert dispatch_over_two.read_version_id() == before


def test_a_form_without_a_series_part_is_a_batch_alone(dispatch_over_two: _Network) -> None:
    # Act
    response = dispatch_over_two.send_form(
        [("batch", json.dumps({"operations": [_CREATE_B]}).encode())]
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert _list_answered(body) == ["Bus b"]
    assert body["version_id"] == dispatch_over_two.read_version_id()


def test_parts_sent_as_files_are_read_as_parts_sent_as_fields(dispatch_over_two: _Network) -> None:
    # Act
    response = dispatch_over_two.send_with_series(
        {
            "operations": [
                {"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1"}}
            ]
        },
        {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}},
        as_files=True,
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert dispatch_over_two.read_series("generators", "p_max_pu", "solar") == [0.25, 0.75]


def test_a_batch_part_titles_and_describes_the_version(dispatch_over_two: _Network) -> None:
    # Act
    response = dispatch_over_two.send_with_series(
        {
            "title": "Add solar",
            "description": "With its profile",
            "operations": [
                {"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1"}}
            ],
        },
        {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}},
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = dispatch_over_two.read_version(response.json()["version_id"])
    assert (version["title"], version["description"]) == ("Add solar", "With its profile")


def test_a_refused_operation_in_a_form_is_located_as_the_batch_locates_it(
    dispatch_over_two: _Network,
) -> None:
    # Arrange
    before = dispatch_over_two.read_version_id()

    # Act
    response = dispatch_over_two.send_with_series(
        {
            "operations": [
                _CREATE_B,
                {"op": "update", "type": "buses", "name": "nowhere", "body": {}},
            ]
        },
        _SERIES_FOR_DEMAND,
    )

    # Assert
    problem = _assert_problem(response, httpx.codes.NOT_FOUND, "component-not-found")
    assert _list_locations(problem) == ["operations[1].name"]
    assert problem["detail"].startswith("operations[1]")
    assert dispatch_over_two.read_version_id() == before


def test_a_series_part_that_is_not_a_series_change_is_refused(
    dispatch_over_two: _Network,
) -> None:
    # Arrange
    before = dispatch_over_two.read_version_id()

    # Act
    response = dispatch_over_two.send_with_series({"operations": [_CREATE_B]}, [1.0, 2.0])

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "malformed-series-change")
    assert dispatch_over_two.read_version_id() == before


_ONE_CREATE = json.dumps({"operations": [_CREATE_B]}).encode()


@pytest.mark.parametrize(
    ("parts", "location"),
    [
        ([("note", b"a part the route skips")], "body.batch"),
        (
            [("series", json.dumps(_SERIES_FOR_DEMAND).encode()), ("batch", _ONE_CREATE)],
            "body.series",
        ),
        ([("batch", b"not json")], "body.batch"),
        ([("batch", b'{"operations": []}')], "body.batch.operations"),
        (
            [("batch", json.dumps({"title": " ", "operations": [_CREATE_B]}).encode())],
            "body.batch.title",
        ),
    ],
    ids=[
        "no batch part",
        "series part before the batch part",
        "batch part not JSON",
        "batch part with no operations",
        "batch part with a blank title",
    ],
)
def test_a_form_the_route_cannot_read_is_refused_at_the_part_that_fails(
    dispatch_over_two: _Network, parts: list[tuple[str, bytes]], location: str
) -> None:
    # Arrange
    before = dispatch_over_two.read_version_id()

    # Act
    response = dispatch_over_two.send_form(parts)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert _list_locations(problem) == [location]
    assert dispatch_over_two.read_version_id() == before
