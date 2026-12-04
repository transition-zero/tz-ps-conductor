from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Awaitable, Callable, Iterator, Mapping
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Final, cast

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import RecordResult, WorkflowRunState, WorkflowRunStatus
from tz_ps_ports import (
    ObjectStore,
    StepNotRecordedError,
    StepRecorder,
    WorkflowRunStoppedError,
)

from tz_ps_workflow._condition_names import ConditionNames
from tz_ps_workflow._feasibility import FeasibilityReport
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._step_definition import Recovery, StepDefinition
from tz_ps_workflow._step_errors import build_recordable_error
from tz_ps_workflow._step_keys import build_pass_key, build_step_key_in_pass
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow.errors import (
    ConditionDivisionByZeroError,
    StepExitedError,
    StepOutsideRunError,
)

logger = logging.getLogger(__name__)


class PassLimitReachedError(Exception):
    """A loop at its pass limit with ``OnLimit.STOP`` raises it, and the run then ends as not
    converged."""


class RunCancelledError(Exception):
    """A step that a cancel of the run comes before raises it, and the run then ends as
    cancelled."""


@dataclass(frozen=True)
class StepInvocation:
    function: Callable[..., object]
    definition: StepDefinition
    step_id: str
    arguments: tuple[object, ...]
    keywords: Mapping[str, object]


@dataclass(frozen=True)
class CurrentStep:
    """``is_cancel_requested`` lets a long step, such as a solve, stop the work it waits on
    (decision 6 of #1439)."""

    workflow_run_id: str
    step_key: str
    solve_params: SolveParamsByFramework
    object_store: ObjectStore
    workflow_run_store: WorkflowRunStore
    is_cancel_requested: Callable[[], bool]


@dataclass(frozen=True)
class EngineModule:
    entry: Callable[..., object]
    conditions: ConditionNames


@dataclass(frozen=True)
class EngineRun:
    """What the engine needs to run one workflow run: ``values`` are the arguments that the
    module's entry function is called with."""

    run_id: str
    recorder: StepRecorder
    report: RunReport
    outputs: StepOutputs
    previews: StepPreviews
    module: EngineModule
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    object_store: ObjectStore
    workflow_run_store: WorkflowRunStore


@dataclass(frozen=True)
class _ActiveRun:
    run_id: str
    recorder: StepRecorder
    report: RunReport
    outputs: StepOutputs
    previews: StepPreviews
    conditions: ConditionNames
    solve_params: SolveParamsByFramework
    object_store: ObjectStore
    workflow_run_store: WorkflowRunStore
    loop: asyncio.AbstractEventLoop

    def run_step_from_module(self, invocation: StepInvocation, step_key: str) -> object:
        """Called on the thread that runs the generated module, never on the loop."""
        _RUNS.validate_not_stopping(self.run_id)
        running = asyncio.run_coroutine_threadsafe(self._run_step(invocation, step_key), self.loop)
        with _RUNS.hold_a_wait(self.run_id, _StepWait(running, invocation.definition)):
            try:
                return running.result()
            except CancelledError:
                # Raises when the stop cancelled this wait, and passes on a step's own
                # cancel, which ends the run as cancelled.
                _RUNS.validate_not_stopping(self.run_id)
                raise

    async def _run_step(self, invocation: StepInvocation, step_key: str) -> object:
        """The store gets the batch of statuses when a RECORD step starts and ends, so it
        shows a long step as running."""
        await self._validate_not_cancelled(step_key)
        _CURRENT_STEP.set(
            CurrentStep(
                self.run_id,
                step_key,
                self.solve_params,
                self.object_store,
                self.workflow_run_store,
                self.report.is_cancel_requested,
            )
        )
        write_steps = self._build_step_writer(invocation.definition)
        self.report.record_step_started(step_key)
        try:
            await write_steps()
            output = await self._run_step_function(step_key, invocation)
        except StepNotRecordedError:
            raise
        except asyncio.CancelledError:
            self.report.record_step_cancelled(step_key)
            raise
        except RunCancelledError:
            # No write here: the run's end writes this record, and a store that failed here
            # would end a cancelled run as failed.
            self.report.record_step_cancelled(step_key)
            raise
        except Exception as error:
            self.report.record_step_failed(step_key, error)
            await write_steps()
            raise
        except BaseException as error:
            self.report.record_step_failed(step_key, error)
            message = f"the step {step_key!r} raised {type(error).__name__}: {error}"
            raise StepExitedError(message) from error
        self._record_step_ended(step_key, output)
        await asyncio.to_thread(self._write_preview, step_key, output)
        await write_steps()
        return self.outputs.normalise_output(step_key, output)

    async def _validate_not_cancelled(self, step_key: str) -> None:
        """A step that runs when the cancel comes keeps its output, and the run stops before
        the next step. The solve step is the exception: it stops the network run it waits on."""
        if await asyncio.to_thread(self.report.is_cancel_requested):
            raise RunCancelledError(f"the run was cancelled before the step {step_key!r}")

    def _build_step_writer(self, definition: StepDefinition) -> Callable[[], Awaitable[None]]:
        if definition.recovery is Recovery.RECORD:
            return self._write_steps
        return _write_no_steps

    async def _write_steps(self) -> None:
        await asyncio.to_thread(self.report.write_steps)

    def _write_preview(self, step_key: str, output: object) -> None:
        """A step that answered must not fail because its preview could not be built or
        written: the run's own record of the output is already whole."""
        try:
            self.previews.write_preview(step_key, output)
        except Exception as error:
            logger.warning("the preview of the step %s was not written: %s", step_key, error)

    def _record_step_ended(self, step_key: str, output: object) -> None:
        if isinstance(output, FeasibilityReport) and not output.is_feasible:
            self.report.record_step_infeasible(step_key, output.detail)
        else:
            self.report.record_step_succeeded(step_key)

    async def _run_step_function(self, step_key: str, invocation: StepInvocation) -> object:
        """Only a RECORD step goes through the recorder: a RECOMPUTE step runs again on a
        replay."""
        if invocation.definition.recovery is Recovery.RECOMPUTE:
            return await _run_invocation(invocation)
        attempt = _ThisAttempt()
        try:
            record = await self._record_through_recorder(step_key, invocation, attempt)
        except StepNotRecordedError:
            raise
        except Exception as recorded:
            # The step's own error, when it ran in this attempt, and not what DBOS read back.
            raise attempt.error or recorded from None
        if attempt.has_output:
            return attempt.output
        # A replay answers the record, and the step did not run, so its output is read back.
        return await asyncio.to_thread(self.outputs.load_output, step_key, record)

    async def _record_through_recorder(
        self, step_key: str, invocation: StepInvocation, attempt: _ThisAttempt
    ) -> str:
        """The recorder keeps the JSON record of the output, never the output itself."""

        async def run_and_write() -> str:
            output = await attempt.run_async_step(invocation)
            return await asyncio.to_thread(self._write_output, step_key, output, attempt)

        def run_and_write_in_thread() -> str:
            return self._write_output(step_key, attempt.run_step(invocation), attempt)

        if invocation.definition.is_async:
            return await self.recorder.run_async_step(step_key, run_and_write)
        # Off the loop, because a recorder may block, and DBOS refuses its sync form on a loop.
        return await asyncio.to_thread(self.recorder.run_step, step_key, run_and_write_in_thread)

    def _write_output(self, step_key: str, output: object, attempt: _ThisAttempt) -> str:
        record = self.outputs.write_output(step_key, output)
        attempt.set_output(output)
        return record


class _ThisAttempt:
    """What a RECORD step did in this attempt, so the engine passes on the output itself and
    the step's own error, not what the recorder read back."""

    def __init__(self) -> None:
        self.has_output = False
        self.output: object = None
        self.error: Exception | None = None

    def run_step(self, invocation: StepInvocation) -> object:
        function, arguments, keywords = _as_call_parts(invocation)
        try:
            return function(*arguments, **keywords)
        except Exception as error:
            raise self._set_error(error) from None

    async def run_async_step(self, invocation: StepInvocation) -> object:
        try:
            return await _run_invocation(invocation)
        except Exception as error:
            raise self._set_error(error) from None

    def set_output(self, output: object) -> None:
        self.output = output
        self.has_output = True

    def _set_error(self, error: Exception) -> Exception:
        self.error = error
        return build_recordable_error(error)


def _as_call_parts(
    invocation: StepInvocation,
) -> tuple[Callable[..., object], tuple[object, ...], Mapping[str, object]]:
    return invocation.function, invocation.arguments, invocation.keywords


async def _run_invocation(invocation: StepInvocation) -> object:
    function, arguments, keywords = _as_call_parts(invocation)
    if invocation.definition.is_async:
        awaited = cast(Callable[..., Awaitable[object]], function)
        return await awaited(*arguments, **keywords)
    return await asyncio.to_thread(function, *arguments, **keywords)


async def _write_no_steps() -> None:
    """A RECOMPUTE step leaves its status in the batch, for the next write."""


_ACTIVE_RUN: Final[ContextVar[_ActiveRun]] = ContextVar("tz_ps_workflow_active_run")
_CURRENT_STEP: Final[ContextVar[CurrentStep]] = ContextVar("tz_ps_workflow_current_step")
_MODULE_CALLER: Final = "a function of a generated module"
# The key of the pass that the generated module runs, with its trailing "/".
_PASS_KEY: Final[ContextVar[str]] = ContextVar("tz_ps_workflow_pass_key", default="")


@dataclass(frozen=True)
class _StepWait:
    """The wait on one step that a run's module thread holds now."""

    running: Future[object]
    definition: StepDefinition

    @property
    def can_be_stopped(self) -> bool:
        """A step that runs in a thread goes on after a cancel of its wait, so a stop that
        cancelled it would report work as stopped while it still runs."""
        return self.definition.is_async


@dataclass
class _RunInThisProcess:
    left: threading.Event = field(default_factory=threading.Event)
    wait: _StepWait | None = None
    is_stopping: bool = False


class _RunsInThisProcess:
    """Each run the engine runs in this process, so a stop can end the wait of each one and
    answer which of them hold work it cannot stop."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_run_id: dict[str, _RunInThisProcess] = {}

    @contextmanager
    def hold_a_run(self, run_id: str) -> Iterator[None]:
        run = _RunInThisProcess()
        with self._lock:
            self._by_run_id[run_id] = run
        try:
            yield
        finally:
            with self._lock:
                self._by_run_id.pop(run_id, None)
            run.left.set()

    @contextmanager
    def hold_a_wait(self, run_id: str, wait: _StepWait) -> Iterator[None]:
        self._set_wait(run_id, wait)
        try:
            yield
        finally:
            self._set_wait(run_id, None)

    def validate_not_stopping(self, run_id: str) -> None:
        with self._lock:
            run = self._by_run_id.get(run_id)
            if run is not None and run.is_stopping:
                raise WorkflowRunStoppedError(run_id)

    def stop_each(self, timeout_seconds: float) -> list[str]:
        """Answers each run that did not leave within ``timeout_seconds``."""
        for wait in self._mark_each_run_stopping():
            wait.running.cancel()
        deadline = time.monotonic() + timeout_seconds
        return [
            run_id
            for run_id, left in self._list_the_ends()
            if not left.wait(max(0.0, deadline - time.monotonic()))
        ]

    def _mark_each_run_stopping(self) -> list[_StepWait]:
        """The mark comes first, so a run between two steps raises at its next step. The mark
        is per run, because the runtime can start again in this process."""
        with self._lock:
            waits = []
            for run in self._by_run_id.values():
                run.is_stopping = True
                waits.append(run.wait)
        return [wait for wait in waits if wait is not None and wait.can_be_stopped]

    def _list_the_ends(self) -> list[tuple[str, threading.Event]]:
        with self._lock:
            return [(run_id, run.left) for run_id, run in self._by_run_id.items()]

    def _set_wait(self, run_id: str, wait: _StepWait | None) -> None:
        with self._lock:
            run = self._by_run_id.get(run_id)
            if run is not None:
                run.wait = wait


_RUNS: Final = _RunsInThisProcess()


def stop_runs_in_this_process(timeout_seconds: float) -> list[str]:
    """Carries out the ``WorkflowRuns.stop_runs`` contract."""
    return _RUNS.stop_each(timeout_seconds)


def run_to_end(run: EngineRun) -> None:
    """Runs ``run`` on an event loop of its own in the calling thread, and returns once its
    end is recorded. Each step runs in the caller's context, so what the caller set, such as
    the context of a durable workflow, reaches every step."""
    with _RUNS.hold_a_run(run.run_id), asyncio.Runner() as runner:
        try:
            runner.run(_run_entry(run))
        finally:
            # An async DBOS step makes DBOS's own pool the loop's default, and the close of the
            # loop shuts its default down, which would stop DBOS and wait on this thread.
            runner.get_loop().set_default_executor(ThreadPoolExecutor())


def run_step_of_active_run(invocation: StepInvocation) -> object:
    active = _get_active_run(f"the call of the step {invocation.step_id!r}")
    return active.run_step_from_module(invocation, build_step_key(invocation.step_id))


def get_active_report(caller: str) -> RunReport:
    return _get_active_run(caller).report


def get_active_outputs(caller: str) -> StepOutputs:
    return _get_active_run(caller).outputs


def run_module_function[T](
    function: Callable[..., T], /, *arguments: object, **keywords: object
) -> T:
    """Runs a function of the active run's generated module. A division by zero in one of its
    conditions raises ``ConditionDivisionByZeroError``, which names the condition and the
    pass."""
    try:
        return function(*arguments, **keywords)
    except ZeroDivisionError as error:
        name = _get_active_run(_MODULE_CALLER).conditions.find_condition_name(error)
        if name is None:
            raise
        place = _PASS_KEY.get().removesuffix("/")
        message = f"{name} divides by zero" + (f" in the pass {place!r}" if place else "")
        raise ConditionDivisionByZeroError(message) from error


def build_step_key(step_id: str) -> str:
    """One part for each loop around the step, as ``outer/2/inner/3/solve``."""
    return build_step_key_in_pass(_PASS_KEY.get(), step_id)


@contextmanager
def set_pass_key(loop_key: str, pass_number: int) -> Iterator[None]:
    """For the ``with`` block alone; the key of the pass around it comes back after."""
    token = _PASS_KEY.set(build_pass_key(loop_key, pass_number))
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
        run.previews,
        run.module.conditions,
        run.solve_params,
        run.object_store,
        run.workflow_run_store,
        asyncio.get_running_loop(),
    )
    _ACTIVE_RUN.set(active)
    state = WorkflowRunState(status=WorkflowRunStatus.FAILED)
    try:
        state = await _run_module(run)
    except StepNotRecordedError as error:
        # No end is recorded, so the run continues when the recorder replays it.
        logger.warning("workflow run %s stopped: %s", run.run_id, error)
        raise
    except WorkflowRunStoppedError:
        # No end is recorded, so another process continues the run from its records.
        logger.warning("workflow run %s stopped with this process", run.run_id)
        raise
    except asyncio.CancelledError:
        state = WorkflowRunState(status=WorkflowRunStatus.CANCELLED)
        logger.warning("workflow run %s was cancelled", run.run_id)
    except BaseException as error:
        logger.warning("workflow run %s failed: %s: %s", run.run_id, type(error).__name__, error)
    # Ended whatever else escapes, or an await of the run never returns.
    recorded = await asyncio.to_thread(run.report.record_run_ended, state)
    if recorded is RecordResult.APPLIED:
        await asyncio.to_thread(_discard_networks_not_kept, run)


def _discard_networks_not_kept(run: EngineRun) -> None:
    """Only the process whose end the store took discards, so an executor that lost the run
    leaves the networks for the one that replays it. A store that cannot be written leaves
    them for the sweep rather than losing the run's end."""
    try:
        run.outputs.discard_networks_not_kept()
    except Exception as error:
        logger.warning("workflow run %s kept its networks: %s", run.run_id, error)


async def _run_module(run: EngineRun) -> WorkflowRunState:
    """A condition's error is the run's note, because no step's row records it."""
    try:
        await asyncio.to_thread(run.report.record_run_started)
        await asyncio.to_thread(run_module_function, run.module.entry, **run.values)
        if await asyncio.to_thread(run.report.is_cancel_requested):
            raise RunCancelledError("the run was cancelled before its end")
    except StepNotRecordedError:
        raise
    except PassLimitReachedError as reached:
        logger.info("workflow run %s did not converge: %s", run.run_id, reached)
        return WorkflowRunState(status=WorkflowRunStatus.NOT_CONVERGED)
    except RunCancelledError as cancelled:
        logger.info("workflow run %s stopped: %s", run.run_id, cancelled)
        return WorkflowRunState(status=WorkflowRunStatus.CANCELLED)
    except ConditionDivisionByZeroError as divided:
        logger.warning("workflow run %s failed: %s", run.run_id, divided)
        return WorkflowRunState(status=WorkflowRunStatus.FAILED, note=str(divided))
    except Exception as error:
        logger.warning("workflow run %s failed: %s: %s", run.run_id, type(error).__name__, error)
        return WorkflowRunState(status=WorkflowRunStatus.FAILED)
    return WorkflowRunState(status=WorkflowRunStatus.SUCCEEDED)
