"""What `GET /imports/{id}` answers for a failed import: its problems, its warnings and
its error."""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
import yaml
from pydantic import BaseModel
from starlette.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import build_client_on, create_project, get
from tests.steps.network_file_uploads import NETCDF_MEDIA_TYPE, PYPSA_NETCDF, read_upload
from tests.support.waits import wait_until

CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"

_REMEDY = "Correct the value in the file, then import it again."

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


def _read_kinds(schema: dict[str, Any]) -> set[str]:
    """What a property takes, whichever way a document spells a nullable one: the app
    serves `anyOf`, and the contract a list of types."""
    if "anyOf" in schema:
        return {kind for member in schema["anyOf"] for kind in _read_kinds(member)}
    declared = schema["type"]
    return set(declared) if isinstance(declared, list) else {str(declared)}


def _read_kinds_by_property(schema: dict[str, Any]) -> dict[str, set[str]]:
    return {name: _read_kinds(held) for name, held in schema["properties"].items()}


def test_the_served_item_schema_matches_the_contract() -> None:
    # Arrange
    published = yaml.safe_load(CONTRACT.read_text())["components"]["schemas"]
    served = build_app().openapi()["components"]["schemas"]

    # Act
    item = served["LocatedMessage"]

    # Assert
    assert sorted(item["required"]) == sorted(published["LocatedMessage"]["required"])
    assert sorted(item["required"]) == ["attribute", "component_type", "message", "name", "type"]
    assert _read_kinds_by_property(item) == _read_kinds_by_property(published["LocatedMessage"])
    assert _read_kinds_by_property(item) == {
        "type": {"string"},
        "component_type": {"string", "null"},
        "name": {"string", "null"},
        "attribute": {"string", "null"},
        "message": {"string"},
    }


def test_a_refused_required_value_answers_one_problem_for_each_refused_value(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "numbers-for-buses.nc")

        # Assert
        assert imported["failure_reason"] == "invalid-network-values"
        assert [
            (problem["type"], problem["component_type"], problem["name"], problem["attribute"])
            for problem in imported["problems"]
        ] == [
            ("value-required", "Link", "l0", "bus0"),
            ("value-required", "Link", "l0", "bus1"),
        ]
        assert [problem["message"] for problem in imported["problems"]] == [
            f"The value 5 is not valid, and the component cannot be built without it: Input "
            f"should be a valid string. {_REMEDY}",
            f"The value 6 is not valid, and the component cannot be built without it: Input "
            f"should be a valid string. {_REMEDY}",
        ]


def test_a_structured_time_axis_answers_one_problem_of_its_own_type(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        imported = _run_import(stack, monkeypatch, default_storage, "multi-period.nc")

        # Assert
        assert imported["failure_reason"] == "invalid-network-values"
        [problem] = imported["problems"]
        assert problem["type"] == "structured-timesteps"
        assert (problem["component_type"], problem["name"], problem["attribute"]) == (
            None,
            None,
            None,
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
        assert imported["error"].startswith(
            "The server could not read this file as a file in this format."
        )
        assert imported["error"].endswith(
            "Check that the file is complete and that you chose the correct format. "
            "Then upload the file again."
        )
        assert "unreadable_content" not in imported["error"]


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
