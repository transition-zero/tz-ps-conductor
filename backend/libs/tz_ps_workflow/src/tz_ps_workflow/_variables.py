from __future__ import annotations

import copy

from tz_ps_workflow._graph import Variable, WorkflowGraph
from tz_ps_workflow._names import validate_variable_name
from tz_ps_workflow._types import validate_variable_type
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import DuplicateVariableError, VariableOrderError


def build_variable(graph: WorkflowGraph, variable: Variable) -> Variable:
    """A variable with a framework is a network variable, whose type is ``NetworkRef``."""
    validate_variable_name(variable.name)
    _validate_new_variable(graph, variable)
    if variable.framework is None:
        validate_variable_type(variable.name, variable.value_type)
    if variable.has_default:
        place = f"the default of the variable {variable.name!r}"
        validate_plain_value(variable.default, place)
        validate_value_type(variable.default, variable.value_type, place)
    return copy.deepcopy(variable)


def _validate_new_variable(graph: WorkflowGraph, variable: Variable) -> None:
    if graph.find_variable(variable.name) is not None:
        raise DuplicateVariableError(
            f"the workflow {graph.name!r} already has a variable {variable.name!r}"
        )
    with_default = next((held for held in graph.variables if held.has_default), None)
    if with_default is not None and not variable.has_default:
        raise VariableOrderError(
            f"the variable {variable.name!r} has no default, so it must come before "
            f"{with_default.name!r}, which has one"
        )
