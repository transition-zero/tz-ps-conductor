"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import build_client, create_network, create_project, get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_import_staging_space

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
NETCDF_MEDIA_TYPE = "application/x-netcdf"
GENERATED_FILE = "big.nc"
_LIMIT_IN_REFUSALS = 200_000


def _read_upload(file_name: str) -> bytes:
    if file_name == GENERATED_FILE:
        return b"\0" * (_LIMIT_IN_REFUSALS + 1)
    return (FIXTURES / file_name).read_bytes()


def _imports_url(project: str) -> str:
    return f"/api/projects/{project}/networks:import"


def _upload(
    context: LifecycleContext,
    project: str,
    network: str,
    framework: str,
    file_name: str,
    body: bytes,
) -> None:
    response: Response = _client(context).post(
        _imports_url(project),
        params={"name": network, "framework": framework},
        files={"file": (file_name, body, NETCDF_MEDIA_TYPE)},
    )
    context.response = response


def _list_staged_files() -> list[Path]:
    directory = get_import_staging_space().directory
    return sorted(directory.iterdir()) if directory.exists() else []


@given(parsers.parse("a running API whose imports take at most {limit:d} bytes"))
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch, limit: int) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"http_server": {"max_import_bytes": limit}}))
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(parsers.parse('project "{project}" exists for uploads'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    assert create_project(_client(lifecycle_context), project).status_code == 201


@given(parsers.parse('project "{project}" holds an empty network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    assert create_network(_client(lifecycle_context), project, network).status_code == 201


@given(parsers.parse('framework "{name}" is registered with no file reader'))
def _(register_stub_framework: Callable[[str], object], name: str) -> None:
    register_stub_framework(name)


@when(
    parsers.parse(
        '"{file_name}" is uploaded to project "{project}" as network "{network}" on framework '
        '"{framework}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, file_name: str, project: str, network: str, framework: str
) -> None:
    _upload(lifecycle_context, project, network, framework, file_name, _read_upload(file_name))


@when(
    parsers.parse(
        'a file of {size:d} bytes is uploaded to project "{project}" as network "{network}" on '
        'framework "{framework}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, size: int, project: str, network: str, framework: str
) -> None:
    _upload(lifecycle_context, project, network, framework, "sized.nc", b"\0" * size)


@when(
    parsers.parse(
        'the bytes of "{file_name}" are sent to project "{project}" as network "{network}" '
        "without a form"
    )
)
def _(lifecycle_context: LifecycleContext, file_name: str, project: str, network: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        _imports_url(project),
        params={"name": network, "framework": "pypsa"},
        content=_read_upload(file_name),
        headers={"Content-Type": NETCDF_MEDIA_TYPE},
    )


@when(
    parsers.parse('a form with no file part is sent to project "{project}" as network "{network}"')
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        _imports_url(project),
        params={"name": network, "framework": "pypsa"},
        files={"notes": (None, b"not a file")},
    )


@when("the import is fetched")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    lifecycle_context.response = get(_client(lifecycle_context), location)


@when(parsers.parse('import "{import_id}" is fetched'))
def _(lifecycle_context: LifecycleContext, import_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/imports/{import_id}")


@then("the Location header points at the import")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    assert location == f"/api/imports/{_body(lifecycle_context)['id']}"


@then(
    parsers.parse(
        'the import reads "{status}" for network "{network}" of "{project}" from file "{file_name}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, status: str, network: str, project: str, file_name: str
) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["project"], body["name"], body["file_name"]) == (
        status,
        project,
        network,
        file_name,
    ), body
    assert body["framework"] == "pypsa" and body["submitted_at"], body


@then(parsers.parse('the staged file holds the bytes of "{file_name}"'))
def _(file_name: str) -> None:
    staged = _list_staged_files()
    assert len(staged) == 1, staged
    assert staged[0].read_bytes() == _read_upload(file_name)


@then("no file is staged")
def _() -> None:
    assert _list_staged_files() == []


@then(parsers.parse('the refusal names the field "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == [location], errors
