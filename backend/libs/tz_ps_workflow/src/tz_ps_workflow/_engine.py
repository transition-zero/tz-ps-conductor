from __future__ import annotations

import asyncio
import contextvars
import logging
import threading
from collections.abc import Awaitable, Callable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Final, cast

from tz_ps_models import WorkflowRunStatus
from tz_ps_ports import StepRecorder

from tz_ps_workflow._feasibility import FeasibilityReport
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._step_definition import Recovery, StepDefinition
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow.errors import StepExitedError, StepOutsideRunError

logger = logging.getLogger(__name__)


class PassLimitReachedError(Exception):
    """A loop at its pass limit with ``OnLimit.STOP`` raises it, and the run then ends as not
    converged."""


@dataclass(frozen=True)
class StepInvocation:
    function: Callable[..., object]
    definition: StepDefinition
    step_id: str
    arguments: tuple[object, ...]
    keywords: Mapping[str, object]


@dataclass(frozen=True)
class CurrentStep:
    workflow_run_id: str
    step_key: str
    solve_params: SolveParamsByFramework


@dataclass(frozen=True)
class EngineRun:
    """What the engine needs to run one workflow run: ``entry`` is the generated module's
    entry function, and ``values`` are the arguments it is called with."""

    run_id: str
    recorder: StepRecorder
    report: RunReport
    outputs: StepOutputs
    entry: Callable[..., object]
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework


@dataclass(frozen=True)
class _ActiveRun:
    run_id: str
    recorder: StepRecorder
    report: RunReport
    outputs: StepOutputs
    solve_params: SolveParamsByFramework
    loop: asyncio.AbstractEventLoop

    def run_step_from_module(self, invocation: StepInvocation, step_key: str) -> object:
        """Called on the thread that runs the generated module, never on the loop."""
        running = asyncio.run_coroutine_threadsafe(self._run_step(invocation, step_key), self.loop)
        return running.result()

    async def _run_step(self, invocation: StepInvocation, step_key: str) -> object:
        """The store gets the batch of statuses when a RECORD step starts and ends, so it
        shows a long step as running."""
        _CURRENT_STEP.set(CurrentStep(self.run_id, step_key, self.solve_params))
        keeping = self._build_keeping(invocation.definition)
        self.report.record_step_started(step_key)
        try:
            await keeping.write_steps()
            output = await self._run_through_recorder(step_key, invocation)
            await keeping.write_output(step_key, output)
        except asyncio.CancelledError:
            self.report.record_step_cancelled(step_key)
            raise
        except Exception as error:
            self.report.record_step_failed(step_key, error)
            await keeping.write_steps()
            raise
        except BaseException as error:
            self.report.record_step_failed(step_key, error)
            message = f"the step {step_key!r} raised {type(error).__name__}: {error}"
            raise StepExitedError(message) from error
        self._record_step_ended(step_key, output)
        await keeping.write_steps()
        return output

    def _build_keeping(self, definition: StepDefinition) -> _StepKeeping:
        if definition.recovery is Recovery.RECORD:
            return _StepKeeping(self._write_steps, self._write_output)
        return _StepKeeping(_write_no_steps, _write_no_output)

    async def _write_steps(self) -> None:
        await asyncio.to_thread(self.report.write_steps)

    async def _write_output(self, step_key: str, output: object) -> None:
        await asyncio.to_thread(self.outputs.write_output, step_key, output)

    def _record_step_ended(self, step_key: str, output: object) -> None:
        if isinstance(output, FeasibilityReport) and not output.is_feasible:
            self.report.record_step_infeasible(step_key, output.detail)
        else:
            self.report.record_step_succeeded(step_key)

    async def _run_through_recorder(self, step_key: str, invocation: StepInvocation) -> object:
        function, arguments, keywords = (
            invocation.function,
            invocation.arguments,
            invocation.keywords,
        )
        if invocation.definition.is_async:
            awaited = cast(Callable[..., Awaitable[object]], function)
            return await self.recorder.run_async_step(step_key, awaited, *arguments, **keywords)
        # Off the loop, because a recorder may block, and DBOS refuses its sync form on a loop.
        return await asyncio.to_thread(
            self.recorder.run_step, step_key, function, *arguments, **keywords
        )


@dataclass(frozen=True)
class _StepKeeping:
    """What the engine writes for one step, by its recovery."""

    write_steps: Callable[[], Awaitable[None]]
    write_output: Callable[[str, object], Awaitable[None]]


async def _write_no_steps() -> None:
    """A RECOMPUTE step leaves its status in the batch, for the next write."""


async def _write_no_output(step_key: str, output: object) -> None:
    """A RECOMPUTE step runs again on a replay, so it keeps no output."""


_ACTIVE_RUN: Final[ContextVar[_ActiveRun]] = ContextVar("tz_ps_workflow_active_run")
_CURRENT_STEP: Final[ContextVar[CurrentStep]] = ContextVar("tz_ps_workflow_current_step")
# The key of the pass that the generated module runs, with its trailing "/".
_PASS_KEY: Final[ContextVar[str]] = ContextVar("tz_ps_workflow_pass_key", default="")


def run_in_worker_thread(run: EngineRun) -> None:
    """Runs ``run`` on an event loop of its own, in a thread of its own, and returns at once.
    The thread starts in a copy of the caller's context, so what the caller set reaches every
    step."""
    context = contextvars.copy_context()
    thread = threading.Thread(
        target=context.run,
        args=(asyncio.run, _run_entry(run)),
        name=f"workflow-run-{run.run_id}",
        daemon=True,
    )
    thread.start()


def run_step_of_active_run(invocation: StepInvocation) -> object:
    active = _get_active_run(f"the call of the step {invocation.step_id!r}")
    return active.run_step_from_module(invocation, build_step_key(invocation.step_id))


def get_active_report(caller: str) -> RunReport:
    return _get_active_run(caller).report


def build_step_key(step_id: str) -> str:
    """One part for each loop around the step, as ``outer/2/inner/3/solve``."""
    return f"{_PASS_KEY.get()}{step_id}"


@contextmanager
def set_pass_key(loop_key: str, pass_number: int) -> Iterator[None]:
    """For the ``with`` block alone; the key of the pass around it comes back after."""
    token = _PASS_KEY.set(f"{loop_key}/{pass_number}/")
    try:
        yield
    finally:
        _PASS_KEY.reset(token)


def _get_active_run(caller: str) -> _ActiveRun:
    try:
        return _ACTIVE_RUN.get()
    except LookupError:
        raise StepOutsideRunError(
            f"{caller} passes an id, which a workflow run's module does, but no run is active; "
            "run the workflow with Workflow.run"
        ) from None


def get_current_step() -> CurrentStep:
    try:
        return _CURRENT_STEP.get()
    except LookupError:
        raise StepOutsideRunError("this step runs only as a step of a workflow run") from None


async def _run_entry(run: EngineRun) -> None:
    active = _ActiveRun(
        run.run_id,
        run.recorder,
        run.report,
        run.outputs,
        run.solve_params,
        asyncio.get_running_loop(),
    )
    _ACTIVE_RUN.set(active)
    status = WorkflowRunStatus.FAILED
    try:
        status = await _run_module(run)
    except asyncio.CancelledError:
        status = WorkflowRunStatus.CANCELLED
        logger.warning("workflow run %s was cancelled", run.run_id)
    except BaseException as error:
        logger.warning("workflow run %s failed: %s: %s", run.run_id, type(error).__name__, error)
    finally:
        # Ended whatever escapes, or an await of the run never returns.
        await asyncio.to_thread(run.report.record_run_ended, status)


async def _run_module(run: EngineRun) -> WorkflowRunStatus:
    try:
        await asyncio.to_thread(run.report.record_run_started)
        await asyncio.to_thread(run.entry, **run.values)
    except PassLimitReachedError as reached:
        logger.info("workflow run %s did not converge: %s", run.run_id, reached)
        return WorkflowRunStatus.NOT_CONVERGED
    except Exception as error:
        logger.warning("workflow run %s failed: %s: %s", run.run_id, type(error).__name__, error)
        return WorkflowRunStatus.FAILED
    return WorkflowRunStatus.SUCCEEDED
