from __future__ import annotations

import math
from collections.abc import Iterator, Mapping
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Final

from pydantic import AfterValidator, BaseModel, ConfigDict, JsonValue, model_validator

from tz_ps_models.errors import InvalidSolveParamsError, SolveParamFailure
from tz_ps_models.types import StorableText, validate_storable_text

CANCEL_REQUESTED_NOTE: Final = "cancel requested"

_NON_FINITE_MESSAGE: Final = "is not a finite number"


class WorkflowRunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"
    STOPPED = "stopped"

    @property
    def is_terminal(self) -> bool:
        return self not in {WorkflowRunStatus.QUEUED, WorkflowRunStatus.RUNNING}


class StepStatus(StrEnum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    INFEASIBLE = "infeasible"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"
    STOPPED = "stopped"
    REUSED = "reused"


def _validate_storable_item(item: JsonValue) -> JsonValue:
    _validate_storable_json(item)
    return item


class StepRecord(BaseModel):
    """``error_type`` and ``error_message`` are set on a failed step alone, and ``detail``,
    the reason a solve was not feasible, on an infeasible step alone. ``item`` is the item of a
    pass of a loop over a list, as JSON, on the row of that pass alone. ``reused_from_run_id``
    names the run whose recorded output a reused row reads, on a reused row alone."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    step_key: StorableText
    status: StepStatus
    started_at: datetime
    finished_at: datetime | None = None
    error_type: StorableText | None = None
    error_message: StorableText | None = None
    detail: StorableText | None = None
    item: Annotated[JsonValue, AfterValidator(_validate_storable_item)] = None
    reused_from_run_id: StorableText | None = None

    @property
    def reason(self) -> str | None:
        if self.status is StepStatus.FAILED:
            return self.error_message
        return self.detail


def _validate_storable_values(values: Mapping[str, JsonValue]) -> Mapping[str, JsonValue]:
    _validate_storable_json(dict(values))
    return values


def _validate_storable_json(value: JsonValue) -> None:
    if isinstance(value, str):
        validate_storable_text(value)
    elif isinstance(value, list):
        for element in value:
            _validate_storable_json(element)
    elif isinstance(value, dict):
        for key, element in value.items():
            validate_storable_text(key)
            _validate_storable_json(element)


def _validate_storable_solve_params(
    solve_params: Mapping[str, Mapping[str, JsonValue]],
) -> Mapping[str, Mapping[str, JsonValue]]:
    plain: JsonValue = {framework: dict(params) for framework, params in solve_params.items()}
    _validate_storable_json(plain)
    _validate_finite_numbers(plain)
    return solve_params


def _validate_finite_numbers(solve_params: JsonValue) -> None:
    failures = [
        SolveParamFailure(path, _NON_FINITE_MESSAGE)
        for path in _iterate_non_finite_paths(solve_params, "")
    ]
    if failures:
        raise InvalidSolveParamsError(failures)


def _iterate_non_finite_paths(value: JsonValue, path: str) -> Iterator[str]:
    if isinstance(value, float) and not math.isfinite(value):
        yield path
    elif isinstance(value, list):
        for position, element in enumerate(value):
            yield from _iterate_non_finite_paths(element, f"{path}.{position}")
    elif isinstance(value, dict):
        for key, element in value.items():
            yield from _iterate_non_finite_paths(element, f"{path}.{key}" if path else key)


class RequiredStep(BaseModel):
    """A step that a run calls, as the process that started the run had it: ``package`` is
    the distribution whose entry point announced ``module``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: StorableText
    version: int
    module: StorableText
    package: StorableText


def _build_sorted_names(names: tuple[str, ...] | None) -> tuple[str, ...] | None:
    """One order for the names, so two requests that gave the same variables compare equal
    whatever order a caller wrote them in."""
    return None if names is None else tuple(sorted(names))


class WorkflowRunRequest(BaseModel):
    """``code_hash`` is the SHA-256 of the generated module's text, in hex, and ``values``
    holds the value of each variable as JSON. ``steps`` holds the version of each step, which
    the stored module does not. ``solve_params`` holds the run's solve params under the name
    that each framework registers. ``project`` and ``workflow_name`` are ``None`` on a run
    that the store held before it recorded them, and ``workflow_version_id`` is ``None``
    on a run of a workflow that no project stores. ``workflow_first_version_id`` is the
    first version of that stored workflow, which no rename changes, so it keys the guard of
    one live run for each stored workflow; it is ``None`` on a run the store held before it
    recorded it. ``up_to_step_key`` names the step, the
    pass or the loop that the run stops after, and is ``None`` for a run of all its steps.
    ``from_run_id`` and ``from_step_key`` name the earlier run and the step, the pass or the
    loop that a run from a step starts from, and are ``None`` for a run of all its steps.
    ``given_variable_names`` names each variable that the request gave a value for, and is
    ``None`` on a run that the store held before it recorded them. A variable the request
    leaves out takes its default, or the value of the earlier run that a run from a step
    continues, so a retry under one idempotency key compares these names and not the values
    alone."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText | None = None
    workflow_name: StorableText | None = None
    workflow_version_id: StorableText | None = None
    workflow_first_version_id: StorableText | None = None
    code_hash: StorableText
    values: Annotated[Mapping[str, JsonValue], AfterValidator(_validate_storable_values)]
    steps: tuple[RequiredStep, ...] = ()
    solve_params: Annotated[
        Mapping[str, Mapping[str, JsonValue]], AfterValidator(_validate_storable_solve_params)
    ] = {}
    up_to_step_key: StorableText | None = None
    from_run_id: StorableText | None = None
    from_step_key: StorableText | None = None
    given_variable_names: Annotated[
        tuple[StorableText, ...] | None, AfterValidator(_build_sorted_names)
    ] = None

    @model_validator(mode="after")
    def _validate_a_version_names_its_workflow(self) -> WorkflowRunRequest:
        if self.workflow_version_id is not None and None in (self.project, self.workflow_name):
            raise ValueError(
                "a run that names a workflow version names its project and its workflow too"
            )
        if self.workflow_first_version_id is not None and self.workflow_version_id is None:
            raise ValueError("a run that names a workflow's first version names its version too")
        return self


class WorkflowRunState(BaseModel):
    """``note`` says why a run failed where no step's row says it, for example because its
    stored code is not generated code or a condition divides by zero, where a stopped run
    stopped, as ``after 'years/7'``, or what a live run waits for."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    status: WorkflowRunStatus
    note: str | None = None

    def __str__(self) -> str:
        return self.status.value if self.note is None else f"{self.status.value}, {self.note}"


class WorkflowRunRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: StorableText
    request: WorkflowRunRequest
    status: WorkflowRunStatus
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    note: StorableText | None = None
    executor_id: StorableText | None = None
    """The durable executor that runs the run, one for each process."""
    is_cancel_requested: bool = False
    outputs_used_at: datetime | None = None
    """When the run's step outputs were last used: the end of the run, or a read of a preview
    or an output. A live run that was read has one too, so it does not say that the run has
    ended."""
    outputs_deleted_at: datetime | None = None
    """When the sweep deleted the run's step outputs. ``None`` while they are there."""

    @property
    def state(self) -> WorkflowRunState:
        """A live run that a cancel waits on notes it, as ``running, cancel requested``."""
        if self.is_cancel_requested and not self.status.is_terminal:
            return WorkflowRunState(status=self.status, note=CANCEL_REQUESTED_NOTE)
        return WorkflowRunState(status=self.status, note=self.note)
