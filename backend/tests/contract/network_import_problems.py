"""What `GET /imports/{id}` answers for a failed import: its problems, its warnings and
its error."""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from pydantic import BaseModel
from starlette.testclient import TestClient

from tests.steps.api_client import build_client_on, create_project, get
from tests.steps.network_file_uploads import NETCDF_MEDIA_TYPE, PYPSA_NETCDF, read_upload
from tests.support.waits import wait_until

_PROJECT = "acme"
_NETWORK = "iberia"
_TERMINAL_STATUSES = ("succeeded", "failed", "cancelled")


def _import_file(client: TestClient, file_name: str) -> dict[str, Any]:
    response = client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": PYPSA_NETCDF},
        files={"file": (file_name, read_upload(file_name), NETCDF_MEDIA_TYPE)},
    )
    assert response.status_code == 202, response.text
    return _poll_until_it_ends(client, response.json()["id"])


def _read_import(client: TestClient, import_id: str) -> dict[str, Any]:
    imported: dict[str, Any] = get(client, f"/api/imports/{import_id}").json()
    return imported


def _poll_until_it_ends(client: TestClient, import_id: str) -> dict[str, Any]:
    wait_until(
        lambda: _read_import(client, import_id)["status"] in _TERMINAL_STATUSES,
        f"import {import_id} ending",
    )
    return _read_import(client, import_id)


def _run_import(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage: dict[str, object],
    file_name: str,
) -> dict[str, Any]:
    client = build_client_on(stack, monkeypatch, storage)
    assert create_project(client, _PROJECT).status_code == 201
    return _import_file(client, file_name)


def test_a_refused_required_value_answers_one_problem_for_each_refused_value(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "numbers-for-buses.nc")

        # Assert
        assert imported["failure_reason"] == "invalid-network-values"
        # The slug stays `value-inconsistent` until sub-issue 2533 raises
        # InvalidNetworkFileError for a refused required value, which carries
        # `value-required`.
        assert [
            (problem["type"], problem["component_type"], problem["name"], problem["attribute"])
            for problem in imported["problems"]
        ] == [
            ("value-inconsistent", "Link", "l0", "bus0"),
            ("value-inconsistent", "Link", "l0", "bus1"),
        ]
        assert all(
            problem["message"].endswith("Correct the value in the file, then import it again.")
            for problem in imported["problems"]
        )


class _Row(BaseModel):
    count: int


def test_a_failed_import_answers_an_error_holding_no_pydantic_url_or_input(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    def refuse_the_file(*_: object, **__: object) -> object:
        # No file drives the reader's own untyped refusal yet, so the reader stands in for
        # it: sub-issue 2 gives that path a typed error.
        return _Row(count="lots")  # type: ignore[arg-type]

    monkeypatch.setattr(
        "tz_ps_conductor.network_imports.Network.load_uploaded_network_file",
        staticmethod(refuse_the_file),
    )
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "valid-values.nc")

        # Assert
        assert imported["status"] == "failed"
        assert imported["error"].startswith("count: Input should be a valid integer")
        assert "errors.pydantic.dev" not in imported["error"]
        assert "lots" not in imported["error"]


def test_a_file_the_reader_cannot_open_answers_a_remedy_and_no_problems(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "garbage.nc")

        # Assert
        assert imported["load_failure_reason"] == "unreadable_content"
        assert imported["problems"] == []
        assert "Check that the file holds a network in this format." in imported["error"]


def test_each_warning_answers_its_component_type_name_and_attribute_apart(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "text-in-a-number.nc")

        # Assert
        assert imported["status"] == "succeeded"
        [warning] = imported["warnings"]
        assert (warning["component_type"], warning["name"], warning["attribute"]) == (
            "Generator",
            "g0",
            "p_nom",
        )
        assert warning["type"] == "network-file-value-left-out"
        assert "location" not in warning


def test_a_succeeded_import_answers_an_empty_list_of_problems(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "valid-values.nc")

        # Assert
        assert (imported["status"], imported["problems"]) == ("succeeded", [])
