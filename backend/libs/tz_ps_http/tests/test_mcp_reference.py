from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp import Client, MCPError
from mcp.types import TextContent, TextResourceContents
from tz_ps_http.app import build_app
from tz_ps_models import Framework, FrameworkGuide, WorkflowRunRequest
from tz_ps_runner import Runner

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_runner, get_workflow_run_store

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


@pytest.mark.parametrize(
    ("resource", "route"),
    [
        ("steps", "workflow-steps"),
        ("variable-types", "workflow-variable-types"),
        ("parameter-types", "workflow-parameter-types"),
    ],
)
def test_a_workflow_catalogue_resource_is_its_route(
    ask_mcp: Ask, resource: str, route: str
) -> None:
    # Arrange
    expected = TestClient(build_app()).get(f"/api/{route}").json()

    # Act
    read = _read_json(ask_mcp, f"conductor://workflows/{resource}")

    # Assert
    assert read == expected


@pytest.mark.usefixtures("registered_frameworks")
def test_each_worked_form_of_the_workflow_guide_passes_the_check(ask_mcp: Ask) -> None:
    # Arrange
    Project.create("Demo")

    async def check_each_form(client: Client) -> list[dict[str, Any]]:
        [content] = (await client.read_resource("conductor://workflows/guide")).contents
        assert isinstance(content, TextResourceContents)
        forms = re.findall(r"```json\n(.*?)\n```", content.text, flags=re.DOTALL)
        checked = [
            await client.call_tool("check_workflow", {"project": "Demo", "form": json.loads(form)})
            for form in forms
        ]
        return [result.structured_content or {} for result in checked]

    # Act
    checked = ask_mcp(check_each_form)

    # Assert
    assert len(checked) == 4
    assert [result["refusal"] for result in checked] == [None, None, None, None]


def test_the_guide_resource_is_the_framework_s_own_guide(ask_mcp: Ask) -> None:
    # Act
    guide = _read_json(ask_mcp, "conductor://frameworks/PyPSA/guide")

    # Assert
    assert guide == Framework.get("PyPSA").guide.model_dump(mode="json")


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
        "build_workflow": [("project", True), ("goal", True)],
        "explain_workflow_run": [("run_id", True)],
    }


@pytest.mark.parametrize(
    ("prompt", "arguments", "given", "tools_named"),
    [
        (
            "build_workflow",
            {"project": "Demo", "goal": "raise gas until the solve is feasible"},
            ["'Demo'", "raise gas until the solve is feasible"],
            {
                "list_workflows",
                "check_workflow",
                "create_workflow",
                "run_workflow",
                "get_workflow_run",
                "read_workflow_step_output",
            },
        ),
        (
            "explain_workflow_run",
            {"run_id": "held-run"},
            ["'held-run'"],
            {
                "get_workflow_run",
                "list_workflow_run_steps",
                "read_workflow_step_output",
                "get_run",
                "get_results_summary",
            },
        ),
    ],
)
def test_a_workflow_prompt_names_what_it_was_given_and_the_tools_it_takes(
    ask_mcp: Ask,
    prompt: str,
    arguments: dict[str, str],
    given: list[str],
    tools_named: set[str],
) -> None:
    # Arrange
    _write_a_workflow_run("held-run")

    async def list_tool_names(client: Client) -> list[str]:
        return [tool.name for tool in (await client.list_tools()).tools]

    listed = ask_mcp(list_tool_names)

    # Act
    text = _render(ask_mcp, prompt, arguments)

    # Assert
    assert [argument for argument in given if argument not in text] == []
    assert {name for name in listed if re.search(rf"\b{name}\b", text)} == tools_named


def test_the_run_explanation_reads_a_failed_solve_only_when_the_step_s_detail_names_it(
    ask_mcp: Ask,
) -> None:
    # Arrange
    _write_a_workflow_run("held-run")

    # Act
    text = _render(ask_mcp, "explain_workflow_run", {"run_id": "held-run"})

    # Assert
    assert (
        "A solve that failed writes no output: when the step's detail in "
        "list_workflow_run_steps names a solve run, get_run reads it; otherwise report the "
        "failure as recorded."
    ) in text


def _render(ask_mcp: Ask, prompt: str, arguments: dict[str, str]) -> str:
    async def render(client: Client) -> str:
        [message] = (await client.get_prompt(prompt, arguments)).messages
        assert isinstance(message.content, TextContent)
        return message.content.text

    return str(ask_mcp(render))


def _write_a_workflow_run(run_id: str) -> None:
    get_workflow_run_store().create(
        run_id,
        WorkflowRunRequest(project="Demo", workflow_name="any", code_hash="0" * 64, values={}),
        executor_id="notebook",
    )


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
        ("explain_workflow_run", {"run_id": "no-such-run"}, "'no-such-run'"),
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
    assert "conductor://workflows/guide" in instructions
    assert not [note for note in _list_every_note(Framework.get("PyPSA")) if note in instructions]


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
    async def read(client: Client) -> tuple[str, list[str], list[str]]:
        templates = (await client.list_resource_templates()).resource_templates
        resources = (await client.list_resources()).resources
        return (
            client.instructions or "",
            [template.uri_template for template in templates],
            [str(resource.uri) for resource in resources],
        )

    instructions, templates, resources = ask_mcp(read)
    _write_a_workflow_run("held-run")
    prompts = [
        _render(ask_mcp, "build_network_from_csvs", {"files": "a.csv", "framework": "PyPSA"}),
        _render(ask_mcp, "build_workflow", {"project": "Demo", "goal": "solve"}),
        _render(ask_mcp, "explain_workflow_run", {"run_id": "held-run"}),
    ]
    served = [
        re.compile(re.sub(r"\\\{\w+\\\}", "[^/]+", re.escape(template)) + "$")
        for template in templates
    ] + [re.compile(re.escape(resource) + "$") for resource in resources]

    # Act
    named = {
        uri.rstrip(".,;:")
        for text in (instructions, *prompts)
        for uri in re.findall(r"conductor://[^\s]+", text)
    }

    # Assert
    assert named
    assert [uri for uri in named if not any(pattern.match(uri) for pattern in served)] == []
