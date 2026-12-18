from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any

import anyio
import pytest
from fastapi.testclient import TestClient
from mcp import Client, MCPError
from mcp.types import Implementation, TextContent, TextResourceContents
from tz_ps_http.app import build_app
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.mcp import server as mcp_server
from tz_ps_models import CustomConstraint, Framework, FrameworkGuide, ProblemSeverity
from tz_ps_runner import Runner
from tz_ps_testing.paths import REPOSITORY

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_runner
from tz_ps_conductor.release import Release, ReleaseChannel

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


def test_the_expressions_resource_holds_the_grammar_as_the_file_holds_it(ask_mcp: Ask) -> None:
    # Arrange
    grammar = (REPOSITORY / "contracts" / "grammar" / "Expression.g4").read_text("utf-8")

    # Act
    resource = _read_json(ask_mcp, "conductor://frameworks/pypsa/expressions")

    # Assert
    assert resource["grammar"] == grammar


def test_the_expressions_resource_names_every_function(ask_mcp: Ask) -> None:
    # Arrange
    table = json.loads((REPOSITORY / "contracts" / "grammar" / "functions.json").read_text("utf-8"))

    # Act
    resource = _read_json(ask_mcp, "conductor://frameworks/pypsa/expressions")

    # Assert
    assert [function["name"] for function in resource["functions"]] == list(table["functions"])


def test_the_expressions_resource_fits_one_response(
    ask_mcp: Ask, mcp_settings: McpSettings
) -> None:
    # Arrange
    async def read(client: Client) -> str:
        [content] = (
            await client.read_resource("conductor://frameworks/pypsa/expressions")
        ).contents
        assert isinstance(content, TextResourceContents)
        return content.text

    # Act
    text = ask_mcp(read)

    # Assert
    assert len(text.encode()) <= mcp_settings.max_response_bytes


@pytest.mark.parametrize(
    "framework", ["pypsa", pytest.param("calliope", marks=pytest.mark.calliope)]
)
def test_every_constraint_example_passes_the_check(framework: str) -> None:
    # Arrange
    if framework == "calliope":
        import tz_ps_calliope  # noqa: F401
    owner = Project.create("examples")
    empty = Network(name="empty", framework=framework)
    empty.timesteps = [f"2030-01-{day:02d} {hour:02d}:00" for day in (1, 2) for hour in range(24)]
    owner.save_network(empty, title="create network")
    examples = Framework.get(framework).constraint_examples

    # Act
    check = owner.check_constraints(
        "empty",
        [
            CustomConstraint(name=f"example_{index}", expression=expression)
            for index, expression in enumerate(examples)
        ],
    )

    # Assert
    assert examples
    assert [
        (problem.index, problem.message)
        for problem in check.problems
        if problem.severity is ProblemSeverity.ERROR
    ] == []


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
        "import_network_file_prompt": [("file", True), ("framework", True), ("project", True)],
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


def _list_every_note(framework: Framework) -> list[str]:
    return [note for notes in framework.guide.notes.values() for note in notes]


_WORKFLOW_PROMPTS = [
    ("build_network_from_csvs", "building", {"files": "a.csv", "framework": "acme-fw"}),
    ("explain_solve", "solving", {"project": "GB", "network": "zonal"}),
    (
        "import_network_file_prompt",
        "importing",
        {"file": "a.acme", "framework": "acme-fw", "project": "GB"},
    ),
]


@pytest.mark.parametrize(("prompt", "workflow", "arguments"), _WORKFLOW_PROMPTS)
def test_a_prompt_ends_with_the_framework_s_notes_for_its_own_workflow_alone(
    ask_mcp: Ask,
    register_stub_framework: Callable[..., Framework],
    prompt: str,
    workflow: str,
    arguments: dict[str, str],
) -> None:
    # Arrange
    notes = {"building": "Acme builds.", "solving": "Acme solves.", "importing": "Acme imports."}
    register_stub_framework(
        "acme-fw",
        FrameworkGuide(notes={name: (note,) for name, note in notes.items()}),
    )
    _save_empty_network("GB", "zonal", "acme-fw")

    # Act
    text = _render(ask_mcp, prompt, arguments)

    # Assert
    assert all(value in text for value in arguments.values())
    assert text.endswith(notes[workflow])
    assert [note for name, note in notes.items() if note in text] == [notes[workflow]]


def test_the_solve_prompt_adds_the_notes_of_the_version_it_names(
    ask_mcp: Ask, register_stub_framework: Callable[..., Framework]
) -> None:
    # Arrange
    register_stub_framework("acme-fw", FrameworkGuide(notes={"solving": ("Acme solves.",)}))
    register_stub_framework("zeta-fw", FrameworkGuide(notes={"solving": ("Zeta solves.",)}))
    project = Project.create("GB")
    network = Network(name="zonal", framework="acme-fw")
    solved_on_acme = project.save_network(network, title="create network")
    network.framework_name = "zeta-fw"
    project.save_network_version(network, title="move to zeta")

    # Act
    text = _render(
        ask_mcp,
        "explain_solve",
        {"project": "GB", "network": "zonal", "version_id": str(solved_on_acme.version_id)},
    )

    # Assert
    assert text.endswith("Acme solves.")


@pytest.mark.calliope
@pytest.mark.parametrize(
    ("prompt", "arguments"),
    [
        (
            "build_network_from_csvs",
            {"files": "techs.csv", "framework": "Calliope", "project": "GB"},
        ),
        ("explain_solve", {"project": "GB", "network": "national"}),
        (
            "import_network_file_prompt",
            {"file": "model.yaml", "framework": "Calliope", "project": "GB"},
        ),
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
    assert not [note for note in _list_every_note(Framework.get("PyPSA")) if note in text]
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
    assert not [note for note in _list_every_note(Framework.get("PyPSA")) if note in instructions]


@pytest.mark.parametrize("allows_deletes", [False, True])
def test_the_instructions_name_every_tool(mcp_settings: McpSettings, allows_deletes: bool) -> None:
    # Arrange
    settings = replace(mcp_settings, chart_view="<!doctype html>", allows_deletes=allows_deletes)

    async def read() -> tuple[str, list[str]]:
        async with Client(build_mcp_server(settings)) as client:
            tools = (await client.list_tools()).tools
            return client.instructions or "", [tool.name for tool in tools]

    # Act
    instructions, tools = anyio.run(read)

    # Assert
    assert [tool for tool in tools if not re.search(rf"\b{tool}\b", instructions)] == []


def test_the_server_gives_the_version_of_conductor(
    ask_mcp: Ask, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(mcp_server, "get_release", lambda: Release("1.4.2", ReleaseChannel.STABLE))

    async def read(client: Client) -> Implementation | None:
        return client.server_info

    # Act
    server = ask_mcp(read)

    # Assert
    assert server is not None
    assert server.version == "1.4.2"


def test_no_framework_s_guide_names_a_conductor_tool_prompt_or_resource(ask_mcp: Ask) -> None:
    # Arrange
    async def list_names(client: Client) -> set[str]:
        tools = (await client.list_tools()).tools
        prompts = (await client.list_prompts()).prompts
        return {tool.name for tool in tools} | {prompt.name for prompt in prompts}

    surfaces = {*ask_mcp(list_names), "Conductor", "conductor://", "Show advanced types"}

    # Act
    named = [
        (framework_name, note, surface)
        for framework_name in Framework.list_framework_names()
        for note in _list_every_note(Framework.get(framework_name))
        for surface in surfaces
        if surface in note
    ]

    # Assert
    assert named == []


def test_every_resource_the_instructions_and_a_prompt_name_is_served(ask_mcp: Ask) -> None:
    # Arrange
    async def read(client: Client) -> tuple[str, list[str]]:
        templates = (await client.list_resource_templates()).resource_templates
        return client.instructions or "", [template.uri_template for template in templates]

    instructions, templates = ask_mcp(read)
    prompt = _render(ask_mcp, "build_network_from_csvs", {"files": "a.csv", "framework": "PyPSA"})
    served = [
        re.compile(re.sub(r"\\\{\w+\\\}", "[^/]+", re.escape(template)) + "$")
        for template in templates
    ]

    # Act
    named = {
        uri.rstrip(".,;:")
        for text in (instructions, prompt)
        for uri in re.findall(r"conductor://[^\s]+", text)
    }

    # Assert
    assert named
    assert [uri for uri in named if not any(pattern.match(uri) for pattern in served)] == []


def _slice_between(text: str, start: str, end: str) -> str:
    """What follows the first ``start`` up to the next ``end``, so a phrase that another
    paragraph holds cannot satisfy a check on this one."""
    after = text.split(start, 1)[1]
    return after.split(end, 1)[0]


_SERIES_GUIDANCE = (
    "with a script when you can run one",
    "the user's own file as it stands",
    "send values inline",
    "only where the values truly repeat",
)


def test_the_instructions_send_a_client_to_series_files_and_patterns(ask_mcp: Ask) -> None:
    # Arrange
    async def read(client: Client) -> str:
        return client.instructions or ""

    # Act
    instructions = " ".join(ask_mcp(read).split())

    # Assert
    paragraph = _slice_between(
        instructions, "write_series reads series from files", "A file to import"
    )
    for phrase in _SERIES_GUIDANCE:
        assert phrase in paragraph
    assert "otherwise a pattern" not in instructions


def test_the_build_prompt_sends_a_client_to_series_files_and_patterns(ask_mcp: Ask) -> None:
    # Arrange
    arguments = {"files": "a.csv", "framework": "PyPSA"}

    # Act
    prompt = " ".join(_render(ask_mcp, "build_network_from_csvs", arguments).split())

    # Assert
    step = _slice_between(prompt, "write_series", "5. list_components")
    assert "one wide CSV or Parquet file" in step
    assert "pass it in files" in step
    for phrase in _SERIES_GUIDANCE:
        assert phrase in step
    assert "otherwise a pattern" not in prompt


def test_the_instructions_send_a_client_to_component_files(ask_mcp: Ask) -> None:
    # Arrange
    async def read(client: Client) -> str:
        return client.instructions or ""

    # Act
    instructions = " ".join(ask_mcp(read).split())

    # Assert
    paragraph = _slice_between(
        instructions, "add_components reads components from files", "write_series reads series"
    )
    assert "a CSV file for each type" in paragraph
    assert "with a script when you can run one" in paragraph
    assert "the user's own file as it stands" in paragraph
    assert "send components inline" in paragraph


def test_the_build_prompt_sends_a_client_to_component_files(ask_mcp: Ask) -> None:
    # Arrange
    arguments = {"files": "a.csv", "framework": "PyPSA"}

    # Act
    prompt = " ".join(_render(ask_mcp, "build_network_from_csvs", arguments).split())

    # Assert
    step = _slice_between(prompt, "add_components", "write_series")
    assert "a CSV file in the import folder" in step
    assert "pass it in files" in step
    assert "with a script when you can run one" in step
    assert "the user's own file as it stands" in step
    assert "send components inline" in step
