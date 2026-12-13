from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass

from pydantic import JsonValue
from tz_ps_models import StepStatus
from tz_ps_ports import StepNotRecordedError, set_log_context

from tz_ps_workflow._engine import (
    PassLimitReachedError,
    RunCancelledError,
    build_step_key,
    get_active_output_recorder,
    get_active_report,
    get_active_reused_output_reader,
    get_active_start,
    get_active_stop,
    record_reused_read_error_end,
    set_pass_key,
    validate_run_not_cancelled,
)
from tz_ps_workflow._progress_logs import log_pass_ended, log_pass_started, log_row_reused
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_starts import ReusedOutput, RunStart
from tz_ps_workflow._run_stops import RunStop, RunStoppedError
from tz_ps_workflow._step_keys import build_pass_row_key


@dataclass(frozen=True)
class LoopRows:
    """``record_output`` keeps the output of a row by its key, and ``read_reused_output``
    reads the output that an earlier run recorded for a row before the start."""

    key: str
    report: RunReport
    stop: RunStop
    record_output: Callable[[str, object], None]
    start: RunStart
    read_reused_output: Callable[[str], ReusedOutput]

    def is_reused(self) -> bool:
        return self.start.is_reused(self.key)

    def is_pass_reused(self, pass_number: int) -> bool:
        return self.start.is_reused(build_pass_row_key(self.key, pass_number))

    def run_reused_loop(self, kind: str = "loop") -> object:
        """Runs no pass, nor a step of a call."""
        validate_run_not_cancelled(self.report)
        self.report.record_step_started(self.key)
        return self._run_reused_row(self.key, kind)

    def run_reused_pass(self, pass_number: int, item: JsonValue) -> object:
        """Calls no pass function."""
        validate_run_not_cancelled(self.report)
        row_key = build_pass_row_key(self.key, pass_number)
        with set_log_context(step=row_key):
            self.report.record_pass_started(row_key, item)
            return self._run_reused_row(row_key, "pass")

    def validate_reused_items(self, items: Mapping[int, JsonValue]) -> None:
        self.start.validate_items(self.key, items)

    def record_started(self) -> None:
        self.report.record_step_started(self.key)

    def record_succeeded(self) -> None:
        self.report.record_step_succeeded(self.key)

    def record_call_ended(self) -> None:
        self.report.record_call_ended(self.key)

    def record_not_converged(self) -> None:
        self.report.record_step_ended(self.key, StepStatus.NOT_CONVERGED)

    def record_loop_output(self, output: object) -> None:
        self.record_output(self.key, output)

    def record_pass_output(self, pass_number: int, output: object) -> None:
        self.record_output(build_pass_row_key(self.key, pass_number), output)

    def validate_pass_count(self, pass_count: int) -> None:
        self.stop.validate_pass_count(self.key, pass_count)
        self.start.validate_pass_count(self.key, pass_count)

    @contextmanager
    def record_end(self) -> Iterator[None]:
        """A loop inside this one that reaches its limit ends this one as not converged too."""
        with _record_error_end(self.report, self.key, self.report.record_step_ended):
            yield
        self._validate_not_stop(self.key)

    @contextmanager
    def record_pass(self, pass_number: int, item: JsonValue) -> Iterator[None]:
        """Runs the ``with`` block as the pass, between the start and the end of its row."""
        row_key = build_pass_row_key(self.key, pass_number)
        with set_log_context(step=row_key):
            self.report.record_pass_started(row_key, item)
            log_pass_started(self.report.get_step(row_key))
            with (
                _log_pass_end(self.report, row_key),
                set_pass_key(self.key, pass_number),
                _record_pass_end(self.report, row_key),
            ):
                yield
        self._validate_not_stop(row_key)

    def _validate_not_stop(self, row_key: str) -> None:
        if self.stop.is_stop(row_key):
            validate_run_not_cancelled(self.report)
        self.stop.validate_not_stop(row_key)

    def _run_reused_row(self, row_key: str, kind: str) -> object:
        with record_reused_read_error_end(self.report, row_key):
            reused = self.read_reused_output(row_key)
        self.report.record_row_reused(row_key, reused.run_id)
        log_row_reused(kind, self.report.get_step(row_key))
        self._validate_not_stop_within(row_key)
        return reused.output

    def _validate_not_stop_within(self, row_key: str) -> None:
        if self.stop.holds_stop(row_key):
            validate_run_not_cancelled(self.report)
        self.stop.validate_not_stop_within(row_key)


def build_loop_rows(loop_id: str, kind: str = "loop") -> LoopRows:
    """Raises StepOutsideRunError outside a run."""
    caller = f"the {kind} {loop_id!r}"
    return LoopRows(
        build_step_key(loop_id),
        get_active_report(caller),
        get_active_stop(caller),
        get_active_output_recorder(caller),
        get_active_start(caller),
        get_active_reused_output_reader(caller),
    )


@contextmanager
def _log_pass_end(report: RunReport, row_key: str) -> Iterator[None]:
    try:
        yield
    finally:
        log_pass_ended(report.get_step(row_key))


@contextmanager
def _record_pass_end(report: RunReport, row_key: str) -> Iterator[None]:
    with _record_error_end(report, row_key, report.record_pass_ended):
        yield
    report.record_pass_ended(row_key, StepStatus.SUCCEEDED)


@contextmanager
def _record_error_end(
    report: RunReport, row_key: str, record_ended: Callable[[str, StepStatus], None]
) -> Iterator[None]:
    try:
        yield
    except StepNotRecordedError:
        raise
    except PassLimitReachedError:
        record_ended(row_key, StepStatus.NOT_CONVERGED)
        raise
    except RunCancelledError:
        record_ended(row_key, StepStatus.CANCELLED)
        raise
    except RunStoppedError:
        record_ended(row_key, StepStatus.STOPPED)
        raise
    except Exception as error:
        report.record_step_failed(row_key, error)
        raise
