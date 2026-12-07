from __future__ import annotations

import asyncio
import functools
import logging
import math
import operator
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated, ClassVar, Final

from pydantic import BaseModel, ConfigDict, JsonValue
from tz_ps_datawarehouse import IdempotencyConflictError, WorkflowRunStore
from tz_ps_models import (
    AuthoringStep,
    ComponentModel,
    FailureReason,
    HandoverKeys,
    NetworkRef,
    Outcome,
    UnpinnedNetworkError,
)
from tz_ps_models.values import is_series_value
from tz_ps_runner import RunFinishedError, RunWritingResultsError, SolveRun

from tz_ps_conductor import ComponentHandle, Network, Project
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._constraints import (
    ConstraintBound,
    build_constraint,
    find_constraint_index,
    get_bound,
    get_constraint_index,
)
from tz_ps_workflow._engine import (
    CurrentStep,
    RunCancelledError,
    get_current_step,
    run_in_a_thread,
)
from tz_ps_workflow._expressions import OneNumberOver, calculate_one_number
from tz_ps_workflow._feasibility import FeasibilityReport
from tz_ps_workflow._run_solve_params import build_step_solve_params
from tz_ps_workflow._solve_handovers import (
    SolveHandovers,
    build_solve_handovers,
    discard_solve_handover,
)
from tz_ps_workflow._step import step
from tz_ps_workflow._step_definition import Recovery
from tz_ps_workflow._step_saves import SaveTarget, record_step_save, save_step_network
from tz_ps_workflow._year_steps import (
    build_carried_copies,
    build_network_copy,
    get_timesteps_in_year,
    parse_timestep_year,
    validate_build_years_framework,
    validate_new_components,
)
from tz_ps_workflow.errors import (
    AttributeHasSeriesError,
    CheckFailedError,
    DuplicateConstraintError,
    InvalidOperandError,
    MissingArgumentError,
    SolveFailedError,
    UnsetAttributeError,
)

logger = logging.getLogger(__name__)

_SAVE_TITLE: Final = "workflow save"

# How often a solve step looks for a cancel of its run while it waits.
_CANCEL_POLL_SECONDS: Final = 1.0


@dataclass(frozen=True)
class Set(AttributeChange):
    """Works on an unset attribute too."""

    operand_type: ClassVar[object] = bool | int | float | str | None


@dataclass(frozen=True)
class Add(AttributeChange):
    operand_type: ClassVar[object] = float


@dataclass(frozen=True)
class Scale(AttributeChange):
    operand_type: ClassVar[object] = float


_OPERATIONS: Final[dict[type[AttributeChange], Callable[[float, float], float]]] = {
    Add: operator.add,
    Scale: operator.mul,
}


class OnInfeasible(StrEnum):
    FAIL = "fail"
    CONTINUE = "continue"


class ComponentId(BaseModel):
    model_config = ConfigDict(frozen=True)

    component_type: str
    name: str


class SolveResult(FeasibilityReport):
    """``network`` is the solved network, or the input network with the status
    ``infeasible``. The solver log stays in the run store, under ``run_id``."""

    objective: float | None
    run_id: str
    network: Network


@step(
    name="workflow.load",
    version=1,
    label="Load",
    group="Storage",
    description="Reads one saved version of a network from its project.",
)
def load(version: NetworkRef) -> Network:
    """A run pins a network variable when it starts, so a reference with no version comes
    from a step, and would read whatever is current when this step runs."""
    if version.version_id is None:
        raise UnpinnedNetworkError(
            f"load names {version.name!r} with no version; give it a version, or pass it in a "
            "network variable, which a run pins when it starts"
        )
    return Project.get(version.project).get_network(version.name, version_id=version.version_id)


@step(
    name="workflow.check",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Check",
    group="Model",
    description="Stops the run when the network has no component of the given type and name.",
)
def check_predicate(net: Network, has_component: ComponentId) -> Network:
    component_type, name = has_component.component_type, has_component.name
    if net.find_component(component_type, name) is None:
        raise CheckFailedError(f"the network {net.name!r} has no {component_type} {name!r}")
    return net


@step(
    name="workflow.change",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Change",
    group="Model",
    description=(
        "Sets, adds to or multiplies one or more values of one component, but not a time series."
    ),
)
def update_component(
    net: Network, component_type: str, name: str, **attributes: Set | Add | Scale
) -> Network:
    """Changes static values only. An unset attribute takes Set, and never Add or Scale."""
    if not attributes:
        raise MissingArgumentError(f"the change of {component_type} {name!r} names no attribute")
    handle = net.get_component_handle(component_type, name)
    handle.set(
        **{
            attribute: _build_changed_value(handle, attribute, changed)
            for attribute, changed in attributes.items()
        }
    )
    return net


@step(
    name="workflow.add_constraint",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Add constraint",
    group="Model",
    description="Adds a custom constraint to the network.",
)
def add_constraint(net: Network, name: str, expression: str, description: str = "") -> Network:
    """The solve checks the expression, as it checks a constraint that the network holds."""
    index = find_constraint_index(net.constraints, name)
    if index is not None:
        raise DuplicateConstraintError(
            f"the network {net.name!r} holds the constraint {net.constraints[index].name!r}, and "
            "constraint names ignore case"
        )
    net.constraints = [*net.constraints, build_constraint(name, expression, description)]
    return net


@step(
    name="workflow.update_constraint",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Change constraint",
    group="Model",
    description="Sets, adds to or multiplies the number alone on one side of a custom constraint.",
)
def update_constraint(net: Network, name: str, bound: Set | Add | Scale) -> Network:
    """Leaves the text outside the bound as the modeller wrote it."""
    constraints = list(net.constraints)
    index = get_constraint_index(constraints, name)
    old_bound = get_bound(constraints[index], index)
    constraints[index] = old_bound.build_changed_constraint(_calculate_bound(old_bound, bound))
    net.constraints = constraints
    return net


@step(
    name="workflow.remove_constraint",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Remove constraint",
    group="Model",
    description="Removes a custom constraint from the network.",
)
def remove_constraint(net: Network, name: str) -> Network:
    constraints = list(net.constraints)
    del constraints[get_constraint_index(constraints, name)]
    net.constraints = constraints
    return net


@step(
    name="workflow.list_years",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="List years",
    group="Model",
    description="Gives each calendar year of the network's time axis, in the order of the axis.",
)
def list_years(net: Network) -> tuple[int, ...]:
    validate_build_years_framework(net.framework)
    return tuple(dict.fromkeys(parse_timestep_year(timestep) for timestep in net.timesteps))


@step(
    name="workflow.slice_year",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Slice year",
    group="Model",
    description=(
        "Gives a new network that holds only the timesteps of one calendar year, and no fixed "
        "asset whose life does not include that year."
    ),
)
def slice_year(net: Network, year: int) -> Network:
    """Leaves ``net`` as it is, because the carry of the same pass reads it later."""
    framework = validate_build_years_framework(net.framework)
    kept = get_timesteps_in_year(net, year)
    sliced = build_network_copy(net)
    sliced.slice_timesteps(kept)
    for retired in framework.list_retired_assets(sliced.model, year):
        sliced.remove_component(retired.component_type, retired.name)
    return sliced


@step(
    name="workflow.add_built_assets",
    version=1,
    recovery=Recovery.RECOMPUTE,
    label="Add built assets",
    group="Model",
    description=(
        "Adds to the network a fixed copy of each asset that the solve of one year built, named "
        "for the year, with the capacity that it built and that year as its build year."
    ),
)
def add_built_assets(net: Network, solved: Network, year: int) -> Network:
    """Changes ``net`` in place. Each copy takes its series from ``net``, so it holds a value for
    each timestep of the axis of ``net``. Adds nothing when ``net`` holds the name of a copy."""
    framework = validate_build_years_framework(net.framework)
    carried_assets = framework.build_carried_assets(solved.model, year)
    copies = build_carried_copies(net, carried_assets, year)
    validate_new_components(net, copies)
    for copy in copies:
        net.add_component(copy)
    return net


@step(
    name="workflow.calculate",
    version=1,
    label="Calculate",
    group="Calculate",
    description="Works out one number from an expression over a solved network.",
)
def calculate(net: Network, expression: Annotated[str, OneNumberOver("net")]) -> float:
    return calculate_one_number(net, expression)


@step(
    name="workflow.solve",
    version=1,
    label="Solve",
    group="Model",
    description=(
        "Solves the network and gives the solved network and its objective. A failed solve "
        "stops the run, except an infeasible solve when on_infeasible is CONTINUE."
    ),
)
async def solve(
    net: Network,
    on_infeasible: OnInfeasible = OnInfeasible.FAIL,
    params: dict[str, JsonValue] | None = None,
) -> SolveResult:
    """``OnInfeasible.CONTINUE`` answers an infeasible solve as a result. Every other failed
    solve fails the step, whatever ``on_infeasible`` says. An option ``params`` leaves
    unchosen takes the run's solve params for the network's framework."""
    current = get_current_step()
    handovers = build_solve_handovers(current)
    solve_params = await run_in_a_thread(
        current.workflow_run_id,
        functools.partial(
            build_step_solve_params, current.solve_params, net.framework_name, params or {}
        ),
    )
    run_id, outcome = await _run_solve(net, handovers, solve_params, current)
    try:
        result = await run_in_a_thread(
            current.workflow_run_id,
            functools.partial(
                _build_solve_result, run_id, outcome, handovers.target, on_infeasible
            ),
        )
    except SolveFailedError:
        # Only a failed solve: a replay of any other error reads the target of a solve that ran.
        await run_in_a_thread(
            current.workflow_run_id,
            functools.partial(discard_solve_handover, handovers.target, current.object_store),
        )
        raise
    finally:
        # A replay gets the same solve run through the idempotency key, so it needs no input.
        await run_in_a_thread(
            current.workflow_run_id,
            functools.partial(discard_solve_handover, handovers.input, current.object_store),
        )
    return result


async def _run_solve(
    net: Network, handovers: SolveHandovers, params: dict[str, JsonValue], current: CurrentStep
) -> tuple[str, Outcome]:
    submit = functools.partial(
        net.solve_into_handover,
        input=handovers.input,
        params=params,
        idempotency_key=handovers.idempotency_key,
    )
    try:
        run = await run_in_a_thread(
            current.workflow_run_id, functools.partial(submit, target=handovers.target)
        )
    except IdempotencyConflictError:
        # A process from before a solve's target named run values submitted this step's run.
        run = await run_in_a_thread(
            current.workflow_run_id,
            functools.partial(submit, target=handovers.target_without_run_values),
        )
    try:
        await _solve_unless_cancelled(run, current)
    except RunCancelledError:
        # Frees the input now rather than at the step output sweep, as the path that
        # answers does: the runner's own cancel frees the objects under `handover/` alone,
        # and a cancelled job's publish writes no target.
        await run_in_a_thread(
            current.workflow_run_id,
            functools.partial(discard_solve_handover, handovers.input, current.object_store),
        )
        raise
    outcome = run.find_outcome()
    # Awaiting a run returns once it has an outcome.
    assert outcome is not None
    return run.run_id, outcome


@step(
    name="workflow.save",
    version=1,
    label="Save",
    group="Storage",
    description=(
        "Writes the network to a project. Name exactly one of as_new_version_of, a network "
        "the project holds, and as_new_network, a network it does not."
    ),
)
def save(
    net: Network,
    *,
    as_new_version_of: NetworkRef | None = None,
    as_new_network: NetworkRef | None = None,
    title: str = _SAVE_TITLE,
) -> NetworkRef:
    """``as_new_version_of`` follows the rule of a run's save: the version becomes current
    only while the version it names is still current. Answers the version it saved."""
    current = get_current_step()
    authored_by = AuthoringStep(workflow_run_id=current.workflow_run_id, step_key=current.step_key)
    target = SaveTarget(as_new_version_of, as_new_network, title)
    saved = save_step_network(net, target, authored_by, Project.build_default_factory())
    _record_the_save_of_a_step(saved, authored_by, current.workflow_run_store)
    return saved


def _record_the_save_of_a_step(
    saved: NetworkRef, authored_by: AuthoringStep, store: WorkflowRunStore
) -> None:
    """A row that cannot be written is logged, never raised: the version is already in the
    warehouse, and a failed step would leave that version with a save that nothing can
    record afterwards."""
    try:
        record_step_save(saved, authored_by, store)
    except Exception as error:
        logger.warning(
            "the workflow run %s saved %r with no recorded save: %s",
            authored_by.workflow_run_id,
            saved.name,
            error,
        )


async def _solve_unless_cancelled(run: SolveRun, current: CurrentStep) -> None:
    """Waits for the network run, and cancels it when the workflow run is cancelled (decision
    6 of #1439)."""
    solving = asyncio.ensure_future(run)
    try:
        while True:
            await asyncio.wait({solving}, timeout=_CANCEL_POLL_SECONDS)
            if solving.done():
                await solving
                return
            if not await run_in_a_thread(
                current.workflow_run_id, functools.partial(_is_cancel_requested, current)
            ):
                continue
            # Raises when the run takes the cancel, and answers True when it refuses it and
            # keeps its result.
            if await _cancel_the_solve(solving, run, current):
                return
    finally:
        # ``asyncio.wait`` does not stop the task it watches, so a cancel of this step from
        # outside, such as a take-over, would leave the solve task polling the runner.
        solving.cancel()


def _is_cancel_requested(current: CurrentStep) -> bool:
    """The read reaches the workflow run store, so a failed read answers False: a store that
    cannot answer must not fail a step whose solve still runs, because the solve would then
    run on with nothing to take its result. The next poll reads the cancel again."""
    try:
        return current.is_cancel_requested()
    except Exception:
        logger.warning(
            "could not read whether the run of the step %r is cancelled",
            current.step_key,
            exc_info=True,
        )
        return False


async def _cancel_the_solve(
    solving: Awaitable[SolveRun], run: SolveRun, current: CurrentStep
) -> bool:
    """Cancels the network run and raises, so the step reads cancelled and the run ends
    cancelled. A run that refuses the cancel runs to its end and keeps its result, and the
    run stops before the next step (decision 6 of #1439). A run refuses when it began to
    write its results, and when it finished between the last check and this call.

    Answers whether the step is done with the solve. False says the cancel could not be
    asked for: ``Runner.cancel`` records the cancel before it stops the work, so a store
    that cannot answer would end the step, and the run, as failed while the solve kept
    running. The step keeps the solve, and the next poll asks again, which is safe because
    a run already cancelled is left as it is."""
    step_key = current.step_key
    try:
        await run_in_a_thread(current.workflow_run_id, run.cancel)
    except (RunWritingResultsError, RunFinishedError) as refusal:
        logger.info("the run refused the cancel, so its result stands: %s", refusal)
        await solving
        return True
    except Exception:
        logger.warning("could not cancel the run of the step %r", step_key, exc_info=True)
        return False
    await _run_the_cancelled_solve_to_its_end(solving, step_key)
    raise RunCancelledError(f"the run was cancelled while the step {step_key!r} was solving")


async def _run_the_cancelled_solve_to_its_end(solving: Awaitable[SolveRun], step_key: str) -> None:
    """The cancel is recorded and stands, so a failure to read the end of the cancelled run
    must not end the step, and the run, as failed."""
    try:
        await solving
    except Exception:
        logger.exception("the cancelled solve of the step %r did not report its end", step_key)


def _build_solve_result(
    run_id: str, outcome: Outcome, target: HandoverKeys, on_infeasible: OnInfeasible
) -> SolveResult:
    if outcome.is_success:
        solved = Network.load_handover(target)
        objective = _find_objective(solved)
        return SolveResult(
            is_feasible=True, detail=None, objective=objective, run_id=run_id, network=solved
        )
    if (
        outcome.failure_reason is FailureReason.INFEASIBLE
        and on_infeasible is OnInfeasible.CONTINUE
    ):
        unsolved = Network.load_handover(target)
        return SolveResult(
            is_feasible=False,
            detail=outcome.detail,
            objective=None,
            run_id=run_id,
            network=unsolved,
        )
    reason = outcome.failure_reason or FailureReason.UNKNOWN
    raise SolveFailedError(f"the solve run {run_id!r} failed as {reason.value}: {outcome.detail}")


def _find_objective(solved: Network) -> float | None:
    objective = float(solved.objective)
    return objective if math.isfinite(objective) else None


def _build_changed_value(
    handle: ComponentHandle[ComponentModel], attribute: str, changed: AttributeChange
) -> object:
    held = handle.find_value(attribute)
    component = handle.component
    if is_series_value(held):
        raise AttributeHasSeriesError(
            f"{component.component_type} {component.name!r} holds a time series in "
            f"{attribute!r}, and change changes static values only"
        )
    # handle.set refuses an attribute that the component type does not declare.
    if isinstance(changed, Set) or not type(component).can_hold_attribute(attribute):
        return changed.value
    if not (isinstance(held, float | int) and math.isfinite(held)):
        raise UnsetAttributeError(
            f"{component.component_type} {component.name!r} holds no finite number in "
            f"{attribute!r} for {type(changed).__name__} to change; give it one with Set"
        )
    return _OPERATIONS[type(changed)](held, _get_operand(changed))


def _calculate_bound(old_bound: ConstraintBound, changed: AttributeChange) -> float:
    operand = _get_operand(changed)
    if isinstance(changed, Set):
        return operand
    bound = _OPERATIONS[type(changed)](old_bound.value, operand)
    if not math.isfinite(bound):
        raise InvalidOperandError(
            f"{changed!r} gives {bound} as the bound of the constraint {old_bound.name!r}, and a "
            "bound is a finite number"
        )
    return bound


def _get_operand(changed: AttributeChange) -> float:
    operand = _find_float(changed.value)
    if operand is None or not math.isfinite(operand):
        raise InvalidOperandError(f"{changed!r} holds no finite number")
    return operand


def _find_float(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    try:
        return float(value)
    except OverflowError:
        return None
