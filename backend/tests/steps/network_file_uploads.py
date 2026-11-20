"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_http.routes import get_import_executor_dependency

from tests.steps.api_client import (
    build_client,
    create_project,
    get,
    network_url,
    networks_url,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.support.network_files import FIXTURES, read_upload
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Network
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    get_import_executor,
    get_import_staging_space,
)

NETCDF_MEDIA_TYPE = "application/x-netcdf"
PYPSA_NETCDF = "pypsa-netcdf"
FRAMEWORK_BY_FORMAT = {PYPSA_NETCDF: "PyPSA", "calliope-netcdf": "Calliope"}
_TERMINAL_IMPORT_STATUSES = ("succeeded", "failed", "cancelled")


@dataclass
class HeldImports:
    """Stands in for the app's import executor and dispatches nothing until a step
    hands the held ids to the real one."""

    import_ids: list[str] = field(default_factory=list)

    def submit_import(self, import_id: str) -> None:
        self.import_ids.append(import_id)

    def cancel_import(self, import_id: str) -> None:
        return None


@pytest.fixture
def held_imports() -> Iterator[HeldImports]:
    yield HeldImports()


def _imports_url(project: str) -> str:
    return f"/api/projects/{project}/networks:import"


def _upload(
    context: LifecycleContext,
    project: str,
    network: str,
    file_format: str,
    file_name: str,
    body: bytes,
    title: str | None = None,
) -> None:
    params = {"name": network, "format": file_format}
    if title is not None:
        params["title"] = title
    response: Response = _client(context).post(
        _imports_url(project),
        params=params,
        files={"file": (file_name, body, NETCDF_MEDIA_TYPE)},
    )
    context.response = response


def _expect_what_the_file_holds(file_name: str) -> tuple[dict[str, int], list[str]]:
    network = Network.load_network_file("pypsa", FIXTURES / file_name)
    spellings = ComponentTypeSpellings.find_for_framework("pypsa")
    assert spellings is not None
    counts = spellings.count_by_url_token(
        Counter(component.component_type for component in network.components)
    )
    return counts, list(network.timesteps)


def _assert_holds_what_the_file_holds(network: Any, file_name: str) -> None:
    counts, timesteps = _expect_what_the_file_holds(file_name)
    assert counts and timesteps, (counts, timesteps)
    assert (network["component_counts"], network["timesteps"]) == (counts, timesteps), network


def _list_staged_files() -> list[Path]:
    directory = get_import_staging_space().directory
    return sorted(directory.iterdir()) if directory.exists() else []


def _start_holding_imports(context: LifecycleContext, held: HeldImports) -> None:
    overrides = {get_import_executor_dependency: lambda: held}
    _start(context, build_client(context.stack, overrides))


@given("a running API whose imports wait to be run")
def _(lifecycle_context: LifecycleContext, held_imports: HeldImports) -> None:
    _start_holding_imports(lifecycle_context, held_imports)


@given(parsers.parse('project "{project}" exists for uploads'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    assert create_project(_client(lifecycle_context), project).status_code == 201


@when(
    parsers.parse(
        '"{file_name}" is uploaded to project "{project}" as network "{network}" in format '
        '"{file_format}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    file_name: str,
    project: str,
    network: str,
    file_format: str,
) -> None:
    _upload(lifecycle_context, project, network, file_format, file_name, read_upload(file_name))


@when("the waiting imports are run")
def _(held_imports: HeldImports) -> None:
    assert held_imports.import_ids, "no import is waiting"
    for import_id in held_imports.import_ids:
        get_import_executor().submit_import(import_id)


@when("the import is polled until it ends")
def _(lifecycle_context: LifecycleContext) -> None:
    location = f"/api/imports/{_body(lifecycle_context)['id']}"
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        lifecycle_context.response = get(_client(lifecycle_context), location)
        if _body(lifecycle_context)["status"] in _TERMINAL_IMPORT_STATUSES:
            return
        time.sleep(0.02)
    raise AssertionError(f"the import never ended: {_body(lifecycle_context)}")


@then("the Location header points at the import")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    assert location == f"/api/imports/{_body(lifecycle_context)['id']}"


@then(
    parsers.re(
        r'the import reads "(?P<status>[^"]+)" for network "(?P<network>[^"]+)" of '
        r'"(?P<project>[^"]+)" from file "(?P<file_name>[^"]+)"'
        r'(?: in format "(?P<file_format>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    status: str,
    network: str,
    project: str,
    file_name: str,
    file_format: str | None,
) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["project"], body["name"], body["file_name"]) == (
        status,
        project,
        network,
        file_name,
    ), body
    file_format = file_format or PYPSA_NETCDF
    assert (body["format"], body["framework"]) == (
        file_format,
        FRAMEWORK_BY_FORMAT[file_format],
    ), body
    assert body["submitted_at"], body


@then("no file is staged")
def _() -> None:
    # An import records its outcome before it discards its file, so a poll can see both.
    wait_until(lambda: _list_staged_files() == [], "the staged file to be discarded")


@then(
    parsers.parse('network "{network}" of "{project}" reads back holding what "{file_name}" holds')
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, file_name: str) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    _assert_holds_what_the_file_holds(response.json(), file_name)


@then(parsers.parse('project "{project}" holds no network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    listed = get(_client(lifecycle_context), networks_url(project)).json()["items"]
    assert network not in [entry["name"] for entry in listed], listed


def _read_constraints(lifecycle_context: LifecycleContext, network: str, project: str) -> list[Any]:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    return list(response.json().get("constraints") or [])


@then(parsers.parse('network "{network}" of "{project}" holds the constraints "{names}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, names: str) -> None:
    held = _read_constraints(lifecycle_context, network, project)
    assert [constraint["name"] for constraint in held] == names.split(", "), held


@then(
    parsers.parse(
        'constraint "{name}" of network "{network}" of "{project}" reads "{expression}" '
        'described as "{description}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    network: str,
    project: str,
    expression: str,
    description: str,
) -> None:
    held = {c["name"]: c for c in _read_constraints(lifecycle_context, network, project)}
    assert (held[name]["expression"], held[name]["description"]) == (expression, description), held
