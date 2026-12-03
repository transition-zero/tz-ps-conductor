from __future__ import annotations

import importlib
import json
import types
from collections.abc import Callable

import pytest
from tz_ps_models import NetworkRef, ObjectKey, StepStatus, VersionId, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    Output,
    StepOutputNotRecordedError,
    UnreadableOutputError,
    Var,
    Workflow,
    WorkflowRun,
)

from tz_ps_conductor.dependencies import get_object_store

_KEPT_STEPS = """\
from enum import Enum
from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field, field_validator
from tz_ps_models import NetworkRef
from tz_ps_workflow import Recovery, step


class Colour(Enum):
    RED = "red"
    BLUE = "blue"


class Summary(BaseModel):
    model_config = ConfigDict(frozen=True)

    count: int
    labels: tuple[str, ...]
    colour: Colour
    base: NetworkRef
    note: str | None


@step(name="kept.summarise", version=1)
def summarise(value: float) -> Summary:
    return Summary(
        count=int(value),
        labels=("gas", "wind"),
        colour=Colour.BLUE,
        base=NetworkRef(project="Demo", name="short-of-supply", version_id="v1"),
        note=None,
    )


@step(name="kept.pair", version=1)
def pair(value: float) -> tuple[float, str]:
    return (value, "kept")


@step(name="kept.add_two", version=1)
def add_two(value: float) -> float:
    return value + 2.0


@step(name="kept.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


class Estimate(BaseModel):
    model_config = ConfigDict(frozen=True)

    cost: float | None


@step(name="kept.no_cost", version=1)
def no_cost(value: float) -> float:
    return float("inf")


@step(name="kept.estimate", version=1)
def estimate(value: float) -> Estimate:
    return Estimate(cost=float("nan"))


class Level(Enum):
    KNOWN = 1.0
    UNKNOWN = float("nan")


@step(name="kept.level", version=1)
def level(value: float) -> Level:
    return Level.UNKNOWN


class Large(BaseModel):
    model_config = ConfigDict(frozen=True)

    x: int
    y: int = 0


class Small(BaseModel):
    model_config = ConfigDict(frozen=True)

    x: int


@step(name="kept.small", version=1)
def small(value: float) -> Large | Small:
    return Small(x=1)


class Counts(BaseModel):
    model_config = ConfigDict(frozen=True)

    a: int


@step(name="kept.counts", version=1)
def counts(value: float) -> dict[str, int] | Counts:
    return Counts(a=1)


@step(name="kept.count_table", version=1)
def count_table(value: float) -> dict[str, int] | Counts:
    return {"a": 1}


class Aliased(BaseModel):
    model_config = ConfigDict(frozen=True)

    cost_mw: float = Field(alias="costMw")


@step(name="kept.aliased", version=1)
def aliased(value: float) -> Aliased:
    return Aliased(costMw=value)


class Doubled(BaseModel):
    model_config = ConfigDict(frozen=True)

    x: float

    @field_validator("x")
    @classmethod
    def double(cls, x: float) -> float:
        return x * 2


@step(name="kept.doubled", version=1)
def doubled(value: float) -> Doubled:
    return Doubled(x=value)


@step(name="kept.pairs", version=1)
def pairs(value: float) -> dict[tuple[int, int], float]:
    return {(1, 2): value}


@step(name="kept.fail", version=1)
def fail(value: float) -> float:
    raise RuntimeError("the cost table is missing")


class Base(BaseModel):
    model_config = ConfigDict(frozen=True)

    x: int


class Child(Base):
    y: int = 5


class Holder(BaseModel):
    model_config = ConfigDict(frozen=True)

    inner: Base


@step(name="kept.child", version=1)
def child(value: float) -> Base:
    return Child(x=1)


@step(name="kept.held_child", version=1)
def held_child(value: float) -> Holder:
    return Holder(inner=Child(x=1))


@step(name="kept.local_child", version=1)
def local_child(value: float) -> Base:
    class Local(Base):
        pass

    return Local(x=1)


T = TypeVar("T")


class Tagged(Base, Generic[T]):
    tag: T


@step(name="kept.tagged", version=1)
def tagged(value: float) -> Base:
    return Tagged[int](x=1, tag=2)


@step(name="kept.held_tagged", version=1)
def held_tagged(value: float) -> Holder:
    return Holder(inner=Tagged[int](x=1, tag=2))


@step(name="kept.declared_tagged", version=1)
def declared_tagged(value: float) -> Tagged[int]:
    return Tagged[int](x=1, tag=2)
"""


@pytest.fixture
def kept(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "kept-steps", {"kept_steps.steps": _KEPT_STEPS}, {"kept": "kept_steps.steps"}
    )
    return importlib.import_module("kept_steps.steps")


def _run_steps(*steps: tuple[str, Callable[..., object]]) -> WorkflowRun:
    workflow = Workflow("kept").add_variable("start", float)
    for step_id, function in steps:
        workflow.add_step(step_id, function, Var("start"))
    return get_finished_run(workflow.run(project=RUN_PROJECT, start=3.0))


def test_a_recorded_model_reads_back_as_the_step_returned_it(kept: types.ModuleType) -> None:
    run = _run_steps(("summarise", kept.summarise))

    output = run.get_step_output("summarise")

    assert output == kept.Summary(
        count=3,
        labels=("gas", "wind"),
        colour=kept.Colour.BLUE,
        base=NetworkRef(project="Demo", name="short-of-supply", version_id=VersionId("v1")),
        note=None,
    )


@pytest.mark.parametrize(
    ("step_name", "build_expected"),
    [
        ("small", lambda kept: kept.Small(x=1)),
        ("counts", lambda kept: kept.Counts(a=1)),
        ("count_table", lambda kept: {"a": 1}),
    ],
    ids=["model-in-model-union", "model-in-dict-union", "dict-in-dict-union"],
)
def test_a_recorded_member_of_a_union_reads_back_as_the_member_the_step_returned(
    kept: types.ModuleType,
    step_name: str,
    build_expected: Callable[[types.ModuleType], object],
) -> None:
    run = _run_steps(("answer", getattr(kept, step_name)))

    output = run.get_step_output("answer")

    assert output == build_expected(kept)


@pytest.mark.parametrize(
    ("step_name", "build_expected"),
    [
        ("child", lambda kept: kept.Child(x=1)),
        ("held_child", lambda kept: kept.Holder(inner=kept.Child(x=1))),
    ],
    ids=["return-type", "model-field"],
)
def test_a_recorded_subclass_of_the_declared_model_reads_back_as_the_subclass(
    kept: types.ModuleType,
    step_name: str,
    build_expected: Callable[[types.ModuleType], object],
) -> None:
    run = _run_steps(("answer", getattr(kept, step_name)))

    output = run.get_step_output("answer")

    assert output == build_expected(kept)
    assert type(output) is type(build_expected(kept))


def test_a_recorded_class_defined_in_a_function_is_unreadable(kept: types.ModuleType) -> None:
    run = _run_steps(("answer", kept.local_child))

    with pytest.raises(UnreadableOutputError, match="Local"):
        run.get_step_output("answer")


@pytest.mark.parametrize(
    "class_name",
    ["kept_steps.steps.Small", "kept_steps.missing.Child", "no_such_package.Child"],
    ids=["not-a-subclass", "missing-attribute", "missing-module"],
)
def test_a_record_that_names_a_class_outside_the_declared_type_is_unreadable(
    kept: types.ModuleType, class_name: str
) -> None:
    # Arrange
    run = _run_steps(("answer", kept.child))
    _set_recorded_class_name(run, "answer", class_name)

    # Act / Assert
    with pytest.raises(UnreadableOutputError, match=class_name):
        run.get_step_output("answer")


@pytest.mark.parametrize("step_name", ["tagged", "held_tagged"], ids=["return-type", "model-field"])
def test_a_recorded_step_that_answers_an_undeclared_parametrised_generic_model_fails(
    kept: types.ModuleType, step_name: str
) -> None:
    run = _run_steps(("answer", getattr(kept, step_name)))

    (record,) = run.list_step_statuses()
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert (record.status, record.error_type) == (StepStatus.FAILED, "UnsupportedValueError")


def test_a_recorded_parametrised_generic_model_that_the_step_declares_reads_back(
    kept: types.ModuleType,
) -> None:
    run = _run_steps(("answer", kept.declared_tagged))

    output = run.get_step_output("answer")

    assert output == kept.Tagged[int](x=1, tag=2)
    assert type(output) is kept.Tagged[int]


def _set_recorded_class_name(run: WorkflowRun, step_key: str, class_name: str) -> None:
    key = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/output.json")
    object_store = get_object_store()
    with object_store.open_for_read_seekable(key) as stream:
        record = json.loads(stream.read())
    record["value"]["model"]["class"] = class_name
    with object_store.open_for_write(key) as stream:
        stream.write(json.dumps(record).encode("utf-8"))


_ENDING_IMPORTS = {
    "an exit": (
        "raise SystemExit(3)\n",
        WorkflowRunStatus.FAILED,
        (StepStatus.FAILED, "SystemExit"),
    ),
    "a cancel": (
        "import asyncio\n\nraise asyncio.CancelledError()\n",
        WorkflowRunStatus.CANCELLED,
        (StepStatus.CANCELLED, None),
    ),
}


@pytest.mark.filterwarnings("error::pytest.PytestUnhandledThreadExceptionWarning")
@pytest.mark.parametrize("case", sorted(_ENDING_IMPORTS))
def test_a_reused_output_whose_class_module_exits_or_cancels_ends_its_row_and_the_run(
    kept: types.ModuleType, install_step_package: Callable[..., None], case: str
) -> None:
    # Arrange
    source, run_status, row = _ENDING_IMPORTS[case]
    install_step_package("ending-models", {"ending_models": source}, {})
    workflow = (
        Workflow("kept")
        .add_variable("start", float)
        .add_step("answer", kept.child, Var("start"))
        .add_step("next", kept.add_one, Var("start"))
    )
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=3.0))
    _set_recorded_class_name(earlier, "answer", "ending_models.Child")

    # Act
    again = get_finished_run(workflow.run_from(earlier, "next"))

    # Assert
    assert again.get_status().status is run_status
    assert [
        (record.step_key, record.status, record.error_type) for record in again.list_step_statuses()
    ] == [("answer", *row)]


def test_a_recorded_model_with_an_aliased_field_reads_back(kept: types.ModuleType) -> None:
    run = _run_steps(("aliased", kept.aliased))

    assert run.get_step_output("aliased") == kept.Aliased(costMw=3.0)


def test_a_recorded_model_does_not_run_its_field_validator_again(kept: types.ModuleType) -> None:
    run = _run_steps(("doubled", kept.doubled))

    output = run.get_step_output("doubled")

    assert output == kept.Doubled.model_construct(x=6.0)


def test_a_recorded_tuple_reads_back_as_a_tuple(kept: types.ModuleType) -> None:
    run = _run_steps(("pair", kept.pair))

    assert run.get_step_output("pair") == (3.0, "kept")


def test_a_recorded_output_is_kept_under_the_run_and_its_step_key(
    kept: types.ModuleType,
) -> None:
    run = _run_steps(("pair", kept.pair))

    key = ObjectKey(f"workflow-run/{run.run_id}/pair/recorded/output.json")
    assert get_object_store().exists(key)


def test_the_output_of_a_step_in_a_pass_is_read_by_its_step_key(kept: types.ModuleType) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("add", kept.add_two, LoopInput())
        .set_finished_when(Output("add") > 100.0, value=Output("add"))
    )
    workflow = (
        Workflow("kept")
        .add_variable("start", float)
        .add_step("first", kept.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=3)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert [run.get_step_output(f"count/{number}/add") for number in (1, 2, 3)] == [4.0, 6.0, 8.0]


@pytest.mark.parametrize(
    "step_key", ["add", "fail", "nothing"], ids=["recomputed", "failed", "unknown"]
)
def test_a_step_that_kept_no_output_has_no_recorded_output(
    kept: types.ModuleType, step_key: str
) -> None:
    run = _run_steps(("add", kept.add_one), ("fail", kept.fail))

    with pytest.raises(StepOutputNotRecordedError, match=repr(step_key)):
        run.get_step_output(step_key)


@pytest.mark.parametrize(
    "step_name", ["no_cost", "estimate", "level"], ids=["float", "model-field", "enum-member"]
)
def test_a_recorded_step_that_answers_a_number_that_is_not_finite_fails(
    kept: types.ModuleType, step_name: str
) -> None:
    run = _run_steps(("answer", getattr(kept, step_name)))

    (record,) = run.list_step_statuses()
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert (record.status, record.error_type) == (StepStatus.FAILED, "UnsupportedValueError")


def test_a_recorded_step_that_answers_a_tuple_dict_key_fails(kept: types.ModuleType) -> None:
    run = _run_steps(("answer", kept.pairs))

    (record,) = run.list_step_statuses()
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert (record.status, record.error_type) == (StepStatus.FAILED, "UnsupportedValueError")
