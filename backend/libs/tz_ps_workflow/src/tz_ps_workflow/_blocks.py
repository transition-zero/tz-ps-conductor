from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable, Sequence
from typing import ClassVar, Self

from tz_ps_workflow._arguments import StepArguments, build_step_call
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._condition_steps import BRANCH_INPUT, Branches, build_condition_step
from tz_ps_workflow._graph import Step, iterate_steps
from tz_ps_workflow._references import Output, Reference
from tz_ps_workflow.errors import DuplicateStepError


class StepBlock(ABC):
    """The calls that add to a block of steps. Each changes the block in place and answers it,
    so the calls chain."""

    # What the first step of the block reads when it names no input.
    _first_input: ClassVar[Reference | None]

    def add_step(
        self, step_id: str, function: Callable[..., object], /, *args: object, **kwargs: object
    ) -> Self:
        """A step that names no input reads the output of the step before it."""
        call = build_step_call(
            self._find_previous_output(), step_id, function, StepArguments(args, kwargs)
        )
        self._add_built_step(call)
        return self

    def add_condition(
        self,
        condition_id: str,
        condition: Condition | Reference,
        /,
        *,
        then: Branch,
        otherwise: Branch,
    ) -> Self:
        branches = Branches(then._list_steps(), otherwise._list_steps())
        self._add_built_step(
            build_condition_step(condition_id, condition, self._find_previous_output(), branches)
        )
        return self

    def _find_previous_output(self) -> Reference | None:
        steps = self._list_steps()
        return Output(steps[-1].step_id) if steps else self._first_input

    @abstractmethod
    def _list_steps(self) -> tuple[Step, ...]: ...

    @abstractmethod
    def _add_built_step(self, step: Step) -> None: ...


class Branch(StepBlock):
    _first_input: ClassVar[Reference | None] = BRANCH_INPUT

    def __init__(self) -> None:
        self._steps: tuple[Step, ...] = ()

    def _list_steps(self) -> tuple[Step, ...]:
        return self._steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids("the branch", self._steps, step)
        self._steps = (*self._steps, step)


def validate_new_ids(owner: str, held: Sequence[Step], step: Step) -> None:
    """An id is unique across every level of a workflow."""
    held_ids = {held_step.step_id for held_step in iterate_steps(held)}
    for new in iterate_steps((step,)):
        if new.step_id in held_ids:
            raise DuplicateStepError(f"{owner} already has a step {new.step_id!r}")
        held_ids.add(new.step_id)
