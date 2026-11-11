from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from pydantic import JsonValue, TypeAdapter

from tz_ps_workflow._engine import run_module_function
from tz_ps_workflow._loop_rows import LoopRows, build_loop_rows
from tz_ps_workflow.errors import EmptyLoopItemsError

_ITEM: Final[TypeAdapter[Any]] = TypeAdapter(Any)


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
    has a row of its own in the run's statuses, and so does each pass, with its item."""
    loop = _ForEachLoop(build_loop_rows(id), pass_function, variables)
    loop.rows.record_started()
    with loop.rows.record_end():
        _validate_items(loop.rows.key, items)
        output = loop.run_passes(start, items)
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
        output = start
        for pass_number, item in enumerate(items, start=1):
            with self.rows.record_pass(pass_number, _serialize_item(item)):
                output = run_module_function(self.pass_function, output, item, **self.variables)
        return output


def _serialize_item(item: object) -> JsonValue:
    serialized: JsonValue = _ITEM.dump_python(item, mode="json")
    return serialized
