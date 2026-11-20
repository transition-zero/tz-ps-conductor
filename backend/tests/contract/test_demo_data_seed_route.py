from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient
from tz_ps_demo_data import build_demo_project

from tests.support.api_client import build_client, build_config, get, networks_url
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.project import Project
from tz_ps_conductor.seed import SEED_ENV_VAR

_DEMO = "Demo"
_DEMO_NETWORKS = ["dispatch", "short-of-supply"]


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


def _set_seed_variable(monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    monkeypatch.setenv(SEED_ENV_VAR, value)
    clear_dependencies()


def _set_seed_config(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], is_on: bool
) -> None:
    # The suite's autouse fixture sets the variable; removing it lets the field alone decide.
    monkeypatch.delenv(SEED_ENV_VAR, raising=False)
    config = build_config(default_storage, {"seed": {"demo_data": is_on}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()


def _list_project_names(client: TestClient) -> list[str]:
    response = get(client, "/api/projects")
    assert response.status_code == 200, response.text
    return [item["name"] for item in response.json()["items"]]


def _list_network_names(client: TestClient, project: str) -> list[str]:
    # Sorted: two networks written in the same second tie, as a created_at is to the second.
    listed = get(client, networks_url(project)).json()
    return sorted(item["name"] for item in listed["items"])


def test_a_first_start_on_an_empty_storage_root_writes_the_demo_project(
    monkeypatch: pytest.MonkeyPatch, stack: ExitStack
) -> None:
    # Arrange
    _set_seed_variable(monkeypatch, "1")

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == [_DEMO]
    assert _list_network_names(client, _DEMO) == _DEMO_NETWORKS


def test_a_restart_writes_nothing_more(monkeypatch: pytest.MonkeyPatch, stack: ExitStack) -> None:
    # Arrange
    _set_seed_variable(monkeypatch, "1")
    build_client(stack)

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == [_DEMO]
    assert _list_network_names(client, _DEMO) == _DEMO_NETWORKS


def test_a_start_on_a_root_that_holds_a_project_of_the_person_s_own_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, stack: ExitStack
) -> None:
    # Arrange
    _set_seed_variable(monkeypatch, "1")
    Project.create("mine")

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == ["mine"]


def test_a_start_after_a_kill_cut_the_first_seed_short_adds_the_networks_it_lacks(
    monkeypatch: pytest.MonkeyPatch, stack: ExitStack
) -> None:
    # Arrange
    _set_seed_variable(monkeypatch, "1")
    demo = build_demo_project()
    project = Project.create(demo.name, demo.description)
    project.save_network(demo.networks[0], title=f"Seed the {demo.networks[0].name} network")

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == [_DEMO]
    assert _list_network_names(client, _DEMO) == _DEMO_NETWORKS


def test_a_person_who_deletes_every_project_keeps_an_empty_app(
    monkeypatch: pytest.MonkeyPatch, stack: ExitStack
) -> None:
    # Arrange
    _set_seed_variable(monkeypatch, "1")
    first = build_client(stack)
    for held in Project.list_projects():
        held.delete(cascade=True)
    assert _list_project_names(first) == []

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == []


@pytest.mark.parametrize(
    ("is_configured_on", "variable", "expected"),
    [
        (False, None, []),
        (True, "0", []),
        (False, "1", [_DEMO]),
    ],
    ids=["config-off", "variable-off-over-config-on", "variable-on-over-config-off"],
)
def test_the_config_and_the_environment_variable_decide_whether_the_seed_runs(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    stack: ExitStack,
    is_configured_on: bool,
    variable: str | None,
    expected: list[str],
) -> None:
    # Arrange
    _set_seed_config(monkeypatch, default_storage, is_configured_on)
    if variable is not None:
        _set_seed_variable(monkeypatch, variable)

    # Act
    client = build_client(stack)

    # Assert
    assert _list_project_names(client) == expected
