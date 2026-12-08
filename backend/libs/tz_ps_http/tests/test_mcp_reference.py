from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp import Client, MCPError
from mcp.types import TextContent, TextResourceContents
from tz_ps_http.app import build_app
from tz_ps_models import Framework, FrameworkGuide
from tz_ps_runner import Runner

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_runner

Ask = Callable[[Callable[[Client], Awaitable[Any]]], Any]


def _read_json(ask_mcp: Ask, uri: str) -> Any:
    async def read(client: Client) -> Any:
        [content] = (await client.read_resource(uri)).contents
        assert isinstance(content, TextResourceContents)
        return json.loads(content.text)

    return ask_mcp(read)


@pytest.mark.parametrize("spelling", ["generators", "Generator"])
def test_a_component_type_resource_is_the_described_component_type_route(
    ask_mcp: Ask, spelling: str
) -> None:
    # Arrange
    route = TestClient(build_app()).get(
        "/api/frameworks/pypsa/component-types/generators", params={"descriptions": "true"}
    )

    # Act
    resource = _read_json(ask_mcp, f"conductor://frameworks/PyPSA/component-types/{spelling}")

    # Assert
    assert route.status_code == 200
    assert resource == route.json()


@pytest.mark.parametrize(
    ("resource", "route"),
    [
        ("component-types", "component-types?descriptions=true"),
        ("component-types/lines/standard-types", "component-types/lines/standard-types"),
        ("constraint-vocabulary", "constraint-vocabulary"),
    ],
)
def test_a_framework_resource_is_its_route(ask_mcp: Ask, resource: str, route: str) -> None:
    # Arrange
    expected = TestClient(build_app()).get(f"/api/frameworks/pypsa/{route}").json()

    # Act
    read = _read_json(ask_mcp, f"conductor://frameworks/PyPSA/{resource}")

    # Assert
    assert read == expected


def test_the_methods_resource_is_the_described_methods_route(
    ask_mcp: Ask, make_client: Callable[[Runner], TestClient]
) -> None:
    # Arrange
    route = make_client(get_runner()).get(
        "/api/frameworks/pypsa/methods", params={"descriptions": "true"}
    )

    # Act
    read = _read_json(ask_mcp, "conductor://frameworks/PyPSA/methods")

    # Assert
    assert route.status_code == 200
    assert read == route.json()


def test_the_guide_resource_is_the_framework_s_own_guide(ask_mcp: Ask) -> None:
    # Act
    guide = _read_json(ask_mcp, "conductor://frameworks/PyPSA/guide")

    # Assert
    assert guide == Framework.get("PyPSA").guide.model_dump(mode="json")
    assert guide["docs_url"] == "https://docs.pypsa.org/v1.4.0/"


@pytest.mark.parametrize(
    ("uri", "named"),
    [
        ("conductor://frameworks/Nonesuch/component-types", "framework 'Nonesuch'"),
        ("conductor://frameworks/PyPSA/component-types/Nonesuch", "component type 'Nonesuch'"),
    ],
)
def test_a_resource_of_an_unknown_framework_or_type_is_refused_naming_it(
    ask_mcp: Ask, uri: str, named: str
) -> None:
    # Arrange
    async def read(client: Client) -> str:
        try:
            await client.read_resource(uri)
        except MCPError as refused:
            return refused.error.message
        return "read"

    # Act
    message = ask_mcp(read)

    # Assert
    assert named in message


def test_the_prompts_are_listed_with_their_arguments(ask_mcp: Ask) -> None:
    # Arrange
    async def list_prompts(client: Client) -> dict[str, list[tuple[str, bool]]]:
        return {
            prompt.name: [
                (argument.name, bool(argument.required)) for argument in prompt.arguments or []
            ]
            for prompt in (await client.list_prompts()).prompts
        }

    # Act
    listed = ask_mcp(list_prompts)

    # Assert
    assert listed == {
        "build_network_from_csvs": [("files", True), ("framework", True), ("project", False)],
        "explain_solve": [("project", True), ("network", True), ("version_id", False)],
        "import_network_file": [("file", True), ("framework", True), ("project", True)],
    }


def _render(ask_mcp: Ask, prompt: str, arguments: dict[str, str]) -> str:
    async def render(client: Client) -> str:
        [message] = (await client.get_prompt(prompt, arguments)).messages
        assert isinstance(message.content, TextContent)
        return message.content.text

    return str(ask_mcp(render))


def _save_empty_network(project: str, network: str, framework: str) -> None:
    Project.create(project).save_network(
        Network(name=network, framework=framework), title="create network"
    )


@pytest.mark.parametrize(
    ("prompt", "arguments"),
    [
        (
            "build_network_from_csvs",
            {"files": "buses.csv, loads.csv", "framework": "PyPSA", "project": "GB"},
        ),
        ("explain_solve", {"project": "GB", "network": "zonal", "version_id": "v-7"}),
        ("import_network_file", {"file": "scigrid.nc", "framework": "PyPSA", "project": "GB"}),
    ],
)
def test_a_prompt_about_a_pypsa_network_links_the_pinned_pypsa_docs(
    ask_mcp: Ask, prompt: str, arguments: dict[str, str]
) -> None:
    # Arrange
    _save_empty_network("GB", "zonal", "PyPSA")

    # Act
    text = _render(ask_mcp, prompt, arguments)

    # Assert
    assert all(value in text for value in arguments.values())
    assert "https://docs.pypsa.org/v1.4.0/" in text


@pytest.mark.calliope
@pytest.mark.parametrize(
    ("prompt", "arguments"),
    [
        (
            "build_network_from_csvs",
            {"files": "techs.csv", "framework": "Calliope", "project": "GB"},
        ),
        ("explain_solve", {"project": "GB", "network": "national"}),
        ("import_network_file", {"file": "model.yaml", "framework": "Calliope", "project": "GB"}),
    ],
)
def test_a_prompt_about_a_network_on_another_framework_holds_nothing_of_pypsa(
    ask_mcp: Ask, prompt: str, arguments: dict[str, str]
) -> None:
    # Arrange
    _save_empty_network("GB", "national", "Calliope")

    # Act
    text = _render(ask_mcp, prompt, arguments)

    # Assert
    assert all(value in text for value in arguments.values())
    assert "pypsa" not in text.casefold()


@pytest.mark.parametrize(
    ("prompt", "arguments", "named"),
    [
        (
            "build_network_from_csvs",
            {"files": "buses.csv", "framework": "Nonesuch"},
            "framework 'Nonesuch'",
        ),
        ("explain_solve", {"project": "Nowhere", "network": "zonal"}, "Nowhere"),
    ],
)
def test_a_prompt_about_an_unknown_framework_or_network_is_refused_naming_it(
    ask_mcp: Ask, prompt: str, arguments: dict[str, str], named: str
) -> None:
    # Arrange
    async def render(client: Client) -> str:
        try:
            await client.get_prompt(prompt, arguments)
        except MCPError as refused:
            return refused.error.message
        return "rendered"

    # Act
    message = ask_mcp(render)

    # Assert
    assert named in message


@pytest.mark.parametrize(
    ("prompt", "arguments", "note"),
    [
        ("build_network_from_csvs", {"files": "a.csv", "framework": "acme-fw"}, "Acme builds."),
        (
            "import_network_file",
            {"file": "a.acme", "framework": "acme-fw", "project": "GB"},
            "Acme imports.",
        ),
    ],
)
def test_a_framework_package_adds_its_own_notes_to_a_prompt(
    ask_mcp: Ask,
    register_stub_framework: Callable[..., Framework],
    prompt: str,
    arguments: dict[str, str],
    note: str,
) -> None:
    # Arrange
    register_stub_framework(
        "acme-fw", FrameworkGuide(building=("Acme builds.",), importing=("Acme imports.",))
    )

    # Act
    text = _render(ask_mcp, prompt, arguments)

    # Assert
    assert text.endswith(note)


def test_the_instructions_send_the_client_to_the_resources_and_hold_no_framework_s_notes(
    ask_mcp: Ask,
) -> None:
    # Arrange
    async def read(client: Client) -> str:
        return client.instructions or ""

    # Act
    instructions = ask_mcp(read)

    # Assert
    assert "conductor://frameworks/<framework>/component-types" in instructions
    assert "conductor://frameworks/<framework>/guide" in instructions
    guide = Framework.get("PyPSA").guide
    assert not [
        note
        for note in (*guide.editing, *guide.building, *guide.solving, *guide.importing)
        if note in instructions
    ]
