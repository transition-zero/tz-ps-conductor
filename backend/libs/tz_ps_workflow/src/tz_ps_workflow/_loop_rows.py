from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from pydantic import JsonValue
from tz_ps_models import StepStatus

from tz_ps_workflow._engine import (
    PassLimitReachedError,
    RunCancelledError,
    build_step_key,
    get_active_report,
    set_pass_key,
)
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._step_keys import build_pass_row_key


@dataclass(frozen=True)
class LoopRows:
    """The row of one loop, and the row of each of its passes."""

    key: str
    report: RunReport

    def record_started(self) -> None:
        self.report.record_step_started(self.key)

    def record_succeeded(self) -> None:
        self.report.record_step_succeeded(self.key)

    def record_not_converged(self) -> None:
        self.report.record_step_not_converged(self.key)

    @contextmanager
    def record_end(self) -> Iterator[None]:
        """A loop inside this one that reaches its limit ends this one as not converged too."""
        try:
            yield
        except PassLimitReachedError:
            self.record_not_converged()
            raise
        except RunCancelledError:
            self.report.record_step_cancelled(self.key)
            raise
        except Exception as error:
            self.report.record_step_failed(self.key, error)
            raise

    @contextmanager
    def record_pass(self, pass_number: int, item: JsonValue) -> Iterator[None]:
        """Runs the ``with`` block as the pass, between the start and the end of its row."""
        row_key = build_pass_row_key(self.key, pass_number)
        self.report.record_pass_started(row_key, item)
        with set_pass_key(self.key, pass_number), _record_pass_end(self.report, row_key):
            yield


def build_loop_rows(loop_id: str) -> LoopRows:
    """Raises StepOutsideRunError outside a run."""
    return LoopRows(build_step_key(loop_id), get_active_report(f"the loop {loop_id!r}"))


@contextmanager
def _record_pass_end(report: RunReport, row_key: str) -> Iterator[None]:
    try:
        yield
    except PassLimitReachedError:
        report.record_pass_ended(row_key, StepStatus.NOT_CONVERGED)
        raise
    except RunCancelledError:
        report.record_pass_ended(row_key, StepStatus.CANCELLED)
        raise
    except Exception as error:
        report.record_step_failed(row_key, error)
        raise
    report.record_pass_ended(row_key, StepStatus.SUCCEEDED)
