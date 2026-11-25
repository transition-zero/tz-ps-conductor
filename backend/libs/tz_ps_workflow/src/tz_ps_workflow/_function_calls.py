from __future__ import annotations

from collections.abc import Callable
from typing import cast

from tz_ps_workflow._engine import get_active_preview_writer, run_module_function, set_call_key
from tz_ps_workflow._loop_rows import build_loop_rows


def run_function[T](
    function: Callable[..., T], /, *arguments: object, id: str, **keywords: object
) -> T:
    """The call has a row of its own, and each step of the function runs under the call's key,
    as ``top-up-loop/1/top-up/add-gas-change``. The call's preview is that of its result. A
    call before the start of a run from a step reuses the output that an earlier run recorded,
    and runs none of its steps."""
    rows = build_loop_rows(id)
    if rows.is_reused():
        return cast(T, rows.run_reused_loop())
    rows.record_started()
    with rows.record_end():
        with set_call_key(rows.key):
            output = run_module_function(function, *arguments, **keywords)
        rows.record_loop_output(output)
        get_active_preview_writer(f"the call {id!r}")(rows.key, output)
        rows.record_succeeded()
        return output
