from __future__ import annotations

from typing import Any

from starlette.testclient import TestClient

from tests.contract.conftest import InstallStepPackage

_STEPS_URL = "/api/workflow-steps"
_VARIABLE_TYPES_URL = "/api/workflow-variable-types"

_UNEDITABLE_STEPS = """\
from tz_ps_workflow import step


@step(name="odd.shift", version=1)
def shift(value: complex) -> float:
    return abs(value)
"""

_ODD_DEFAULT_STEPS = """\
from tz_ps_workflow import step

FACTORS = {"gas": 1.0}
BEYOND_A_FLOAT = 10**1000
LOOP = []
LOOP.append(LOOP)


@step(name="defaults.scale_all", version=1)
def scale_all(value: float, factors: dict[str, float] = FACTORS) -> float:
    return value * sum(factors.values())


@step(name="defaults.count_up", version=1)
def count_up(value: float, limit: int = BEYOND_A_FLOAT) -> float:
    return min(value, float(limit))


@step(name="defaults.circle", version=1)
def circle(value: float, held: list[str] = LOOP) -> float:
    return value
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


def test_the_step_list_gives_each_step_its_parameters_and_output(
    in_process_client: TestClient,
) -> None:
    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    calculate = _find_step(response.json(), "workflow.calculate")
    assert calculate["is_editable"] is True
    assert calculate["output"] == {"kind": "number", "is_optional": False}
    assert "expression" in [held["type"]["kind"] for held in calculate["parameters"]]


def test_an_uneditable_step_is_listed_and_marked(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package("odd-steps", {"odd_steps": _UNEDITABLE_STEPS}, {"odd": "odd_steps"})

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    shift = _find_step(response.json(), "odd.shift")
    assert shift["is_editable"] is False
    parameter = next(held for held in shift["parameters"] if held["name"] == "value")
    assert parameter["type"] == {"kind": "unknown", "is_optional": False}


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


def test_the_step_list_answers_304_to_its_own_etag(in_process_client: TestClient) -> None:
    # Arrange
    served = in_process_client.get(_STEPS_URL)

    # Act
    again = in_process_client.get(_STEPS_URL, headers={"If-None-Match": served.headers["ETag"]})

    # Assert
    assert again.status_code == 304
    assert again.headers["ETag"] == served.headers["ETag"]


def test_the_step_list_etag_moves_when_a_step_is_installed(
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
