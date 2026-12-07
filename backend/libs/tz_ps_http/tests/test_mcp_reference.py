from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp import Client, MCPError
from mcp.types import TextContent, TextResourceContents
from tz_ps_http.app import build_app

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


def test_the_methods_resource_holds_each_method_with_its_described_options(ask_mcp: Ask) -> None:
    # Act
    methods = _read_json(ask_mcp, "conductor://frameworks/PyPSA/methods")["items"]

    # Assert
    assert methods
    assert all(method["description"] for method in methods)
    assert all(option["description"] for method in methods for option in method["options"])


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
        "build_network_from_csvs": [("files", True), ("project", False)],
        "explain_solve": [("project", True), ("network", True), ("version_id", False)],
        "import_network_file": [("file", True), ("project", True)],
    }


@pytest.mark.parametrize(
    ("prompt", "arguments"),
    [
        ("build_network_from_csvs", {"files": "buses.csv, loads.csv", "project": "GB"}),
        ("explain_solve", {"project": "GB", "network": "zonal", "version_id": "v-7"}),
        ("import_network_file", {"file": "scigrid.nc", "project": "GB"}),
    ],
)
def test_a_prompt_renders_its_arguments_and_links_the_pinned_pypsa_docs(
    ask_mcp: Ask, prompt: str, arguments: dict[str, str]
) -> None:
    # Arrange
    async def render(client: Client) -> str:
        [message] = (await client.get_prompt(prompt, arguments)).messages
        assert isinstance(message.content, TextContent)
        return message.content.text

    # Act
    text = ask_mcp(render)

    # Assert
    assert all(value in text for value in arguments.values())
    assert "https://docs.pypsa.org/v1.4.0/" in text


def test_the_instructions_send_the_client_to_the_component_type_resources(ask_mcp: Ask) -> None:
    # Arrange
    async def read(client: Client) -> str:
        return client.instructions or ""

    # Act
    instructions = ask_mcp(read)

    # Assert
    assert "conductor://frameworks/<framework>/component-types" in instructions
