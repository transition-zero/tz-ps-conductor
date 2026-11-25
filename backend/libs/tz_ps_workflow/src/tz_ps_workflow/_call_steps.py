from __future__ import annotations

import copy
from collections.abc import Mapping

from tz_ps_workflow._graph import CallStep
from tz_ps_workflow._names import validate_step_id
from tz_ps_workflow._references import Reference
from tz_ps_workflow._values import validate_plain_value
from tz_ps_workflow.errors import set_refusal_place


def build_call_step(
    call_id: str,
    function_name: str,
    call_input: Reference | None,
    arguments: Mapping[str, object],
) -> CallStep:
    """An argument's type is checked when the call joins its workflow, beside its function."""
    with set_refusal_place(call_id):
        validate_step_id(call_id)
        for name, value in arguments.items():
            if not isinstance(value, Reference):
                with set_refusal_place(call_id, name):
                    validate_plain_value(value, f"call {call_id!r}, argument {name!r},")
    return CallStep(
        call_id, function_name, call_input, tuple(copy.deepcopy(dict(arguments)).items())
    )
