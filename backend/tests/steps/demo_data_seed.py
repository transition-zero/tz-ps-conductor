from __future__ import annotations

import json

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_demo_data import build_demo_project

from tests.steps.api_lifecycle import LifecycleContext, _client, _start
from tests.support.api_client import build_client, build_config, get, networks_url
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.project import Project
from tz_ps_conductor.seed import SEED_ENV_VAR


@given(parsers.parse('the config sets "seed.demo_data" to {value}'))
def _(monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], value: str) -> None:
    """Removes the variable the suite's autouse fixture sets, so the field alone decides.
    A scenario that wants the variable too sets it in a later step."""
    monkeypatch.delenv(SEED_ENV_VAR, raising=False)
    config = build_config(default_storage, {"seed": {"demo_data": json.loads(value)}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()


@given(parsers.parse('the storage root already holds the project "{name}"'))
def _(name: str) -> None:
    Project.create(name)


@given("the storage root holds the demo project with only its first network")
def _() -> None:
    """What a kill during the first seed leaves: the project, one network, and no marker."""
    demo = build_demo_project()
    project = Project.create(demo.name, demo.description)
    project.save_network(demo.networks[0], title=f"Seed the {demo.networks[0].name} network")


@given("the server has started on the storage root")
@when("the server starts again")
def _(lifecycle_context: LifecycleContext) -> None:
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given("every project has been deleted")
def _(lifecycle_context: LifecycleContext) -> None:
    for project in Project.list_projects():
        project.delete(cascade=True)
    assert get(_client(lifecycle_context), "/api/projects").json()["total"] == 0


@then(parsers.parse('project "{project}" holds the networks {names}'))
def _(lifecycle_context: LifecycleContext, project: str, names: str) -> None:
    """Sorted: the listing is newest first, and two networks written in the same second
    tie, because a created_at is to the second."""
    expected = sorted(name.strip().strip('"') for name in names.strip('"').split(","))
    listed = get(_client(lifecycle_context), networks_url(project)).json()
    assert sorted(item["name"] for item in listed["items"]) == expected, listed
