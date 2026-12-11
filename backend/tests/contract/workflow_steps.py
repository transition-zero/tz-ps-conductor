from __future__ import annotations

from typing import Any

import pytest
from starlette.testclient import TestClient
from tz_ps_testing import unreadable_default_steps
from tz_ps_testing.fixtures import InstallStepPackage

_STEPS_URL = "/api/workflow-steps"
_VARIABLE_TYPES_URL = "/api/workflow-variable-types"

_UNEDITABLE_STEPS = """\
from tz_ps_workflow import step


@step(name="odd.shift", version=1)
def shift(value: complex) -> float:
    return abs(value)


@step(name="odd.add_all", version=1)
def add_all(*values: float) -> float:
    return sum(values)


@step(name="odd.add_pair", version=1)
def add_pair(values: tuple[float, float]) -> float:
    return sum(values)


@step(name="odd.add_many", version=1)
def add_many(values: tuple[float, ...]) -> float:
    return sum(values)
"""

_ODD_DEFAULT_STEPS = """\
from tz_ps_workflow import step

FACTORS = {"gas": 1.0}


@step(name="defaults.scale_all", version=1)
def scale_all(value: float, factors: dict[str, float] = FACTORS) -> float:
    return value * sum(factors.values())
"""

_TWICE_STEP = """\
from tz_ps_workflow import step


@step(name="twice.step", version=1)
def twice(value: float) -> float:
    return value
"""

_ONE_STEP = """\
from tz_ps_workflow import step


@step(name="added.step", version=1)
def added(value: float) -> float:
    return value
"""


def _find_step(body: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(item for item in body["items"] if item["name"] == name)
    return found


@pytest.mark.inspects_code
def test_the_step_list_gives_each_step_its_parameters_and_output(
    in_process_client: TestClient,
) -> None:
    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-cache"
    calculate = _find_step(response.json(), "workflow.calculate")
    assert calculate["is_editable"] is True
    assert calculate["output"] == {"kind": "number", "is_nullable": False}
    assert "expression" in [held["type"]["kind"] for held in calculate["parameters"]]


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", ["odd.shift", "odd.add_all", "odd.add_pair", "odd.add_many"])
def test_an_uneditable_step_is_listed_and_marked(
    in_process_client: TestClient, install_step_package: InstallStepPackage, name: str
) -> None:
    # Arrange
    install_step_package("odd-steps", {"odd_steps": _UNEDITABLE_STEPS}, {"odd": "odd_steps"})

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    listed = _find_step(response.json(), name)
    assert listed["is_editable"] is False
    assert listed["parameters"][0]["type"] == {"kind": "unknown", "is_nullable": False}


@pytest.mark.inspects_code
def test_the_step_list_serialises_odd_defaults(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package(
        "default-steps", {"default_steps": _ODD_DEFAULT_STEPS}, {"defaults": "default_steps"}
    )

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    scale_all = _find_step(response.json(), "defaults.scale_all")
    factors = next(held for held in scale_all["parameters"] if held["name"] == "factors")
    assert factors["default"] == {"gas": 1.0}


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", unreadable_default_steps.UNREADABLE_STEPS)
def test_a_default_that_cannot_be_read_leaves_the_catalog_answering(
    in_process_client: TestClient, install_step_package: InstallStepPackage, name: str
) -> None:
    # Arrange
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    held = _find_step(response.json(), f"unreadable.{name}")["parameters"][1]
    assert held["type"]["kind"] == "unknown"
    assert "default" not in held
    assert _find_step(response.json(), "unreadable.readable")["is_editable"] is True


@pytest.mark.inspects_code
def test_a_step_whose_label_group_and_description_do_not_encode_lists_them_as_null(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    listed = _find_step(response.json(), "unreadable.surrogate_label")
    assert (listed["label"], listed["group"], listed["description"]) == (None, None, None)


@pytest.mark.inspects_code
def test_a_step_whose_name_does_not_encode_is_left_out(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert [
        item["name"] for item in response.json()["items"] if "surrogate_name" in item["name"]
    ] == []


@pytest.mark.inspects_code
def test_a_step_two_packages_announce_is_left_out(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package("first-steps", {"first_steps": _TWICE_STEP}, {"first": "first_steps"})
    install_step_package("second-steps", {"second_steps": _TWICE_STEP}, {"second": "second_steps"})

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert [item["name"] for item in response.json()["items"] if item["name"] == "twice.step"] == []


@pytest.mark.inspects_code
def test_the_step_list_answers_304_to_its_own_etag(in_process_client: TestClient) -> None:
    # Arrange
    served = in_process_client.get(_STEPS_URL)

    # Act
    again = in_process_client.get(_STEPS_URL, headers={"If-None-Match": served.headers["ETag"]})

    # Assert
    assert again.status_code == 304
    assert again.headers["ETag"] == served.headers["ETag"]


@pytest.mark.inspects_code
def test_the_step_list_etag_moves_when_the_registry_is_rebuilt_with_a_new_step(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    served = in_process_client.get(_STEPS_URL)
    install_step_package("added-steps", {"added_steps": _ONE_STEP}, {"added": "added_steps"})

    # Act
    again = in_process_client.get(_STEPS_URL, headers={"If-None-Match": served.headers["ETag"]})

    # Assert
    assert again.status_code == 200
    assert again.headers["ETag"] != served.headers["ETag"]
    assert _find_step(again.json(), "added.step")["is_editable"] is True


def test_the_variable_types_are_listed_with_their_labels(in_process_client: TestClient) -> None:
    # Act
    response = in_process_client.get(_VARIABLE_TYPES_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-cache"
    assert [(item["name"], item["label"]) for item in response.json()["items"]] == [
        ("NetworkRef", "Network"),
        ("str", "Text"),
        ("int", "Whole number"),
        ("float", "Number"),
        ("bool", "True or false"),
    ]


def test_the_variable_types_answer_304_to_their_own_etag(in_process_client: TestClient) -> None:
    # Arrange
    served = in_process_client.get(_VARIABLE_TYPES_URL)

    # Act
    again = in_process_client.get(
        _VARIABLE_TYPES_URL, headers={"If-None-Match": served.headers["ETag"]}
    )

    # Assert
    assert again.status_code == 304
