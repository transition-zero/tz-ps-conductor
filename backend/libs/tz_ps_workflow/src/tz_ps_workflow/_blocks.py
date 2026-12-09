from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable, Mapping, Sequence
from typing import ClassVar, Self

from tz_ps_workflow._arguments import StepArguments, build_step_call
from tz_ps_workflow._branch_steps import DEFAULT_MAX_PARALLEL, BranchList, build_branches_step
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
from tz_ps_workflow._references import BranchStart, LoopInput, Output, Reference
from tz_ps_workflow.errors import DuplicateStepError, set_refusal_place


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
            self.find_input_for_the_next_step(), step_id, function, StepArguments(args, kwargs)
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
            build_condition_step(
                condition_id, condition, self.find_input_for_the_next_step(), branches
            )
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
        limit = LoopLimit(max_passes, on_limit)
        step = build_loop_step(
            loop_id, self.find_input_for_the_next_step(), body._list_items(), limit
        )
        self._add_built_step(step)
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
        return self

    def add_branches(
        self,
        branches_id: str,
        /,
        *,
        over: Mapping[str, tuple[object, ...]],
        body: BranchBody,
        max_parallel: int | Reference = DEFAULT_MAX_PARALLEL,
        start: Reference | None = None,
    ) -> Self:
        """``over`` names each branch value and holds one tuple of one value for each branch;
        branch ``n`` reads the ``n``th value of each with ``BranchValue(<name>)``.
        ``BranchStart()`` in the body reads the network that every branch starts from. With no
        ``start``, that is the output of the step before the branches."""
        first = self.find_input_for_the_next_step() if start is None else start
        branch_list = BranchList(first, over, max_parallel)
        self._add_built_step(build_branches_step(branches_id, branch_list, body._list_items()))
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
            with set_refusal_place(new.step_id):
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


class BranchBody(StepBlock):
    """The steps that every branch of a branches step runs. ``Branch`` is a different thing:
    it holds one path of a condition."""

    _first_input: ClassVar[Reference | None] = BranchStart()

    def __init__(self) -> None:
        self._steps: tuple[Step, ...] = ()

    def _list_items(self) -> tuple[Step | FinishCheck, ...]:
        return self._steps

    def _list_steps(self) -> tuple[Step, ...]:
        return self._steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids("the branch body", self._steps, step)
        self._steps = (*self._steps, step)
