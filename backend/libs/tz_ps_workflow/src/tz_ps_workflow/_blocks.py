from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable, Sequence
from typing import ClassVar, Self

from tz_ps_workflow._arguments import StepArguments, build_step_call
from tz_ps_workflow._call_steps import build_call_step
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._condition_steps import BRANCH_INPUT, Branches, build_condition_step
from tz_ps_workflow._graph import FinishCheck, Step, iterate_steps
from tz_ps_workflow._loop_steps import (
    LoopLimit,
    LoopList,
    build_finish_check,
    build_for_each_step,
    build_loop_step,
)
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._references import LoopInput, Output, Reference
from tz_ps_workflow.errors import DuplicateStepError, locate_refusal


class StepBlock(ABC):
    """The calls that add to a block of steps. Each changes the block in place and answers it,
    so the calls chain."""

    # What the first step of the block reads when it names no input.
    _first_input: ClassVar[Reference | None]

    # The nodes, at every level, whose calls named no input. The reference that each got in its
    # place does not tell it from one that the call named.
    _ids_by_position: frozenset[str] = frozenset()

    def _add_ids_by_position(self, step_ids: Iterable[str]) -> None:
        self._ids_by_position = self._ids_by_position.union(step_ids)

    def add_step(
        self, step_id: str, function: Callable[..., object], /, *args: object, **kwargs: object
    ) -> Self:
        """A step that names no input reads the output of the step before it."""
        call = build_step_call(
            self.find_input_for_the_next_step(), step_id, function, StepArguments(args, kwargs)
        )
        self._add_built_step(call)
        if len(call.arguments) > len(args):
            self._add_ids_by_position((step_id,))
        return self

    def add_call(
        self,
        call_id: str,
        function_name: str,
        call_input: Reference | None = None,
        /,
        **arguments: object,
    ) -> Self:
        """A call that names no input gives the function's first ``Network`` parameter the
        output of the step before it."""
        given = self.find_input_for_the_next_step() if call_input is None else call_input
        self._add_built_step(build_call_step(call_id, function_name, given, arguments))
        if call_input is None:
            self._add_ids_by_position((call_id,))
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
            build_condition_step(
                condition_id, condition, self.find_input_for_the_next_step(), branches
            )
        )
        self._add_ids_by_position(
            (condition_id, *then._ids_by_position, *otherwise._ids_by_position)
        )
        return self

    def add_loop_until(
        self,
        loop_id: str,
        /,
        *,
        body: LoopBody,
        max_passes: int | Reference,
        on_limit: OnLimit = OnLimit.STOP,
    ) -> Self:
        """The loop's first pass reads the output of the step before the loop."""
        return self._add_loop(loop_id, body, LoopLimit(max_passes, on_limit))

    def _add_unfinished_loop(
        self, loop_id: str, /, *, body: LoopBody, max_passes: int | Reference, on_limit: OnLimit
    ) -> Self:
        """As ``add_loop_until``, for a loop whose tests an edit can still change: its body can
        hold none or several."""
        return self._add_loop(loop_id, body, LoopLimit(max_passes, on_limit), is_unfinished=True)

    def _add_loop(
        self, loop_id: str, body: LoopBody, limit: LoopLimit, *, is_unfinished: bool = False
    ) -> Self:
        step = build_loop_step(
            loop_id,
            self.find_input_for_the_next_step(),
            body._list_items(),
            limit,
            is_unfinished=is_unfinished,
        )
        self._add_built_step(step)
        self._add_ids_by_position((loop_id, *body._ids_by_position))
        return self

    def add_for_each(
        self,
        loop_id: str,
        /,
        *,
        items: Reference,
        body: LoopBody,
        start: Reference | None = None,
    ) -> Self:
        """``LoopItem()`` in the body reads the item of the pass. With no ``start``, the first
        pass reads the output of the step before the loop."""
        first = self.find_input_for_the_next_step() if start is None else start
        loop_list = LoopList(first, items)
        self._add_built_step(build_for_each_step(loop_id, loop_list, body._list_items()))
        self._add_ids_by_position(
            (*(() if start is not None else (loop_id,)), *body._ids_by_position)
        )
        return self

    def find_input_for_the_next_step(self) -> Reference | None:
        """What a step added now reads when it names no input: the output of the step before
        it, or what this kind of block gives its first step.

        Public because a caller that rebuilds a stored workflow has to pass this itself. A
        step whose later arguments must go by position cannot leave its first parameter
        unbound, so ``add_step`` does not add this for it.
        """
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
            with locate_refusal(new.step_id):
                raise DuplicateStepError(f"{owner} already has a step {new.step_id!r}")
        held_ids.add(new.step_id)


class LoopBody(StepBlock):
    _first_input: ClassVar[Reference | None] = LoopInput()

    def __init__(self) -> None:
        self._items: tuple[Step | FinishCheck, ...] = ()

    def set_finished_when(self, condition: Condition | Reference, /, *, value: object) -> Self:
        """The loop stops after the first pass in which ``condition`` holds, and gives
        ``value``."""
        self._items = (*self._items, build_finish_check(condition, value))
        return self

    def _list_items(self) -> tuple[Step | FinishCheck, ...]:
        return self._items

    def _list_steps(self) -> tuple[Step, ...]:
        return tuple(item for item in self._items if not isinstance(item, FinishCheck))

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids("the loop body", self._list_steps(), step)
        self._items = (*self._items, step)
