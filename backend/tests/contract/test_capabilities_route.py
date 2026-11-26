from __future__ import annotations

import importlib.metadata
import shutil
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest

# Imported here, at collection, for its effect: PostgresServer fixes its socket directory
# from HOME when first imported, and isolated_home's HOME makes that path too long for a
# socket, so a server first imported inside a test cannot start.
import tz_ps_testing.postgresql  # noqa: F401
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_ports import NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP

from tests.support.api_client import build_client, build_client_on, get
from tests.support.file_format_packages import (
    READ,
    WRITE,
    FileFormatPackageContext,
    StandInFormat,
    discard_format_module,
    install_format_package,
    remove_format_packages,
)
from tests.support.stand_in_mac import MAC_STUB_GIT, pretend_to_be_a_mac
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_CAPABILITIES = "/api/capabilities"
_GIT = {"warehouse_kind": WarehouseKind.GIT.value}
_JSON = {"warehouse_kind": WarehouseKind.NON_VERSIONED.value}
_ONE_VERSION = "This storage keeps only the current version of each network."
_NO_GIT = "git is not installed. Install git, or set storage.warehouse_kind."
_NO_MEASURES = (
    "This storage does not keep the measures a run computes. Set storage.warehouse_kind to "
    "GIT or NON_VERSIONED to keep them."
)
_NO_FILES = (
    "This server reads and writes no network files. Install a file package, such as the "
    "one the 'pypsa' extra installs."
)


@pytest.fixture
def file_format_package_context() -> Iterator[FileFormatPackageContext]:
    context = FileFormatPackageContext()
    yield context
    discard_format_module()


def _read_capabilities(client: TestClient) -> dict[str, Any]:
    response = get(client, _CAPABILITIES)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _read_capabilities_on(monkeypatch: pytest.MonkeyPatch, storage: dict[str, Any]) -> Any:
    with ExitStack() as stack:
        return _read_capabilities(build_client_on(stack, monkeypatch, storage))


def _read_capabilities_with_config_naming_no_kind(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    with ExitStack() as stack:
        return _read_capabilities(build_client(stack))


def _hide_git(monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name: None if name == "git" else which(name))


def _find_format(body: dict[str, Any], file_format: str) -> dict[str, Any]:
    formats = body["network_files"]["formats"]
    matches = [entry for entry in formats if entry["format"] == file_format]
    assert len(matches) == 1, formats
    return dict(matches[0])


def _install_example(
    context: FileFormatPackageContext,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stand_in: StandInFormat,
) -> None:
    install_format_package(context, tmp_path / "site-packages", monkeypatch, stand_in)


def _summarise(capability: dict[str, Any]) -> tuple[bool, str, str]:
    return capability["is_available"], capability["reason"], capability["detail"]


def test_a_git_warehouse_keeps_every_version_and_the_measures_as_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Act
    body = _read_capabilities_on(monkeypatch, _GIT)

    # Assert
    assert (body["network_history"]["is_available"], body["network_history"]["reason"]) == (
        True,
        "configured",
    )
    assert (body["run_measures"]["is_available"], body["run_measures"]["reason"]) == (
        True,
        "configured",
    )


def test_a_json_warehouse_keeps_one_version_as_configured_and_keeps_the_measures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Act
    body = _read_capabilities_on(monkeypatch, _JSON)

    # Assert
    assert _summarise(body["network_history"]) == (False, "configured", _ONE_VERSION)
    assert (body["run_measures"]["is_available"], body["run_measures"]["reason"]) == (
        True,
        "configured",
    )


def test_a_warehouse_that_keeps_no_run_values_says_a_runs_measures_cannot_be_read(
    monkeypatch: pytest.MonkeyPatch, postgresql_url: str
) -> None:
    # Arrange
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": postgresql_url},
    }

    # Act
    body = _read_capabilities_on(monkeypatch, storage)

    # Assert
    assert _summarise(body["run_measures"]) == (
        False,
        "storage-keeps-no-measures",
        _NO_MEASURES,
    )


def test_a_config_naming_no_kind_keeps_every_version_where_git_is_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    which = shutil.which
    monkeypatch.setattr(
        shutil, "which", lambda name: "/usr/local/bin/git" if name == "git" else which(name)
    )

    # Act
    body = _read_capabilities_with_config_naming_no_kind(monkeypatch)

    # Assert
    assert (body["network_history"]["is_available"], body["network_history"]["reason"]) == (
        True,
        "configured",
    )


def test_a_config_naming_no_kind_falls_back_for_want_of_git_and_says_how_to_keep_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _hide_git(monkeypatch)

    # Act
    body = _read_capabilities_with_config_naming_no_kind(monkeypatch)

    # Assert
    assert _summarise(body["network_history"]) == (False, "git-not-installed", _NO_GIT)


@pytest.mark.parametrize("settings", [{}, {"git_path": None}], ids=["empty", "git_path-null"])
def test_a_config_naming_no_kind_and_only_default_settings_falls_back_for_want_of_git(
    monkeypatch: pytest.MonkeyPatch, settings: dict[str, Any]
) -> None:
    # Arrange
    _hide_git(monkeypatch)

    # Act
    body = _read_capabilities_on(monkeypatch, {"warehouse_settings": settings})

    # Assert
    assert (body["network_history"]["is_available"], body["network_history"]["reason"]) == (
        False,
        "git-not-installed",
    )


def test_a_mac_whose_only_git_is_the_developer_tools_stub_falls_back(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    pretend_to_be_a_mac(monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=False)

    # Act
    body = _read_capabilities_with_config_naming_no_kind(monkeypatch)

    # Assert
    assert _summarise(body["network_history"]) == (False, "git-not-installed", _NO_GIT)


def test_the_etag_moves_when_the_server_restarts_onto_other_storage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with ExitStack() as stack:
        # Arrange
        first = get(build_client_on(stack, monkeypatch, _GIT), _CAPABILITIES)
        restarted = build_client_on(stack, monkeypatch, _JSON)

        # Act
        response = restarted.get(_CAPABILITIES, headers={"If-None-Match": first.headers["ETag"]})

    # Assert
    assert response.status_code == 200, response.text
    assert _summarise(response.json()["network_history"]) == (False, "configured", _ONE_VERSION)


def test_a_format_that_reads_and_writes_is_listed_until_its_package_is_removed(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    file_format_package_context: FileFormatPackageContext,
) -> None:
    # Arrange
    stand_in = StandInFormat("example-netcdf", "Example", READ + WRITE)
    _install_example(file_format_package_context, tmp_path, monkeypatch, stand_in)
    with ExitStack() as stack:
        first = get(build_client_on(stack, monkeypatch, _GIT), _CAPABILITIES)
        listed = _find_format(first.json(), "example-netcdf")
        remove_format_packages(file_format_package_context)
        restarted = build_client_on(stack, monkeypatch, _GIT)

        # Act
        response = restarted.get(_CAPABILITIES, headers={"If-None-Match": first.headers["ETag"]})

    # Assert
    assert (listed["can_import"], listed["can_export"]) == (True, True), listed
    assert response.status_code == 200, response.text
    formats = [entry["format"] for entry in response.json()["network_files"]["formats"]]
    assert "example-netcdf" not in formats, formats


@pytest.mark.parametrize(
    ("file_format", "can_import"),
    [("example-netcdf", True), ("example-yaml", False)],
    ids=["self-contained", "names-other-files"],
)
def test_a_format_whose_class_only_reads_cannot_export(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    file_format_package_context: FileFormatPackageContext,
    file_format: str,
    can_import: bool,
) -> None:
    # Arrange
    stand_in = StandInFormat(file_format, "Example", READ)
    _install_example(file_format_package_context, tmp_path, monkeypatch, stand_in)

    # Act
    body = _read_capabilities_on(monkeypatch, _GIT)

    # Assert
    listed = _find_format(body, file_format)
    assert (listed["can_import"], listed["can_export"]) == (can_import, False), listed


def test_a_server_with_no_file_package_reads_and_writes_no_network_files(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    real = importlib.metadata.entry_points

    def list_without_any_file_format(*, group: str) -> Any:
        if group == NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP:
            return importlib.metadata.EntryPoints()
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", list_without_any_file_format)

    # Act
    body = _read_capabilities_on(monkeypatch, _GIT)

    # Assert
    files = body["network_files"]
    assert _summarise(files) == (False, "configured", _NO_FILES)
    assert files["formats"] == []
