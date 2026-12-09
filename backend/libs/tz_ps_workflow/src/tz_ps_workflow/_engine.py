from __future__ import annotations

import asyncio
import contextvars
import functools
import logging
import threading
import time
from collections.abc import Awaitable, Callable, Iterator, Mapping
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from contextlib import AbstractContextManager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from functools import partial
from typing import Any, Final, cast

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import (
    RecordResult,
    StepRecord,
    StepStatus,
    WorkflowRunState,
    WorkflowRunStatus,
)
from tz_ps_ports import (
    ObjectStore,
    StepNotRecordedError,
    StepRecorder,
    WorkflowRunStoppedError,
    set_log_context,
)

from tz_ps_conductor import Network
from tz_ps_conductor.save_refusal import set_save_refusal
from tz_ps_workflow._branch_results import BranchOutcome
from tz_ps_workflow._branch_runs import Branch, BranchRun
from tz_ps_workflow._condition_names import ConditionNames
from tz_ps_workflow._feasibility import FeasibilityReport
from tz_ps_workflow._progress_logs import build_failure_place, log_row_reused, log_step_ended
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._run_starts import ReusedOutput, RunStart
from tz_ps_workflow._run_stops import RunStop, RunStoppedError
from tz_ps_workflow._step_definition import Recovery, StepDefinition
from tz_ps_workflow._step_errors import build_recordable_error
from tz_ps_workflow._step_keys import build_pass_key, build_step_key_in_pass
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow._year_steps import build_network_copy
from tz_ps_workflow.errors import (
    ConditionDivisionByZeroError,
    StepExitedError,
    StepOutsideRunError,
)

logger = logging.getLogger(__name__)

STEP_SAVE_REFUSAL: Final = (
    "a workflow step received this network; only the save step writes a version, so a run "
    "leaves the network it read as it was"
)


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


def _is_never_cancelled() -> bool:
    return False


@dataclass(frozen=True)
class CurrentStep:
    """``is_cancel_requested`` lets a long step, such as a solve, stop the work it waits
    on."""

    workflow_run_id: str
    step_key: str
    solve_params: SolveParamsByFramework
    object_store: ObjectStore
    workflow_run_store: WorkflowRunStore
    is_cancel_requested: Callable[[], bool]


# None where the step records no status, so no write of it can report an ended run.
type StepWriter = Callable[[], Awaitable[RecordResult | None]]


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
    module: EngineModule
    previews: StepPreviews
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    stop: RunStop
    start: RunStart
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
    stop: RunStop
    start: RunStart
    object_store: ObjectStore
    workflow_run_store: WorkflowRunStore
    loop: asyncio.AbstractEventLoop
    ended_step_keys: set[str] = field(default_factory=set)
    solve_step_keys: set[str] = field(default_factory=set)

    def run_step_from_module(self, invocation: StepInvocation, step_key: str) -> object:
        """Called on the thread that runs the generated module, never on the loop. The step's
        task takes a copy of this thread's context, so each record of the step names its key."""
        with set_log_context(step=step_key):
            start = partial(self._start_the_step, invocation, step_key)
            with _RUNS.add_step_wait(start) as running:
                try:
                    return running.result()
                except CancelledError:
                    # Raises when the stop cancelled this wait, and passes on a step's own
                    # cancel, which ends the run as cancelled.
                    _RUNS.validate_not_stopping()
                    raise

    def _start_the_step(self, invocation: StepInvocation, step_key: str) -> Future[object]:
        return asyncio.run_coroutine_threadsafe(self._run_step(invocation, step_key), self.loop)

    def run_branches_from_module(self, run: BranchRun) -> tuple[BranchOutcome[object], ...]:
        """Called on the thread that runs the generated module. Each branch body runs on a
        thread of a pool of this branches step's own, so a branch that blocks cannot take the
        loop's own workers, which its steps need."""
        running = asyncio.run_coroutine_threadsafe(self._run_branches(run), self.loop)
        return running.result()

    async def _run_branches(self, run: BranchRun) -> tuple[BranchOutcome[object], ...]:
        """Each branch takes its place with the recorder before the next one does, so a replay
        meets the same branch at each recorded place (decision 3 of #1437). The bodies still
        overlap: a branch signals that its record began before its body runs.

        ``return_exceptions`` keeps the gather from raising while a branch still runs, and
        the shutdown then waits for nothing. Never wait for the pool here: a branch's step
        answers on the loop, so a wait on the loop would hold the loop against it."""
        pool = ThreadPoolExecutor(
            max_workers=run.max_parallel, thread_name_prefix=f"branch-{run.branches_key}"
        )
        slots = asyncio.Semaphore(run.max_parallel)
        gates = [asyncio.Event() for _ in run.branches]
        first = asyncio.Event()
        first.set()
        waits = [first, *gates[:-1]]
        started = [
            asyncio.ensure_future(self._run_one_branch(run, branch, pool, slots, wait, gate))
            for branch, wait, gate in zip(run.branches, waits, gates, strict=True)
        ]
        try:
            answered = await asyncio.gather(*started, return_exceptions=True)
        finally:
            pool.shutdown(wait=False)
        return _build_branch_outcomes(answered)

    async def _run_one_branch(
        self,
        run: BranchRun,
        branch: Branch,
        pool: ThreadPoolExecutor,
        slots: asyncio.Semaphore,
        wait_for_the_branch_before: asyncio.Event,
        record_began: asyncio.Event,
    ) -> BranchOutcome[object]:
        """A branch that fails stops only itself, so its error becomes its outcome. A branch
        takes a slot before its row starts, so a branch that waits for one reads not
        started."""
        async with slots:
            with set_log_context(step=branch.row_key):
                await wait_for_the_branch_before.wait()
                return await self._run_the_branch(run, branch, pool, record_began)

    async def _run_the_branch(
        self, run: BranchRun, branch: Branch, pool: ThreadPoolExecutor, record_began: asyncio.Event
    ) -> BranchOutcome[object]:
        self.report.record_pass_started(branch.row_key, dict(branch.stored_values))
        attempt = _ThisAttempt()
        try:
            output = await self._record_branch(run, branch, pool, record_began, attempt)
        except StepNotRecordedError:
            raise
        except RunCancelledError as cancelled:
            self.report.record_pass_ended(branch.row_key, StepStatus.CANCELLED)
            return _build_stopped_outcome(branch, StepStatus.CANCELLED, str(cancelled))
        except RunStoppedError:
            self.report.record_pass_ended(branch.row_key, StepStatus.STOPPED)
            return _build_stopped_outcome(branch, StepStatus.STOPPED, None)
        except Exception as error:
            self.report.record_step_failed(branch.row_key, error)
            return _build_failed_outcome(branch, error)
        self._record_branch_ended(branch.row_key, attempt)
        return _build_ended_outcome(branch, self.report.get_step(branch.row_key), output)

    def _record_branch_ended(self, row_key: str, attempt: _ThisAttempt) -> None:
        """A branch that replayed ran no step, so the report holds none of its children and
        its end comes from the row that the attempt which ran it wrote."""
        if attempt.has_output:
            self.report.record_pass_ended(row_key, StepStatus.SUCCEEDED)
            return
        self.report.record_pass_replayed(row_key)

    async def _record_branch(
        self,
        run: BranchRun,
        branch: Branch,
        pool: ThreadPoolExecutor,
        record_began: asyncio.Event,
        attempt: _ThisAttempt,
    ) -> object:
        """The recorder keeps the JSON record of the branch's output, never the output."""

        async def run_and_write() -> str:
            # The recorder has taken this branch's place, so the next branch may take its own.
            record_began.set()
            output = await self._run_branch_body(run, branch, pool)
            return await asyncio.to_thread(self._write_output, branch.row_key, output, attempt)

        try:
            record = await self.recorder.run_async_step(branch.row_key, run_and_write)
        except StepNotRecordedError:
            record_began.set()
            raise
        except Exception as recorded:
            record_began.set()
            raise attempt.error or recorded from None
        # A replay answers the record without running the function, which never set the gate.
        record_began.set()
        if attempt.has_output:
            return attempt.output
        return await asyncio.to_thread(self.outputs.load_output, branch.row_key, record)

    async def _run_branch_body(
        self, run: BranchRun, branch: Branch, pool: ThreadPoolExecutor
    ) -> object:
        """``run_in_executor`` copies no context, so the branch takes a copy of its own, in
        which ``set_pass_key`` names this branch alone."""
        context = contextvars.copy_context()
        call = functools.partial(self._run_branch_body_on_this_thread, run, branch)
        return await self.loop.run_in_executor(pool, context.run, call)

    def _run_branch_body_on_this_thread(self, run: BranchRun, branch: Branch) -> object:
        """Each branch starts from a copy of the start, because the branches run at the same
        time and a step such as ``update_component`` changes its network in place."""
        _IN_BRANCH.set(True)
        with set_pass_key(run.branches_key, branch.number):
            return run_module_function(
                run.body_function, _build_branch_start(run.start), **branch.values, **run.variables
            )

    def record_output_from_module(self, row_key: str, output: object) -> None:
        """Called on the thread that runs the generated module, as each pass and each loop ends,
        before a later step can change ``output`` in place."""
        running = asyncio.run_coroutine_threadsafe(self._record_output(row_key, output), self.loop)
        running.result()

    async def _record_output(self, row_key: str, output: object) -> None:
        """A replay answers the record and writes nothing, and the engine goes on with the output
        that the replay of the pass or the loop gave."""
        write = functools.partial(self.outputs.write_output, row_key, output)
        await asyncio.to_thread(self.recorder.run_step, row_key, write)

    def read_reused_output(self, row_key: str) -> ReusedOutput:
        return self.start.read_reused_output(self.outputs, row_key)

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
        if invocation.definition.recovery is Recovery.RECORD and self.start.is_reused(step_key):
            return await self._run_reused_step(step_key)
        write_steps = self._build_step_writer(invocation.definition)
        write_end = self._build_end_writer(invocation.definition, step_key)
        self.report.record_step_started(step_key)
        try:
            await self._validate_run_is_live(write_steps, step_key)
            output = await self._run_step_function(step_key, invocation)
        except StepNotRecordedError:
            raise
        except WorkflowRunStoppedError:
            # No record: the run keeps the records it has, and another process continues it.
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
            await write_end()
            raise
        except BaseException as error:
            self.report.record_step_failed(step_key, error)
            await write_end()
            raise _build_step_exited_error(step_key, error) from error
        self._record_step_ended(step_key, output)
        await run_in_a_thread(partial(self._write_preview, step_key, output))
        await write_end()
        await self._validate_not_stop(step_key)
        return self.outputs.normalise_output(step_key, output)

    async def _validate_not_stop(self, step_key: str) -> None:
        if self.stop.is_stop(step_key):
            await asyncio.to_thread(validate_run_not_cancelled, self.report)
        self.stop.validate_not_stop(step_key)

    async def _run_reused_step(self, step_key: str) -> object:
        """Calls no function, and writes no object."""
        self.report.record_step_started(step_key)
        with record_reused_read_error_end(self.report, step_key):
            reused = await asyncio.to_thread(self.read_reused_output, step_key)
        self.report.record_row_reused(step_key, reused.run_id)
        log_row_reused("step", self.report.get_step(step_key))
        await self._validate_not_stop(step_key)
        return self.outputs.normalise_output(step_key, reused.output)

    async def _validate_not_cancelled(self, step_key: str) -> None:
        """A step that runs when the cancel comes keeps its output, and the run stops before
        the next step. The solve step is the exception: it stops the network run it waits on."""
        if await run_in_a_thread(self.report.is_cancel_requested):
            raise RunCancelledError(f"the run was cancelled before the step {step_key!r}")

    async def _validate_run_is_live(self, write_steps: StepWriter, step_key: str) -> None:
        """A cancel that lands after ``_validate_not_cancelled`` read the store ends an unheld
        run, and the step's own write is where this process learns that. It must learn it
        there: another process may hold the run, so a step that ran on would write a version
        of a network beside that process."""
        if await write_steps() is RecordResult.CONFLICT:
            raise RunCancelledError(f"the run ended before the step {step_key!r}")

    def _build_step_writer(self, definition: StepDefinition) -> StepWriter:
        if definition.recovery is Recovery.RECORD:
            return self._write_steps
        return _write_no_steps

    def _build_end_writer(self, definition: StepDefinition, step_key: str) -> StepWriter:
        if definition.recovery is Recovery.RECORD:
            return functools.partial(self._write_step_end, step_key)
        return _write_no_steps

    async def _write_steps(self) -> RecordResult:
        return await run_in_a_thread(self.report.write_steps)

    async def _write_step_end(self, step_key: str) -> RecordResult:
        log_step_ended(self.report.get_step(step_key))
        return await self._write_steps()

    def _write_preview(self, step_key: str, output: object) -> None:
        """A step that answered must not fail because its preview could not be built or
        written: the run's own record of the output is already whole."""
        try:
            self.previews.write_preview(step_key, output)
        except Exception as error:
            logger.warning("the preview of the step %s was not written: %s", step_key, error)

    def _record_step_ended(self, step_key: str, output: object) -> None:
        self.ended_step_keys.add(step_key)
        if isinstance(output, FeasibilityReport):
            # A solve keeps its network once the run ends; decision 1 of the design.
            self.solve_step_keys.add(step_key)
        if isinstance(output, FeasibilityReport) and not output.is_feasible:
            self.report.record_step_infeasible(step_key, output.detail)
        else:
            self.report.record_step_succeeded(step_key)

    def discard_networks_not_kept(self) -> None:
        """Each step of this attempt that is not a solve loses its recorded network when the
        run ends. Every JSON record stays whole."""
        for step_key in sorted(self.ended_step_keys - self.solve_step_keys):
            self.outputs.discard_networks(step_key)

    async def _run_step_function(self, step_key: str, invocation: StepInvocation) -> object:
        """The save refusal travels with the context, so it reaches the thread that
        ``asyncio.to_thread`` gives a sync step. Only the built-in ``save`` step lifts it."""
        with set_save_refusal(STEP_SAVE_REFUSAL):
            return await self._run_the_step_function(step_key, invocation)

    async def _run_the_step_function(self, step_key: str, invocation: StepInvocation) -> object:
        """Only a RECORD step goes through the recorder: a RECOMPUTE step runs again on a
        replay."""
        if invocation.definition.recovery is Recovery.RECOMPUTE:
            return await _run_invocation(invocation)
        if _IN_BRANCH.get():
            return await self._run_recorded_step_in_branch(step_key, invocation)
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
        load = partial(self.outputs.load_output, step_key, record)
        return await run_in_a_thread(load)

    async def _run_recorded_step_in_branch(
        self, step_key: str, invocation: StepInvocation
    ) -> object:
        """A branch runs inside the recorder's own record of that branch, and a recorder does
        not record a step inside a step, so the written output is what a replay reads
        (decision 3 of #1437). A step that stopped before it wrote its output runs again."""
        if await asyncio.to_thread(self.outputs.has_output_of_run, self.run_id, step_key):
            return await asyncio.to_thread(self.outputs.read_output_of_run, self.run_id, step_key)
        output = await _run_invocation(invocation)
        await asyncio.to_thread(self.outputs.write_output, step_key, output)
        return output

    async def _record_through_recorder(
        self, step_key: str, invocation: StepInvocation, attempt: _ThisAttempt
    ) -> str:
        """The recorder keeps the JSON record of the output, never the output itself."""

        async def run_and_write() -> str:
            output = await attempt.run_async_step(invocation)
            write = partial(self._write_output, step_key, output, attempt)
            return await run_in_a_thread(write)

        def run_and_write_in_thread() -> str:
            return self._write_output(step_key, attempt.run_step(invocation), attempt)

        if invocation.definition.is_async:
            return await self.recorder.run_async_step(step_key, run_and_write)
        # Off the loop, because a recorder may block, and DBOS refuses its sync form on a loop.
        record_in_a_thread = partial(self.recorder.run_step, step_key, run_and_write_in_thread)
        return await run_in_a_thread(record_in_a_thread)

    def _write_output(self, step_key: str, output: object, attempt: _ThisAttempt) -> str:
        record = self.outputs.write_output(step_key, output)
        attempt.set_output(output)
        return record


@contextmanager
def record_reused_read_error_end(report: RunReport, row_key: str) -> Iterator[None]:
    try:
        yield
    except asyncio.CancelledError:
        report.record_step_cancelled(row_key)
        raise
    except Exception as error:
        report.record_step_failed(row_key, error)
        raise
    except BaseException as error:
        report.record_step_failed(row_key, error)
        raise _build_step_exited_error(row_key, error) from error


def _build_branch_start(start: object) -> object:
    """Only a network is copied: every other start is a plain value, which no step changes."""
    return build_network_copy(start) if isinstance(start, Network) else start


def _build_branch_outcomes(answered: list[Any]) -> tuple[BranchOutcome[object], ...]:
    """An error of one branch is raised here, where no branch is left running."""
    for answer in answered:
        if isinstance(answer, BaseException):
            raise answer
    return tuple(cast("list[BranchOutcome[object]]", answered))


def _build_stopped_outcome(
    branch: Branch, status: StepStatus, reason: str | None
) -> BranchOutcome[object]:
    return BranchOutcome(
        branch_key=branch.row_key, values=branch.stored_values, status=status, reason=reason
    )


def _build_failed_outcome(branch: Branch, error: Exception) -> BranchOutcome[object]:
    return BranchOutcome(
        branch_key=branch.row_key,
        values=branch.stored_values,
        status=StepStatus.FAILED,
        reason=str(error),
    )


def _build_ended_outcome(
    branch: Branch, record: StepRecord, output: object
) -> BranchOutcome[object]:
    """A branch whose solve was not feasible ends infeasible, as its pass row does."""
    return BranchOutcome(
        branch_key=branch.row_key,
        values=branch.stored_values,
        status=record.status,
        reason=record.reason,
        output=output if record.status is StepStatus.SUCCEEDED else None,
    )


def _build_step_exited_error(step_key: str, error: BaseException) -> StepExitedError:
    return StepExitedError(f"the step {step_key!r} raised {type(error).__name__}: {error}")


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
    return await run_in_a_thread(partial(function, *arguments, **keywords))


async def _write_no_steps() -> RecordResult | None:
    """A RECOMPUTE step leaves its status in the batch, for the next write."""
    return None


_ACTIVE_RUN: Final[ContextVar[_ActiveRun]] = ContextVar("tz_ps_workflow_active_run")
_CURRENT_STEP: Final[ContextVar[CurrentStep]] = ContextVar("tz_ps_workflow_current_step")
_MODULE_CALLER: Final = "a function of a generated module"
# The key of the pass that the generated module runs, with its trailing "/".
_PASS_KEY: Final[ContextVar[str]] = ContextVar("tz_ps_workflow_pass_key", default="")
# True inside the body of a branch, whose own record is the recorder's step.
_IN_BRANCH: Final[ContextVar[bool]] = ContextVar("tz_ps_workflow_in_branch", default=False)


@dataclass(eq=False)
class _RunInThisProcess:
    """One hold on one run. Each hold is an entity of its own, because this process can hold
    one run two times: a stop that leaves a thread running keeps that run's beat, so this
    process can take the run over again before that thread ends. ``threads`` counts the work
    of this hold that runs in a thread now, which a cancel of the wait on it does not end."""

    run_id: str
    left: threading.Event = field(default_factory=threading.Event)
    wait: Future[object] | None = None
    threads: int = 0
    is_stopping: bool = False
    has_left_the_engine: bool = False


# The hold of the calling task or thread. Every call below that acts on one hold reads it, so
# no hold reaches another hold on the same run.
_RUN_IN_THIS_PROCESS: Final[ContextVar[_RunInThisProcess | None]] = ContextVar(
    "tz_ps_workflow_run_in_this_process", default=None
)


class _RunsInThisProcess:
    """Every hold the engine has in this process, so a stop can end the wait of each one and
    answer which of them hold work it cannot stop."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._held_runs: list[_RunInThisProcess] = []
        self._is_stopping_this_process = False

    def start_each(self) -> None:
        with self._lock:
            self._is_stopping_this_process = False

    @contextmanager
    def add_run(self, run_id: str) -> Iterator[None]:
        held_run = _RunInThisProcess(run_id)
        with self._lock:
            if self._is_stopping_this_process:
                raise WorkflowRunStoppedError(run_id)
            self._held_runs.append(held_run)
        token = _RUN_IN_THIS_PROCESS.set(held_run)
        try:
            yield
        finally:
            _RUN_IN_THIS_PROCESS.reset(token)
            self._remove_the_run_that_left(held_run)

    def _remove_the_run_that_left(self, held_run: _RunInThisProcess) -> None:
        """A hold that still has a thread stays, so a stop reads it as work of this process;
        the end of that thread takes it out."""
        with self._lock:
            held_run.has_left_the_engine = True
            self._remove_unless_it_holds_a_thread(held_run)

    def _remove_unless_it_holds_a_thread(self, held_run: _RunInThisProcess) -> None:
        """Call this under the lock. It takes the hold out once, so the end of a second thread
        of a hold this register no longer lists leaves the register as it is."""
        if held_run.threads > 0 or not held_run.has_left_the_engine:
            return
        if held_run in self._held_runs:
            self._held_runs.remove(held_run)
        held_run.left.set()

    @contextmanager
    def add_step_wait(self, start: Callable[[], Future[object]]) -> Iterator[Future[object]]:
        held_run = _RUN_IN_THIS_PROCESS.get()
        running = self._add_the_wait(held_run, start)
        try:
            yield running
        finally:
            self._clear_the_wait(held_run)

    def _add_the_wait(
        self, held_run: _RunInThisProcess | None, start: Callable[[], Future[object]]
    ) -> Future[object]:
        """The step starts under the lock, so a stop either raises here or holds the wait
        that it must cancel."""
        with self._lock:
            if held_run is not None and held_run.is_stopping:
                raise WorkflowRunStoppedError(held_run.run_id)
            running = start()
            if held_run is not None:
                held_run.wait = running
            return running

    def _clear_the_wait(self, held_run: _RunInThisProcess | None) -> None:
        with self._lock:
            if held_run is not None:
                held_run.wait = None

    def add_a_thread(self) -> _RunInThisProcess | None:
        """Answers the hold whose count it raised, so the thread that ends lowers the count of
        that same hold. Raises for a hold that stops, because the stop already chose whether
        to cancel the wait on it: a thread started after that choice would run on while the
        stop reports the run as stopped."""
        held_run = _RUN_IN_THIS_PROCESS.get()
        if held_run is None:
            return None
        with self._lock:
            if held_run.is_stopping:
                raise WorkflowRunStoppedError(held_run.run_id)
            held_run.threads += 1
        return held_run

    def remove_a_thread(self, held_run: _RunInThisProcess | None) -> None:
        if held_run is None:
            return
        with self._lock:
            held_run.threads -= 1
            self._remove_unless_it_holds_a_thread(held_run)

    def is_stopping(self) -> bool:
        held_run = _RUN_IN_THIS_PROCESS.get()
        with self._lock:
            return held_run is not None and held_run.is_stopping

    def validate_not_stopping(self) -> None:
        held_run = _RUN_IN_THIS_PROCESS.get()
        with self._lock:
            if held_run is not None and held_run.is_stopping:
                raise WorkflowRunStoppedError(held_run.run_id)

    def stop_each(self, timeout_seconds: float) -> list[str]:
        """Answers each run that did not leave within ``timeout_seconds``, once, however many
        holds on it this process has."""
        for running in self._set_each_run_stopping():
            running.cancel()
        return list(dict.fromkeys(self._iterate_the_runs_that_stayed(timeout_seconds)))

    def _iterate_the_runs_that_stayed(self, timeout_seconds: float) -> Iterator[str]:
        deadline = time.monotonic() + timeout_seconds
        return (
            run_id
            for run_id, left in self._list_the_ends()
            if not left.wait(max(0.0, deadline - time.monotonic()))
        )

    def _set_each_run_stopping(self) -> list[Future[object]]:
        """The mark comes first, so a run between two steps raises at its next step. Each hold
        is marked as well as the process, because a stop must reach a run this process already
        holds, and ``start_each`` lets the runtime start again here."""
        with self._lock:
            self._is_stopping_this_process = True
            waits = []
            for held_run in self._held_runs:
                held_run.is_stopping = True
                # A hold that has a thread keeps its wait: the cancel would leave the thread
                # running and report the run as stopped.
                if held_run.wait is not None and held_run.threads == 0:
                    waits.append(held_run.wait)
            return waits

    def _list_the_ends(self) -> list[tuple[str, threading.Event]]:
        with self._lock:
            return [(held_run.run_id, held_run.left) for held_run in self._held_runs]


_RUNS: Final = _RunsInThisProcess()


def add_run_in_this_process(run_id: str) -> AbstractContextManager[None]:
    """Holds the run from the moment this process takes it, so a stop that starts before its
    first step still stops it. Every call of this module below acts on the hold that the
    caller's context carries, so each caller runs inside this block."""
    return _RUNS.add_run(run_id)


def stop_runs_in_this_process(timeout_seconds: float) -> list[str]:
    return _RUNS.stop_each(timeout_seconds)


def start_runs_in_this_process() -> None:
    _RUNS.start_each()


def validate_the_run_is_not_stopping() -> None:
    """Raises ``WorkflowRunStoppedError`` for a run this process stops, so a caller about to
    record an end for that run records none."""
    _RUNS.validate_not_stopping()


async def run_in_a_thread[T](work: Callable[[], T]) -> T:
    """Every thread the engine starts for a run goes through here, so a stop knows which runs
    hold work that a cancel cannot end. A step that starts a thread of its own runs that work
    through here too; a thread the step starts by any other means is not counted."""
    held_run = _RUNS.add_a_thread()
    return await asyncio.to_thread(_run_and_leave_the_thread, held_run, work)


def _run_and_leave_the_thread[T](held_run: _RunInThisProcess | None, work: Callable[[], T]) -> T:
    """The count drops in the thread, not in the task that waits on it: a cancelled task
    stops waiting while its thread runs on."""
    try:
        return work()
    finally:
        _RUNS.remove_a_thread(held_run)


def run_to_end(run: EngineRun) -> None:
    """Runs ``run`` on an event loop of its own in the calling thread, and returns once its
    end is recorded. Each step runs in the caller's context, so what the caller set, such as
    the context of a durable workflow, reaches every step."""
    with asyncio.Runner() as runner:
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


def get_active_stop(caller: str) -> RunStop:
    return _get_active_run(caller).stop


def get_active_report_recorder(caller: str) -> Callable[[str, str], None]:
    return _get_active_run(caller).report.record_report


def get_active_output_recorder(caller: str) -> Callable[[str, object], None]:
    return _get_active_run(caller).record_output_from_module


def get_active_branch_runner(
    caller: str,
) -> Callable[[BranchRun], tuple[BranchOutcome[object], ...]]:
    return _get_active_run(caller).run_branches_from_module


def get_active_start(caller: str) -> RunStart:
    return _get_active_run(caller).start


def get_active_reused_output_reader(caller: str) -> Callable[[str], ReusedOutput]:
    return _get_active_run(caller).read_reused_output


def validate_run_not_cancelled(report: RunReport) -> None:
    """Called at the end of the run and after the row that it stops after, because a cancel
    that comes during the last step meets no check before a next step."""
    if report.is_cancel_requested():
        raise RunCancelledError("the run was cancelled before its end")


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
        run.stop,
        run.start,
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
        _log_failure(run, error)
    if _RUNS.is_stopping():
        # The step the stop could not end came back, and its record of this attempt can be a
        # failure, because the system database has gone with the stop.
        logger.warning("workflow run %s ended after the stop of this process", run.run_id)
        raise WorkflowRunStoppedError(run.run_id)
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
        await asyncio.to_thread(validate_run_not_cancelled, run.report)
    except StepNotRecordedError:
        raise
    except PassLimitReachedError as reached:
        logger.info("workflow run %s did not converge: %s", run.run_id, reached)
        return WorkflowRunState(status=WorkflowRunStatus.NOT_CONVERGED)
    except RunCancelledError as cancelled:
        logger.info("workflow run %s stopped: %s", run.run_id, cancelled)
        return WorkflowRunState(status=WorkflowRunStatus.CANCELLED)
    except RunStoppedError:
        stop_key = run.stop.step_key
        logger.info("workflow run %s stopped after the step key %r", run.run_id, stop_key)
        return WorkflowRunState(status=WorkflowRunStatus.STOPPED, note=f"after {stop_key!r}")
    except ConditionDivisionByZeroError as divided:
        place = build_failure_place(run.report.list_failed_steps())
        logger.warning("workflow run %s failed%s: %s", run.run_id, place, divided)
        return WorkflowRunState(status=WorkflowRunStatus.FAILED, note=str(divided))
    except Exception as error:
        _log_failure(run, error)
        return WorkflowRunState(status=WorkflowRunStatus.FAILED)
    return WorkflowRunState(status=_build_end_status(run.report))


def _build_end_status(report: RunReport) -> WorkflowRunStatus:
    """A branches step whose branches did not all succeed ends the run itself, because a
    failed branch raises nothing (decision 7 of #1437)."""
    return report.find_partial_end() or WorkflowRunStatus.SUCCEEDED


def _log_failure(run: EngineRun, error: BaseException) -> None:
    place = build_failure_place(run.report.list_failed_steps())
    name = type(error).__name__
    logger.warning("workflow run %s failed%s: %s: %s", run.run_id, place, name, error)
