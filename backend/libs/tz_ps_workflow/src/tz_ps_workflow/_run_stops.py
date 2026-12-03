from __future__ import annotations

from dataclasses import dataclass

from tz_ps_workflow._step_keys import find_pass_number, iterate_keys_around
from tz_ps_workflow.errors import StepKeyNotFoundError


class RunStoppedError(Exception):
    """The end of the step, the pass or the loop that a run stops after raises it, and the run
    then ends as stopped, with each pass and each loop around that row."""


@dataclass(frozen=True)
class RunStop:
    """``step_key`` names the step, the pass or the loop that the run stops after, and is
    ``None`` for a run of all its steps."""

    step_key: str | None

    def is_stop(self, ended_key: str) -> bool:
        return ended_key == self.step_key

    def validate_not_stop(self, ended_key: str) -> None:
        if self.is_stop(ended_key):
            raise RunStoppedError(f"the run stopped after {ended_key!r}")

    def holds_stop(self, reused_key: str) -> bool:
        """True when the run stops after the reused row or after a row inside it, which a
        reused pass or loop never runs."""
        return self.step_key is not None and reused_key in iterate_keys_around(self.step_key)

    def validate_not_stop_within(self, reused_key: str) -> None:
        if self.holds_stop(reused_key):
            raise RunStoppedError(f"the run stopped after {reused_key!r}")

    def validate_pass_count(self, loop_key: str, pass_count: int) -> None:
        """Called when the loop starts, because only then is its count of passes known."""
        stop_pass = None if self.step_key is None else find_pass_number(self.step_key, loop_key)
        if stop_pass is not None and stop_pass > pass_count:
            raise StepKeyNotFoundError(
                f"the run stops after {self.step_key!r}, and the loop {loop_key!r} ends after "
                f"pass {pass_count}"
            )
