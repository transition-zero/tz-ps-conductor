from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_durable_runner import DbosImportExecutor
from tz_ps_ports import ImportExecutor

from tests.support.api_client import (
    build_client,
    build_config,
    create_network,
    create_project,
    set_import_executor,
)
from tests.support.file_format_packages import (
    READ,
    FileFormatPackageContext,
    StandInFormat,
    discard_format_module,
    install_format_package,
)
from tests.support.network_files import read_upload
from tests.support.waits import wait_until
from tz_ps_conductor import NetworkImports, Project
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_staging_space,
    get_import_store,
    get_series_staging_space,
    get_warehouse,
)

_PROJECT = "acme"
_NETWORK = "seville"
_PYPSA_NETCDF = "pypsa-netcdf"
_NETCDF_MEDIA_TYPE = "application/x-netcdf"
_EXAMPLE = "example_3.nc"
_LIMIT_IN_REFUSALS = 200_000
_LIMIT_AT_ITS_EDGE = 135_000
_ENDED = ("succeeded", "failed", "cancelled")


@dataclass
class _HeldImports:
    """Stands in for the app's import executor and dispatches nothing until a test hands
    the held ids to the real one."""

    import_ids: list[str] = field(default_factory=list)

    def submit_import(self, import_id: str) -> None:
        self.import_ids.append(import_id)

    def cancel_import(self, import_id: str) -> None:
        return None


class _RefusingExecutor:
    def submit_import(self, import_id: str) -> None:
        raise RuntimeError("the queue is down")

    def cancel_import(self, import_id: str) -> None:
        return None


@dataclass
class _Api:
    client: TestClient
    held: _HeldImports

    def upload(
        self,
        file_name: str,
        network: str = _NETWORK,
        file_format: str = _PYPSA_NETCDF,
        project: str = _PROJECT,
        body: bytes | None = None,
    ) -> Response:
        response: Response = self.client.post(
            f"/api/projects/{project}/networks:import",
            params={"name": network, "format": file_format},
            files={
                "file": (
                    file_name,
                    read_upload(file_name) if body is None else body,
                    _NETCDF_MEDIA_TYPE,
                )
            },
        )
        return response

    def wait_for_end(self, import_id: str) -> dict[str, Any]:
        ended: dict[str, Any] = {}

        def has_ended() -> bool:
            response = self.client.get(f"/api/imports/{import_id}")
            assert response.status_code == 200, response.text
            ended.update(response.json())
            return ended["status"] in _ENDED

        wait_until(has_ended, f"import {import_id} to end")
        return ended

    def run_held_imports(self) -> None:
        assert self.held.import_ids, "no import is waiting"
        for import_id in self.held.import_ids:
            DbosImportExecutor(get_import_store()).submit_import(import_id)

    def list_network_names(self, project: str = _PROJECT) -> list[str]:
        response = self.client.get(f"/api/projects/{project}/networks")
        assert response.status_code == 200, response.text
        return [entry["name"] for entry in response.json()["items"]]


def _list_staged_files() -> list[Path]:
    directory = get_import_staging_space().directory
    return sorted(directory.iterdir()) if directory.exists() else []


def _wait_until_nothing_is_staged() -> None:
    # An import records its outcome before it discards its file, so a poll can see both.
    wait_until(lambda: _list_staged_files() == [], "the staged file to be discarded")


def _assert_problem(response: Response, status: int, slug: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["type"] == f"/problems/{slug}", response.text


def _start(stack: ExitStack, executor: ImportExecutor, held: _HeldImports | None = None) -> _Api:
    client = build_client(stack)
    set_import_executor(stack.enter_context(pytest.MonkeyPatch.context()), executor)
    assert create_project(client, _PROJECT).status_code == 201
    return _Api(client, held or _HeldImports())


def _use_import_limit(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], limit: int
) -> None:
    config = build_config(default_storage, {"http_server": {"max_import_bytes": limit}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()


@pytest.fixture
def held_api() -> Iterator[_Api]:
    held = _HeldImports()
    with ExitStack() as stack:
        yield _start(stack, held, held)


@pytest.fixture
def running_api() -> Iterator[_Api]:
    with ExitStack() as stack:
        client = build_client(stack)
        assert create_project(client, _PROJECT).status_code == 201
        yield _Api(client, _HeldImports())


@pytest.fixture
def limited_api(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[_Api]:
    _use_import_limit(monkeypatch, default_storage, _LIMIT_IN_REFUSALS)
    held = _HeldImports()
    with ExitStack() as stack:
        yield _start(stack, held, held)


@pytest.fixture
def file_format_package_context() -> Iterator[FileFormatPackageContext]:
    context = FileFormatPackageContext()
    yield context
    discard_format_module()


def _assert_queued(body: dict[str, Any], network: str = _NETWORK) -> None:
    assert (body["status"], body["project"], body["name"], body["file_name"]) == (
        "queued",
        _PROJECT,
        network,
        _EXAMPLE,
    ), body
    assert (body["format"], body["framework"]) == (_PYPSA_NETCDF, "PyPSA"), body
    assert body["submitted_at"], body


def test_an_uploaded_file_is_staged_and_its_import_queued(held_api: _Api) -> None:
    # Act
    response = held_api.upload(_EXAMPLE)

    # Assert
    assert response.status_code == 202, response.text
    body = response.json()
    assert response.headers["Location"] == f"/api/imports/{body['id']}"
    _assert_queued(body)
    staged = _list_staged_files()
    assert len(staged) == 1, staged
    assert staged[0].read_bytes() == read_upload(_EXAMPLE)


def test_a_queued_import_reads_back_by_its_id(held_api: _Api) -> None:
    # Arrange
    location = held_api.upload(_EXAMPLE).headers["Location"]

    # Act
    response = held_api.client.get(location)

    # Assert
    assert response.status_code == 200, response.text
    _assert_queued(response.json())


@pytest.mark.parametrize(
    ("file_name", "project", "network", "file_format", "status", "slug"),
    [
        (_EXAMPLE, _PROJECT, "taken", _PYPSA_NETCDF, 409, "network-exists"),
        (_EXAMPLE, _PROJECT, _NETWORK, "nonesuch-netcdf", 422, "unknown-file-format"),
        (_EXAMPLE, _PROJECT, _NETWORK, "pypsa", 422, "unknown-file-format"),
        (_EXAMPLE, "nowhere", _NETWORK, _PYPSA_NETCDF, 404, "project-not-found"),
        ("big.nc", _PROJECT, _NETWORK, _PYPSA_NETCDF, 413, "file-too-large"),
    ],
    ids=["name taken", "unknown format", "framework as format", "no project", "too large"],
)
def test_a_refused_upload_stages_nothing(
    limited_api: _Api,
    file_name: str,
    project: str,
    network: str,
    file_format: str,
    status: int,
    slug: str,
) -> None:
    # Arrange
    assert create_network(limited_api.client, _PROJECT, "taken").status_code == 201

    # Act
    response = limited_api.upload(file_name, network, file_format, project)

    # Assert
    _assert_problem(response, status, slug)
    assert _list_staged_files() == []


@pytest.mark.parametrize(
    ("file_format", "framework", "members", "slug"),
    [
        ("example-yaml", "Example", READ, "unknown-file-format"),
        ("example-netcdf", "Example", READ, "unknown-framework"),
    ],
    ids=["reads only files that name other files", "framework not registered"],
)
def test_an_installed_format_the_server_cannot_import_over_http_is_refused(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    tmp_path: Path,
    file_format_package_context: FileFormatPackageContext,
    file_format: str,
    framework: str,
    members: str,
    slug: str,
) -> None:
    # Arrange
    install_format_package(
        file_format_package_context,
        tmp_path / "site-packages",
        monkeypatch,
        StandInFormat(file_format, framework, members),
    )
    _use_import_limit(monkeypatch, default_storage, _LIMIT_IN_REFUSALS)
    with ExitStack() as stack:
        api = _start(stack, _HeldImports())

        # Act
        response = api.upload(_EXAMPLE, file_format=file_format)

    # Assert
    _assert_problem(response, 422, slug)
    assert _list_staged_files() == []


@pytest.mark.parametrize(
    ("file_name", "file_format", "extension"),
    [("model.yaml", "calliope-netcdf", ".nc"), ("Model.YML", _PYPSA_NETCDF, ".nc")],
)
def test_a_file_whose_name_does_not_end_as_its_format_does_is_refused(
    limited_api: _Api, file_name: str, file_format: str, extension: str
) -> None:
    # Act
    response = limited_api.upload(file_name, file_format=file_format)

    # Assert
    _assert_problem(response, 415, "unsupported-media-type")
    assert f"'{file_name}' is not a {extension} file" in response.json()["detail"]
    assert _list_staged_files() == []


def test_a_netcdf_file_sent_as_a_format_that_reads_another_extension_is_refused(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    tmp_path: Path,
    file_format_package_context: FileFormatPackageContext,
) -> None:
    # Arrange
    install_format_package(
        file_format_package_context,
        tmp_path / "site-packages",
        monkeypatch,
        StandInFormat("example-parquet", "PyPSA", READ),
    )
    _use_import_limit(monkeypatch, default_storage, _LIMIT_IN_REFUSALS)
    with ExitStack() as stack:
        api = _start(stack, _HeldImports())

        # Act
        response = api.upload(_EXAMPLE, file_format="example-parquet")

    # Assert
    _assert_problem(response, 415, "unsupported-media-type")
    assert f"'{_EXAMPLE}' is not a .parquet file" in response.json()["detail"]
    assert _list_staged_files() == []


@pytest.mark.parametrize(
    ("size", "status"),
    [(_LIMIT_AT_ITS_EDGE, 202), (_LIMIT_AT_ITS_EDGE + 1, 413)],
    ids=["exactly the limit", "one byte over"],
)
def test_the_limit_takes_a_file_of_its_own_size_and_refuses_one_byte_more(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], size: int, status: int
) -> None:
    # Arrange
    _use_import_limit(monkeypatch, default_storage, _LIMIT_AT_ITS_EDGE)
    with ExitStack() as stack:
        api = _start(stack, _HeldImports())

        # Act
        response = api.upload("sized.nc", body=b"\0" * size)

    # Assert
    assert response.status_code == status, response.text
    assert len(_list_staged_files()) == (1 if status == 202 else 0)


def test_a_body_that_is_not_a_multipart_form_is_refused(running_api: _Api) -> None:
    # Act
    response: Response = running_api.client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": _PYPSA_NETCDF},
        content=read_upload(_EXAMPLE),
        headers={"Content-Type": _NETCDF_MEDIA_TYPE},
    )

    # Assert
    _assert_problem(response, 415, "unsupported-media-type")
    assert _list_staged_files() == []


def _assert_refused_at(response: Response, location: str) -> None:
    _assert_problem(response, 422, "validation-failed")
    errors = response.json()["errors"]
    assert [error["location"] for error in errors] == [location], errors
    assert _list_staged_files() == []


def test_a_form_with_no_file_part_is_refused(running_api: _Api) -> None:
    # Act
    response: Response = running_api.client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": _PYPSA_NETCDF},
        files={"notes": (None, b"not a file")},
    )

    # Assert
    _assert_refused_at(response, "body.file")


def test_a_file_named_with_the_nul_character_is_refused(running_api: _Api) -> None:
    # Arrange
    # Built by hand, because httpx writes a NUL in a file name as %00.
    boundary = "nul-boundary"
    body = (
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
            f'filename="example\x00.nc"\r\nContent-Type: {_NETCDF_MEDIA_TYPE}\r\n\r\n'
        ).encode()
        + read_upload(_EXAMPLE)
        + f"\r\n--{boundary}--\r\n".encode()
    )

    # Act
    response: Response = running_api.client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": _PYPSA_NETCDF},
        content=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )

    # Assert
    _assert_refused_at(response, "body.file")


@pytest.mark.parametrize("network", ["north/sud", ".."])
def test_a_name_a_url_cannot_carry_is_refused_before_the_upload(
    running_api: _Api, network: str
) -> None:
    # Act
    response = running_api.upload(_EXAMPLE, network)

    # Assert
    assert response.status_code == 422, response.text
    errors = response.json()["errors"]
    assert [error["location"] for error in errors] == ["query.name"], errors
    assert _list_staged_files() == []


@pytest.mark.parametrize(
    ("file_name", "status"),
    [(_EXAMPLE, "succeeded"), ("garbage.nc", "failed")],
    ids=["succeeded", "failed"],
)
def test_an_ended_import_discards_its_staged_file(
    running_api: _Api, file_name: str, status: str
) -> None:
    # Arrange
    response = running_api.upload(file_name, "iberia")
    assert response.status_code == 202, response.text

    # Act
    ended = running_api.wait_for_end(response.json()["id"])

    # Assert
    assert ended["status"] == status, ended
    _wait_until_nothing_is_staged()


def test_an_import_replayed_after_its_save_still_reports_the_files_warnings(
    held_api: _Api,
) -> None:
    # Arrange
    import_id = held_api.upload("unnamed-row.nc", "iberia").json()["id"]
    imports = NetworkImports(
        projects=Project.build_factory(get_warehouse(), get_series_staging_space()),
        store=get_import_store(),
        staging=get_import_staging_space(),
        executor=held_api.held,
    )
    assert imports.read_staged_file(import_id) is None
    imports.save_read_network(import_id)

    # Act
    held_api.run_held_imports()
    ended = held_api.wait_for_end(import_id)

    # Assert
    assert ended["status"] == "succeeded", ended
    (warning,) = ended["warnings"]
    assert warning["location"] == "Carrier", warning
    assert "co2_emissions" in warning["message"], warning


@pytest.mark.parametrize("home", ["plain", "back\\slash"], ids=["plain", "with a backslash"])
def test_a_staged_file_gone_before_the_import_ran_fails_without_naming_it(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch, home: str
) -> None:
    # Arrange
    # An OSError renders its filename with repr(), which doubles a backslash on any OS.
    folder = isolated_home / home
    folder.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(folder))
    monkeypatch.setenv("USERPROFILE", str(folder))
    clear_dependencies()
    held = _HeldImports()
    with ExitStack() as stack:
        api = _start(stack, held, held)
        import_id = api.upload(_EXAMPLE, "iberia").json()["id"]
        (staged,) = _list_staged_files()
        staged.unlink()

        # Act
        api.run_held_imports()
        ended = api.wait_for_end(import_id)

    # Assert
    assert (ended["failure_reason"], ended["load_failure_reason"]) == (
        "network-file-unreadable",
        "file_not_found",
    ), ended
    assert ended["network"] is None, ended
    assert _EXAMPLE in ended["error"], ended
    assert staged.stem not in ended["error"], ended


def test_a_name_taken_while_the_import_waited_fails_the_import(held_api: _Api) -> None:
    # Arrange
    import_id = held_api.upload(_EXAMPLE, "iberia").json()["id"]
    assert create_network(held_api.client, _PROJECT, "iberia").status_code == 201

    # Act
    held_api.run_held_imports()
    ended = held_api.wait_for_end(import_id)

    # Assert
    assert (ended["status"], ended["failure_reason"], ended["load_failure_reason"]) == (
        "failed",
        "network-exists",
        None,
    ), ended
    assert ended["error"] and ended["network"] is None, ended
    _wait_until_nothing_is_staged()


def test_a_name_another_import_took_while_this_one_waited_fails_the_import(
    held_api: _Api,
) -> None:
    # Arrange
    first = held_api.upload(_EXAMPLE, "iberia").json()["id"]
    second = held_api.upload(_EXAMPLE, "iberia").json()["id"]

    # Act
    for import_id in (first, second):
        DbosImportExecutor(get_import_store()).submit_import(import_id)
        held_api.wait_for_end(import_id)
    ended = held_api.wait_for_end(second)

    # Assert
    assert (ended["status"], ended["failure_reason"], ended["load_failure_reason"]) == (
        "failed",
        "network-exists",
        None,
    ), ended
    assert held_api.list_network_names().count("iberia") == 1
    _wait_until_nothing_is_staged()


def test_an_import_nothing_will_queue_fails_at_once() -> None:
    with ExitStack() as stack:
        api = _start(stack, _RefusingExecutor())

        # Act
        response = api.upload(_EXAMPLE, "iberia")

    # Assert
    assert response.status_code == 202, response.text
    body = response.json()
    assert (body["status"], body["failure_reason"], body["load_failure_reason"]) == (
        "failed",
        "dispatch-error",
        None,
    ), body
    assert body["error"] and body["network"] is None, body
    assert _list_staged_files() == []
