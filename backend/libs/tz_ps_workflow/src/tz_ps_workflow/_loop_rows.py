from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from pydantic import JsonValue
from tz_ps_models import StepStatus
from tz_ps_ports import StepNotRecordedError, set_log_context

from tz_ps_workflow._engine import (
    PassLimitReachedError,
    RunCancelledError,
    build_step_key,
    get_active_report,
    set_pass_key,
)
from tz_ps_workflow._progress_logs import log_pass_ended, log_pass_started
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._step_keys import build_pass_row_key


@dataclass(frozen=True)
class LoopRows:
    key: str
    report: RunReport

    def record_started(self) -> None:
        self.report.record_step_started(self.key)

    def record_succeeded(self) -> None:
        self.report.record_step_succeeded(self.key)

    def record_not_converged(self) -> None:
        self.report.record_step_ended(self.key, StepStatus.NOT_CONVERGED)

    @contextmanager
    def record_end(self) -> Iterator[None]:
        """A loop inside this one that reaches its limit ends this one as not converged too."""
        with _record_error_end(self.report, self.key, self.report.record_step_ended):
            yield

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


def build_loop_rows(loop_id: str) -> LoopRows:
    """Raises StepOutsideRunError outside a run."""
    return LoopRows(build_step_key(loop_id), get_active_report(f"the loop {loop_id!r}"))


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
    except Exception as error:
        report.record_step_failed(row_key, error)
        raise
