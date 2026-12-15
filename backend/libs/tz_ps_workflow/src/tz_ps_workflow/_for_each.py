from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import cast

from pydantic import JsonValue

from tz_ps_workflow._engine import run_module_function
from tz_ps_workflow._loop_rows import LoopRows, build_loop_rows
from tz_ps_workflow._step_keys import build_pass_row_key
from tz_ps_workflow._step_outputs import serialize_plain_value
from tz_ps_workflow.errors import EmptyLoopItemsError


def for_each[T, I](
    pass_function: Callable[..., T],
    /,
    *,
    start: T,
    items: tuple[I, ...],
    id: str,
    **variables: object,
) -> T:
    """Runs one pass for each item, in order, and gives the output of the last pass. The loop
    has a row of its own in the run's statuses, and so does each pass, with its item. A loop or
    a pass before the start of a run from a step reuses the output that an earlier run
    recorded."""
    loop = _ForEachLoop(build_loop_rows(id), pass_function, variables)
    if loop.rows.is_reused():
        return cast(T, loop.rows.run_reused_loop())
    loop.rows.record_started()
    with loop.rows.record_end():
        _validate_items(loop.rows.key, items)
        loop.rows.validate_pass_count(len(items))
        output = loop.run_passes(start, items)
        loop.rows.record_loop_output(output)
        loop.rows.record_succeeded()
        return output


def _validate_items(loop_key: str, items: tuple[object, ...]) -> None:
    if not items:
        raise EmptyLoopItemsError(
            f"the loop {loop_key!r} reads no item, and a loop over a list runs one pass for each "
            "item"
        )


@dataclass(frozen=True)
class _ForEachLoop[T]:
    rows: LoopRows
    pass_function: Callable[..., T]
    variables: Mapping[str, object]

    def run_passes[I](self, start: T, items: tuple[I, ...]) -> T:
        """A pass takes its input and its item by position, as the generated pass function
        names them first."""
        stored_items = _serialize_items(self.rows.key, items)
        self.rows.validate_reused_items(stored_items)
        output = start
        for pass_number, item in enumerate(items, start=1):
            if self.rows.is_pass_reused(pass_number):
                output = cast(T, self.rows.run_reused_pass(pass_number, stored_items[pass_number]))
                continue
            with self.rows.record_pass(pass_number, stored_items[pass_number]):
                output = run_module_function(self.pass_function, output, item, **self.variables)
                self.rows.record_pass_output(pass_number, output)
        return output


def _serialize_items(loop_key: str, items: tuple[object, ...]) -> dict[int, JsonValue]:
    return {
        number: serialize_plain_value(
            item, f"the item of the pass {build_pass_row_key(loop_key, number)!r}"
        )
        for number, item in enumerate(items, start=1)
    }
