from __future__ import annotations

import json
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Final

from pydantic import JsonValue
from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import StepStatus

from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
    iterate_graph_steps,
    iterate_steps_in_pass,
)
from tz_ps_workflow._recording_runs import RecordingRuns, read_pass_count
from tz_ps_workflow._step_definition import is_recorded_step
from tz_ps_workflow._step_keys import (
    build_call_key_prefix,
    build_pass_key,
    build_pass_row_key,
    find_pass_number,
    is_pass_number,
    iterate_keys_around,
    parse_step_key,
)
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow.errors import (
    EarlierOutputNotFoundError,
    LoopItemChangedError,
    StepKeyNotFoundError,
    StepOutputNotRecordedError,
)

# A row that ended with one of these answered, so its run recorded its output.
_ANSWERED: Final = frozenset(
    {StepStatus.SUCCEEDED, StepStatus.INFEASIBLE, StepStatus.NOT_CONVERGED}
)


@dataclass(frozen=True)
class ReusedOutput:
    output: object
    run_id: str


@dataclass(frozen=True)
class RunStart:
    """``step_key`` names the step, the pass or the loop that a run from a step starts from, and
    is ``None`` for a run of all its steps. ``earlier`` finds the run that recorded each output
    that the earlier run holds, and ``order`` holds the place of each id in the graph, each
    before the ids inside it."""

    step_key: str | None
    earlier_run_id: str = ""
    earlier: RecordingRuns | None = None
    order: Mapping[str, int] = field(default_factory=dict)

    @property
    def from_run_id(self) -> str | None:
        return None if self.step_key is None else self.earlier_run_id

    def is_reused(self, row_key: str) -> bool:
        """True for a row before the start. A RECOMPUTE step before the start runs again, so it
        asks this of a RECORD step, a pass and a loop alone."""
        return self.step_key is not None and _is_before(row_key, self.step_key, self.order)

    def get_reused_from(self, row_key: str) -> str:
        """The run that recorded the output of ``row_key``: the earlier run, or the run that a
        reused row of the earlier run names, for ``row_key`` or for a pass or loop around it."""
        earlier = self._get_earlier()
        row = earlier.find_recording_row(row_key)
        if row is None or row.status not in _ANSWERED:
            raise self._build_not_found_error(row_key)
        return earlier.read_recording_run_id(row_key)

    def read_reused_output(self, outputs: StepOutputs, row_key: str) -> ReusedOutput:
        run_id = self.get_reused_from(row_key)
        try:
            return ReusedOutput(outputs.read_output_of_run(run_id, row_key), run_id)
        except StepOutputNotRecordedError:
            raise self._build_not_found_error(row_key) from None

    def validate_earlier_outputs(self, graph: WorkflowGraph, outputs: StepOutputs) -> None:
        """Called before anything runs. A step in a condition is checked only when the run
        meets it, because the run may not take its path."""
        if self.step_key is None:
            return
        for row_key in _iterate_needed_keys(graph, self.step_key):
            if not outputs.has_output_of_run(self.get_reused_from(row_key), row_key):
                raise self._build_not_found_error(row_key)

    def validate_pass_count(self, loop_key: str, pass_count: int) -> None:
        """Called when the loop starts, because only then is its count of passes known."""
        start_pass = None if self.step_key is None else find_pass_number(self.step_key, loop_key)
        if start_pass is not None and start_pass > pass_count:
            raise StepKeyNotFoundError(
                f"the run starts from {self.step_key!r}, and the loop {loop_key!r} ends after "
                f"pass {pass_count}"
            )

    def validate_passes_ran(self, step_key: str, place: str) -> None:
        """Called before anything runs. Each pass that ``step_key`` names, in a loop whose
        passes this run takes from the earlier run, must be a pass that run reached. Without
        this a start inside a loop the earlier run finished reopens it at a pass that run
        never ran, and a key inside a loop this run reuses whole names a row that never
        exists, which no check at the loop's start can catch because that loop runs none."""
        if self.step_key is None:
            return
        for loop_key, number in _iterate_passes(step_key):
            if not self._is_pass_from_the_earlier_run(loop_key, number):
                continue
            pass_count = self._read_earlier_pass_count(loop_key)
            if number > pass_count:
                raise StepKeyNotFoundError(
                    f"{place} {step_key!r}, and the loop {loop_key!r} of the earlier run "
                    f"{self.earlier_run_id!r} ends after pass {pass_count}"
                )

    def _is_pass_from_the_earlier_run(self, loop_key: str, number: int) -> bool:
        """The pass is reused, holds the start, or is the start itself; a pass after the start
        runs again, so its loop may reach a pass the earlier run never ran."""
        pass_row_key = build_pass_row_key(loop_key, number)
        return self._has_reused_output(pass_row_key) or pass_row_key == self.step_key

    def _read_earlier_pass_count(self, loop_key: str) -> int:
        return read_pass_count(self._get_earlier().find_recording_row, loop_key)

    def validate_items(self, loop_key: str, items: Mapping[int, JsonValue]) -> None:
        """A reused pass, and a reused step in the pass that holds the start, is found by its
        pass number, so a changed list would give the output of one item to another."""
        for number, item in items.items():
            row_key = build_pass_row_key(loop_key, number)
            if self._has_reused_output(row_key):
                self._validate_item(row_key, item)

    def _has_reused_output(self, pass_row_key: str) -> bool:
        """True for a pass before the start, and for the pass that holds the start, whose
        RECORD steps before the start are reused."""
        return self.is_reused(pass_row_key) or self._holds_start(pass_row_key)

    def _holds_start(self, row_key: str) -> bool:
        start = self.step_key
        return start is not None and start != row_key and row_key in iterate_keys_around(start)

    def _validate_item(self, pass_row_key: str, item: JsonValue) -> None:
        row = self._get_earlier().find_recording_row(pass_row_key)
        if row is not None and not _is_same_item(row.item, item):
            raise LoopItemChangedError(
                f"the pass {pass_row_key!r} of the earlier run {self.earlier_run_id!r} has the "
                f"item {json.dumps(row.item)}, and the list has {json.dumps(item)} there now; "
                "start from that pass or before it"
            )

    def _get_earlier(self) -> RecordingRuns:
        """A run of all its steps reuses no row, so nothing asks it for one."""
        assert self.earlier is not None
        return self.earlier

    def _build_not_found_error(self, row_key: str) -> EarlierOutputNotFoundError:
        return EarlierOutputNotFoundError(
            f"the run starts from {self.step_key!r}, which needs the output of {row_key!r}, and "
            f"the earlier run {self.earlier_run_id!r} holds none"
        )


def load_run_start(
    store: WorkflowRunStore, graph: WorkflowGraph, *, earlier_run_id: str, step_key: str
) -> RunStart:
    """The earlier run has ended, so its rows are read once."""
    steps = store.list_steps(earlier_run_id)
    earlier = RecordingRuns(earlier_run_id, lambda: steps, store)
    return RunStart(step_key, earlier_run_id, earlier, _build_order(graph))


def _build_order(graph: WorkflowGraph) -> dict[str, int]:
    return {step.step_id: place for place, step in enumerate(iterate_graph_steps(graph))}


def _is_same_item(earlier: JsonValue, item: JsonValue) -> bool:
    # Python counts True equal to 1, and 1 equal to 1.0, and JSON does not.
    return json.dumps(earlier, sort_keys=True) == json.dumps(item, sort_keys=True)


def _is_before(row_key: str, start_key: str, order: Mapping[str, int]) -> bool:
    """The first part where the keys differ is a pass number of one loop, or an id of one
    block. A key that holds the other, or lies inside it, is not before it."""
    pairs = zip(parse_step_key(row_key), parse_step_key(start_key), strict=False)
    for row_part, start_part in pairs:
        if row_part == start_part:
            continue
        if is_pass_number(row_part):
            return int(row_part) < int(start_part)
        return order[row_part] < order[start_part]
    return False


def _iterate_passes(step_key: str) -> Iterator[tuple[str, int]]:
    """Each loop that ``step_key`` names a pass of, with that pass number, the outermost
    loop first. A part after an id is a pass when it is a number, and otherwise a step of the
    call's function: no step id starts with a digit."""
    parts = parse_step_key(step_key)
    prefix = ""
    index = 0
    while index + 1 < len(parts):
        key = prefix + parts[index]
        following = parts[index + 1]
        if not is_pass_number(following):
            prefix = build_call_key_prefix(key)
            index += 1
            continue
        yield key, int(following)
        prefix = build_pass_key(key, int(following))
        index += 2


def _iterate_needed_keys(graph: WorkflowGraph, step_key: str) -> Iterator[str]:
    """Each row before the start whose output the run reads: each RECORD step, each call and
    each loop before the start in each block that holds it, and each pass before the start's
    pass in each loop around it. A step in a condition is left out. It yields, so a start key
    that names a pass far past the end of its loop builds no key after the first one that is
    absent."""
    parts = parse_step_key(step_key)
    steps: Sequence[Step] = graph.steps
    prefix = ""
    index = 0
    while index < len(parts):
        step_id = parts[index]
        for step in _iterate_steps_before(steps, step_id):
            yield prefix + step.step_id
        if index + 1 == len(parts):
            return
        holder = _get_step(steps, step_id)
        key = prefix + step_id
        if isinstance(holder, CallStep):
            function = graph.find_function(holder.function_name)
            assert function is not None
            prefix = build_call_key_prefix(key)
            steps = function.steps
            index += 1
            continue
        assert isinstance(holder, LoopStep | ForEachStep)
        pass_number = int(parts[index + 1])
        for number in range(1, pass_number):
            yield build_pass_row_key(key, number)
        prefix = build_pass_key(key, pass_number)
        steps = holder.steps
        index += 2


def _iterate_steps_before(steps: Sequence[Step], step_id: str) -> Iterator[Step]:
    """The steps outside a condition before the step, or before the condition that holds it,
    that keep an output."""
    for step in steps:
        if any(held.step_id == step_id for held in iterate_steps_in_pass((step,))):
            return
        if _has_recorded_output(step):
            yield step


def _has_recorded_output(step: Step) -> bool:
    if isinstance(step, StepCall):
        return is_recorded_step(step.function)
    return not isinstance(step, ConditionStep)


def _get_step(steps: Sequence[Step], step_id: str) -> Step:
    """``validate_start_key`` checked that a key with more parts names a loop or a call."""
    return next(step for step in iterate_steps_in_pass(steps) if step.step_id == step_id)
