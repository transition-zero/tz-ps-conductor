import re
from typing import Any

import httpx
import pytest
import yaml
from jsonschema import Draft202012Validator
from tz_ps_models import Framework
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.support.alias import Aliases
from tz_ps_conductor.dependencies import discover_frameworks

_PROBLEM_JSON = "application/problem+json"
_CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"
_PYPSA = "/frameworks/pypsa"
# The revision PyPSA 1.3.0's description had, which cannot be computed once 1.4.0 is
# installed.
_PYPSA_1_3_0_REVISION = "sha256:bf6c9665191ae3d82be983326ec1a4d584dfb7233097158fb10b775628a92260"
_DESCRIBED_READS = (
    f"{_PYPSA}/component-types",
    f"{_PYPSA}/component-types/generators",
    f"{_PYPSA}/solve-options",
)


@pytest.fixture(autouse=True)
def _discovered() -> None:
    # The server discovers its frameworks; this process turns discovery off, so the
    # library the tests compare with would hold none.
    discover_frameworks()


def _assert_problem(response: httpx.Response, status: int, slug: str) -> None:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == f"/problems/{slug}"


def _read(client: httpx.Client, path: str, **arguments: Any) -> httpx.Response:
    response = client.get(path, **arguments)
    assert response.status_code == httpx.codes.OK, response.text
    return response


def _revalidate(client: httpx.Client, path: str, etag: str) -> httpx.Response:
    return client.get(path, headers={"If-None-Match": etag})


def _assert_not_modified(response: httpx.Response, etag: str) -> None:
    assert response.status_code == httpx.codes.NOT_MODIFIED, response.text
    assert response.content == b""
    assert response.headers["etag"] == etag
    assert response.headers["cache-control"] == "no-cache"


def _iterate_objects(value: Any) -> Any:
    if isinstance(value, dict):
        yield value
        for held in value.values():
            yield from _iterate_objects(held)
    elif isinstance(value, list):
        for held in value:
            yield from _iterate_objects(held)


def test_every_listed_framework_carries_a_sha256_revision_and_a_count_of_its_types(
    client: httpx.Client,
) -> None:
    # Act
    items = _read(client, "/frameworks").json()["items"]

    # Assert
    assert items
    for item in items:
        assert re.fullmatch(r"sha256:[0-9a-f]{64}", item["revision"]), item
        assert item["component_type_count"] == len(Framework.get(item["name"]).component_types)


def test_the_framework_revision_is_not_the_one_pypsa_1_3_0_gave(client: httpx.Client) -> None:
    # Act
    body = _read(client, _PYPSA).json()

    # Assert
    assert body["revision"] != _PYPSA_1_3_0_REVISION


@pytest.mark.parametrize(
    "path",
    [
        "/frameworks/genx",
        "/frameworks/genx/component-types",
        "/frameworks/genx/component-types/generators",
        "/frameworks/genx/component-types/line_types/standard-types",
        "/frameworks/genx/measures",
        "/frameworks/genx/methods",
    ],
)
def test_a_read_of_a_framework_this_deployment_lacks_is_not_found(
    client: httpx.Client, path: str
) -> None:
    # Act
    response = client.get(path)

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "framework-not-found")


@pytest.mark.parametrize(
    "path",
    [
        f"{_PYPSA}/component-types/widgets",
        f"{_PYPSA}/component-types/Generator",
        f"{_PYPSA}/component-types/widgets/standard-types",
    ],
)
def test_a_read_of_a_component_type_the_framework_does_not_declare_is_not_found(
    client: httpx.Client, path: str
) -> None:
    # Act
    response = client.get(path)

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-type-not-found")


def test_the_old_component_type_catalogue_is_gone(client: httpx.Client) -> None:
    # Act
    response = client.get("/component-types")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "not-found")


def test_a_framework_is_served_with_its_revision_as_the_etag_to_be_revalidated(
    client: httpx.Client,
) -> None:
    # Act
    response = _read(client, _PYPSA)

    # Assert
    assert response.headers["etag"] == f'"{response.json()["revision"]}"'
    assert response.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("form", ["strong", "weak"])
def test_a_framework_revalidated_with_the_etag_it_was_served_answers_304(
    client: httpx.Client, form: str
) -> None:
    # Arrange
    etag = _read(client, _PYPSA).headers["etag"]

    # Act
    response = _revalidate(client, _PYPSA, etag if form == "strong" else f"W/{etag}")

    # Assert
    _assert_not_modified(response, etag)


def test_a_framework_revalidated_with_an_etag_it_was_not_served_answers_the_body(
    client: httpx.Client,
) -> None:
    # Act
    response = _revalidate(client, _PYPSA, '"sha256:stale"')

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert (response.json()["name"], response.json()["version"]) == ("PyPSA", "1.4.0")


def test_the_framework_listing_revalidated_with_the_etag_it_was_served_answers_304(
    client: httpx.Client,
) -> None:
    # Arrange
    first = _read(client, "/frameworks")
    assert first.headers["cache-control"] == "no-cache"

    # Act
    response = _revalidate(client, "/frameworks", first.headers["etag"])

    # Assert
    _assert_not_modified(response, first.headers["etag"])


@pytest.mark.parametrize("path", _DESCRIBED_READS)
def test_a_read_leaves_out_every_description_unless_asked_and_moves_its_etag_with_the_asking(
    client: httpx.Client, path: str
) -> None:
    # Act
    plain = _read(client, path)
    described = _read(client, path, params={"descriptions": "true"})

    # Assert
    assert [held for held in _iterate_objects(plain.json()) if "description" in held] == []
    body = described.json()
    held = body["items"] if "items" in body else [body, *body["fields"]]
    assert len(held) > 1
    assert all(isinstance(item.get("description"), str) for item in held), held
    assert any(item["description"] for item in held), held
    assert described.headers["etag"] != plain.headers["etag"]


def test_the_methods_leave_out_every_description_unless_asked_and_move_their_etag(
    client: httpx.Client,
) -> None:
    # Act
    plain = _read(client, f"{_PYPSA}/methods")
    described = _read(client, f"{_PYPSA}/methods", params={"descriptions": "true"})

    # Assert
    def list_described(body: dict[str, Any]) -> list[dict[str, Any]]:
        return [held for method in body["items"] for held in (method, *method["options"])]

    assert [held for held in list_described(plain.json()) if "description" in held] == []
    every = list_described(described.json())
    assert len(every) > 1
    assert all(isinstance(held.get("description"), str) and held["description"] for held in every)
    assert described.headers["etag"] != plain.headers["etag"]


def test_the_component_types_are_listed_in_url_token_order_with_spellings_counts_and_display(
    client: httpx.Client,
) -> None:
    # Act
    items = _read(client, f"{_PYPSA}/component-types", params={"descriptions": "true"}).json()[
        "items"
    ]

    # Assert
    framework = Framework.get("pypsa")
    tokens = [item["url_token"] for item in items]
    assert len(tokens) == len(framework.component_types)
    assert tokens == sorted(tokens)
    for item in items:
        declared = framework.get_component_type(item["component_type"])
        assert item == {
            "component_type": declared.name,
            "url_token": declared.url_token,
            "description": declared.description,
            "field_count": len(declared.parameter_types),
            "display": declared.display.model_dump(mode="json"),
        }


def test_a_component_type_is_described_with_the_facts_its_parameter_types_hold(
    client: httpx.Client,
) -> None:
    # Act
    body = _read(
        client, f"{_PYPSA}/component-types/generators", params={"descriptions": "true"}
    ).json()

    # Assert
    declared = Framework.get("pypsa").get_component_type("Generator")
    assert (body["component_type"], body["url_token"]) == ("Generator", "generators")
    assert body["description"] == declared.description
    assert body["fields"] == [
        {
            "name": held.name,
            "display_name": held.display_name,
            "description": held.description,
            "value_type": held.value_type.value,
            "unit": held.unit,
            "default": held.default,
            "required": held.required,
            "series_support": held.series_support.value,
            "is_output": held.is_output_field,
            "kind": held.kind.value,
            "curve": None if held.curve is None else held.curve.model_dump(),
            "references": None
            if held.references is None
            else held.references.model_dump(mode="json"),
            "default_rank": held.default_rank,
            "group": None if held.group is None else held.group.value,
            "paired_input": held.paired_input,
        }
        for held in declared.parameter_types
    ]


@pytest.mark.parametrize(
    ("url_token", "display"),
    [
        ("buses", {"glyph": "node", "rank": 10, "visibility": "always"}),
        ("stores", {"glyph": "store", "rank": 80, "visibility": "when_present"}),
        ("line_types", {"glyph": "standard_type", "rank": 140, "visibility": "on_expand"}),
    ],
)
def test_a_component_type_is_listed_and_read_with_how_a_client_draws_and_lists_it(
    client: httpx.Client, url_token: str, display: dict[str, Any]
) -> None:
    # Act
    items = _read(client, f"{_PYPSA}/component-types").json()["items"]
    body = _read(client, f"{_PYPSA}/component-types/{url_token}").json()

    # Assert
    listed = next(item for item in items if item["url_token"] == url_token)
    assert (listed["display"], body["display"]) == (display, display)


@pytest.mark.parametrize(
    ("url_token", "component_type"), [("links", "Link"), ("processes", "Process")]
)
def test_a_multi_port_type_lists_the_port_families_its_framework_declares(
    client: httpx.Client, url_token: str, component_type: str
) -> None:
    # Act
    body = _read(client, f"{_PYPSA}/component-types/{url_token}").json()

    # Assert
    declared = Framework.get("pypsa").get_component_type(component_type).port_families
    assert declared
    assert body["port_families"] == [family.model_dump(mode="json") for family in declared]


def test_the_standard_types_are_served_with_the_framework_revision_as_the_etag(
    client: httpx.Client,
) -> None:
    # Arrange
    path = f"{_PYPSA}/component-types/line_types/standard-types"

    # Act
    first = _read(client, path)
    again = _revalidate(client, path, first.headers["etag"])

    # Assert
    assert first.headers["etag"] == f'"{Framework.get("pypsa").revision}"'
    assert first.headers["cache-control"] == "no-cache"
    _assert_not_modified(again, first.headers["etag"])


@pytest.mark.parametrize(
    "path", [f"{_PYPSA}/component-types", f"{_PYPSA}/component-types/generators"]
)
def test_a_type_read_is_revalidated_by_its_served_etag_and_not_by_the_framework_revision(
    client: httpx.Client, path: str
) -> None:
    # Arrange
    revision = f'"{Framework.get("pypsa").revision}"'
    first = _read(client, path)

    # Act
    again = _revalidate(client, path, first.headers["etag"])
    by_revision = _revalidate(client, path, revision)

    # Assert
    assert first.headers["etag"] != revision
    assert first.headers["cache-control"] == "no-cache"
    _assert_not_modified(again, first.headers["etag"])
    assert by_revision.status_code == httpx.codes.OK, by_revision.text


@pytest.mark.parametrize("path", [f"{_PYPSA}/measures", f"{_PYPSA}/methods"])
def test_a_framework_listing_is_revalidated_before_reuse_and_answers_304_while_current(
    client: httpx.Client, path: str
) -> None:
    # Arrange
    first = _read(client, path)

    # Act
    again = _revalidate(client, path, first.headers["etag"])

    # Assert
    assert first.headers["cache-control"] == "no-cache"
    _assert_not_modified(again, first.headers["etag"])


def test_the_default_method_offers_the_solve_options_this_deployment_can_honour(
    client: httpx.Client,
) -> None:
    # Act
    options = _read(client, f"{_PYPSA}/solve-options").json()["items"]
    methods = _read(client, f"{_PYPSA}/methods").json()["items"]

    # Assert
    (optimize,) = [method for method in methods if method["name"] == "optimize"]
    assert optimize["options"] == options


def test_a_calliope_component_with_a_bracketed_attribute_conforms_to_the_contract(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    contract = yaml.safe_load(_CONTRACT.read_text(encoding="utf-8"))
    project = aliases.alias("frameworks")
    attribute = "cost_flow_cap[costs=monetary]"
    created = client.post("/projects", json={"name": project})
    assert created.status_code == httpx.codes.CREATED, created.text
    network = f"/projects/{project}/networks/baseline"
    created = client.post(
        f"/projects/{project}/networks", json={"name": "baseline", "framework": "calliope"}
    )
    assert created.status_code == httpx.codes.CREATED, created.text
    body = {"component_type": "Tech", "name": "ccgt", "base_tech": "supply", attribute: 750.0}
    written = client.post(f"{network}/components/techs", json=body)
    assert written.status_code == httpx.codes.CREATED, written.text

    # Act
    component = _read(client, f"{network}/components/techs").json()
    description = _read(client, "/frameworks/calliope/component-types/techs").json()

    # Assert
    assert "pattern" in contract["components"]["schemas"]["PortFamily"]["required"]
    (held,) = [item for item in component["items"] if item["name"] == "ccgt"]
    assert held[attribute] == 750.0, held
    for schema, checked in (
        ("ComponentPage", component),
        ("ComponentTypeDescription", description),
    ):
        rooted = {"$ref": f"#/components/schemas/{schema}", "components": contract["components"]}
        Draft202012Validator(rooted).validate(checked)


def test_the_calliope_component_types_are_listed_in_url_token_order_with_their_tokens(
    client: httpx.Client,
) -> None:
    # Act
    items = _read(client, "/frameworks/calliope/component-types").json()["items"]

    # Assert
    assert [(item["component_type"], item["url_token"]) for item in items] == [
        ("Global", "globals"),
        ("Node", "nodes"),
        ("TechNode", "tech_nodes"),
        ("Tech", "techs"),
    ]


def test_the_calliope_nodes_techs_and_tech_nodes_are_always_listed_and_its_globals_on_expand(
    client: httpx.Client,
) -> None:
    # Act
    items = _read(client, "/frameworks/calliope/component-types").json()["items"]

    # Assert
    assert {item["url_token"]: item["display"] for item in items} == {
        "nodes": {"glyph": "node", "rank": 10, "visibility": "always"},
        "techs": {"glyph": "technology", "rank": 20, "visibility": "always"},
        "tech_nodes": {"glyph": "technology", "rank": 30, "visibility": "always"},
        "globals": {"glyph": "constraint", "rank": 40, "visibility": "on_expand"},
    }
