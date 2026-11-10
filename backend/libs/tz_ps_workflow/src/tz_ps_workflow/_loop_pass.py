from __future__ import annotations

from dataclasses import dataclass, field

from tz_ps_workflow._step_keys import build_pass_key, build_step_key_in_pass
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow.three_valued import NO_VALUE


@dataclass(frozen=True)
class LoopPass:
    """The pass that a pass function runs: ``number`` counts from 1."""

    loop_key: str
    number: int
    outputs: StepOutputs = field(repr=False, compare=False)

    def previous(self, step_id: str, *attributes: str) -> object:
        """What the step, or a field of its output, gave in the pass before, read from its
        record, so a run that continues after a restart reads it too. ``NO_VALUE`` in pass 1."""
        if self.number == 1:
            return NO_VALUE
        pass_key = build_pass_key(self.loop_key, self.number - 1)
        return self.outputs.read_output_field(build_step_key_in_pass(pass_key, step_id), attributes)
