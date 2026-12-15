from __future__ import annotations

import importlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from tz_ps_models import WorkflowRunRequest
from tz_ps_testing import unreadable_default_steps
from tz_ps_testing.fixtures import InstallStepPackage
from tz_ps_testing.workflow_runs import write_run_code
from tz_ps_workflow import Var, Workflow

from tests.steps.workflow_run_reads import create_workflow_run
from tz_ps_conductor.dependencies import get_object_store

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

_ONCE_LABEL_STEP = """\
from tz_ps_workflow import step


class OnceLabel(str):
    calls = 0

    def encode(self, *arguments, **keywords):
        OnceLabel.calls += 1
        if OnceLabel.calls == 2:
            raise RuntimeError("described twice")
        return super().encode(*arguments, **keywords)


@step(name="once.step", version=1, label=OnceLabel("Once"))
def once(value: float) -> float:
    return value
"""


_HOSTILE_STEPS = """\
from tz_ps_workflow import step


class Bomb:
    def __getattr__(self, name):
        raise RuntimeError("no attribute " + name)


class Unordered(str):
    def __lt__(self, other):
        raise RuntimeError("no order")


BOMB = Bomb()


class Foreign:
    def __eq__(self, other):
        raise RuntimeError("no comparison")

    __hash__ = None


@step(name="hostile.foreign", version=1)
def foreign(value: float) -> float:
    return value


foreign.__module__ = Foreign()


@step(name=Unordered("hostile.bad"), version=1)
def bad(value: float) -> float:
    return value


@step(name="hostile.fine", version=1)
def fine(value: float) -> float:
    return value
"""


_UNPRINTABLE_ERROR_MODULE = """\
class Unprintable(Exception):
    def __str__(self):
        raise RuntimeError("no text")

    def __repr__(self):
        raise RuntimeError("no repr")


raise Unprintable()
"""

_LAZY_EXPORT_STEPS = """\
from tz_ps_workflow import step


@step(name="lazy.fine", version=1)
def fine(value: float) -> float:
    return value


def __getattr__(name):
    raise ImportError("the optional dependency of " + name + " is missing")
"""


_UNENUMERABLE_MODULE = """\
import sys


class Unenumerable:
    __name__ = "unenumerable_steps"

    @property
    def __dict__(self):
        raise RuntimeError("no namespace")


sys.modules[__name__] = Unenumerable()
"""

_PROXY_EXPORT_STEPS = """\
from tz_ps_workflow import step


@step(name="proxy.fine", version=1)
def fine(value: float) -> float:
    return value


class _Proxy:
    @property
    def __class__(self):
        raise ImportError("the optional dependency is missing")


def __getattr__(name):
    return _Proxy()
"""


def _install_unreadable_steps(install_step_package: InstallStepPackage) -> None:
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )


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
def test_a_step_whose_types_hold_too_many_models_is_listed_small_and_unknown(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    _install_unreadable_steps(install_step_package)

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    listed = _find_step(response.json(), "unreadable.wide_model")
    assert len(json.dumps(listed)) < 50_000
    assert listed["output"]["kind"] == "unknown"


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
def test_a_step_that_cannot_be_described_is_left_out_and_every_other_is_listed(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    _install_unreadable_steps(install_step_package)
    listed_fixture_steps = (
        *unreadable_default_steps.UNREADABLE_STEPS,
        "surrogate_label",
        "readable",
    )

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    listed = {item["name"] for item in response.json()["items"]}
    assert {name for name in listed if name.startswith("unreadable.")} == {
        f"unreadable.{name}" for name in listed_fixture_steps
    }
    assert "workflow.load" in listed


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", unreadable_default_steps.UNDESCRIBABLE_STEPS)
def test_the_graph_of_a_run_that_calls_a_step_that_cannot_be_described_answers_409(
    in_process_client: TestClient,
    install_step_package: InstallStepPackage,
    tmp_path: Path,
    name: str,
) -> None:
    # Arrange
    _install_unreadable_steps(install_step_package)
    run_id = _create_run_calling(
        getattr(importlib.import_module("unreadable_steps"), name), tmp_path
    )

    # Act
    response = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"].endswith("/workflow-run-unreadable")


@pytest.mark.inspects_code
def test_a_hostile_step_module_leaves_the_step_list_and_the_run_graph_answering(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package(
        "hostile-steps", {"hostile_steps": _HOSTILE_STEPS}, {"hostile": "hostile_steps"}
    )
    hostile = importlib.import_module("hostile_steps")
    run_id = _create_run_calling(hostile.fine, tmp_path)
    left_out_run_id = _create_run_calling(hostile.bad, tmp_path)

    # Act
    listed = in_process_client.get(_STEPS_URL)
    graph = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")
    left_out_graph = in_process_client.get(f"/api/workflow-runs/{left_out_run_id}/graph")

    # Assert
    assert listed.status_code == 200, listed.text
    assert _find_step(listed.json(), "hostile.fine")["name"] == "hostile.fine"
    assert graph.status_code == 200, graph.text
    assert left_out_graph.status_code == 409, left_out_graph.text


@pytest.mark.inspects_code
def test_a_broken_module_whose_error_cannot_be_printed_leaves_the_catalog_answering(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package("added-steps", {"added_steps": _ONE_STEP}, {"added": "added_steps"})
    install_step_package(
        "unprintable-steps",
        {"unprintable_steps": _UNPRINTABLE_ERROR_MODULE},
        {"unprintable": "unprintable_steps"},
    )
    run_id = _create_run_calling(importlib.import_module("added_steps").added, tmp_path)

    # Act
    listed = in_process_client.get(_STEPS_URL)
    graph = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert listed.status_code == 200, listed.text
    assert _find_step(listed.json(), "added.step")["name"] == "added.step"
    assert graph.status_code == 200, graph.text


@pytest.mark.inspects_code
def test_the_graph_of_a_run_that_names_a_lazy_export_that_fails_answers_409(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package("lazy-steps", {"lazy_steps": _LAZY_EXPORT_STEPS}, {"lazy": "lazy_steps"})
    run_id = _create_run_calling(
        importlib.import_module("lazy_steps").fine, tmp_path, rename=("fine", "lazy")
    )

    # Act
    response = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"].endswith("/workflow-run-unreadable")
    assert "cannot give" in response.json()["detail"]


@pytest.mark.inspects_code
def test_the_graph_of_a_run_that_names_a_lazy_export_that_cannot_be_inspected_answers_409(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package(
        "proxy-steps", {"proxy_steps": _PROXY_EXPORT_STEPS}, {"proxy": "proxy_steps"}
    )
    run_id = _create_run_calling(
        importlib.import_module("proxy_steps").fine, tmp_path, rename=("fine", "proxy")
    )

    # Act
    response = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"].endswith("/workflow-run-unreadable")
    assert "cannot give" in response.json()["detail"]


@pytest.mark.inspects_code
def test_a_module_whose_namespace_cannot_be_read_leaves_the_catalog_answering(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package("added-steps", {"added_steps": _ONE_STEP}, {"added": "added_steps"})
    install_step_package(
        "unenumerable-steps",
        {"unenumerable_steps": _UNENUMERABLE_MODULE},
        {"unenumerable": "unenumerable_steps"},
    )
    run_id = _create_run_calling(importlib.import_module("added_steps").added, tmp_path)

    # Act
    listed = in_process_client.get(_STEPS_URL)
    graph = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert listed.status_code == 200, listed.text
    assert _find_step(listed.json(), "added.step")["name"] == "added.step"
    assert graph.status_code == 200, graph.text


@pytest.mark.inspects_code
def test_the_step_list_describes_each_step_once(
    in_process_client: TestClient, install_step_package: InstallStepPackage
) -> None:
    # Arrange
    install_step_package("once-steps", {"once_steps": _ONCE_LABEL_STEP}, {"once": "once_steps"})

    # Act
    response = in_process_client.get(_STEPS_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert _find_step(response.json(), "once.step")["label"] == "Once"


@pytest.mark.inspects_code
def test_the_graph_of_a_run_describes_each_step_once(
    in_process_client: TestClient, install_step_package: InstallStepPackage, tmp_path: Path
) -> None:
    # Arrange
    install_step_package("once-steps", {"once_steps": _ONCE_LABEL_STEP}, {"once": "once_steps"})
    run_id = _create_run_calling(importlib.import_module("once_steps").once, tmp_path)

    # Act
    response = in_process_client.get(f"/api/workflow-runs/{run_id}/graph")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["step_descriptions"]["once.step"]["label"] == "Once"


def _create_run_calling(
    function: Callable[..., object], tmp_path: Path, rename: tuple[str, str] | None = None
) -> str:
    workflow = Workflow("odd").add_variable("start", float).add_step("held", function, Var("start"))
    path = tmp_path / "odd.py"
    workflow.write(path)
    code = path.read_text(encoding="utf-8")
    if rename is not None:
        old, new = rename
        code = code.replace(f"import {old}", f"import {new}").replace(f"{old}(", f"{new}(")
    code_hash = write_run_code(get_object_store(), code)
    return create_workflow_run(
        WorkflowRunRequest(
            project="Demo", workflow_name="odd", code_hash=code_hash, values={"start": 1.0}
        )
    )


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


_PARAMETER_TYPES_URL = "/api/workflow-parameter-types"


def test_the_parameter_types_are_listed_with_their_labels(in_process_client: TestClient) -> None:
    # Act
    response = in_process_client.get(_PARAMETER_TYPES_URL)

    # Assert
    assert response.status_code == 200, response.text
    assert [(item["name"], item["label"]) for item in response.json()["items"]] == [
        ("Network", "Network"),
        ("str", "Text"),
        ("int", "Whole number"),
        ("float", "Number"),
        ("bool", "True or false"),
    ]


def test_the_parameter_types_answer_304_to_their_own_etag(in_process_client: TestClient) -> None:
    # Arrange
    served = in_process_client.get(_PARAMETER_TYPES_URL)

    # Act
    again = in_process_client.get(
        _PARAMETER_TYPES_URL, headers={"If-None-Match": served.headers["ETag"]}
    )

    # Assert
    assert again.status_code == 304
